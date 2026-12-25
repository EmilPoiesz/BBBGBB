-- BBBGBB database: favorite games. Each player can heart games; My games library lists them first.
-- Favorites are personal: only you see and change your own. Run once per project.

create table public.favorites (
  person_id   text not null references public.people (id) on delete cascade,
  game_id     text not null references public.games (id) on delete cascade,
  created_at  timestamptz not null default clock_timestamp(),
  primary key (person_id, game_id)
);

alter table public.favorites enable row level security;
create policy "favorites: your own" on public.favorites for select to authenticated
  using (exists (select 1 from public.people p where p.id = person_id and p.account_id = auth.uid()));
create policy "favorites: add your own" on public.favorites for insert to authenticated
  with check (exists (select 1 from public.people p where p.id = person_id and p.account_id = auth.uid()));
create policy "favorites: remove your own" on public.favorites for delete to authenticated
  using (exists (select 1 from public.people p where p.id = person_id and p.account_id = auth.uid()));
revoke all on public.favorites from anon, authenticated;
grant select on public.favorites to anon; -- load_all runs as the visitor too; the rules give them no rows
grant select, insert, delete on public.favorites to authenticated;
grant select on public.favorites to service_role; -- the nightly backup reads everything

-- Heart or un-heart a game for the signed-in player. Runs as the caller, so the rules above apply too.
create function public.set_favorite(game text, favorite boolean) returns void
language plpgsql volatile security invoker set search_path = '' as $$
declare
  me text;
begin
  select id into me from public.people where account_id = auth.uid() limit 1;
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Sign in as a player to keep favorites.';
  end if;
  if favorite then
    insert into public.favorites (person_id, game_id) values (me, game) on conflict do nothing;
  else
    delete from public.favorites where person_id = me and game_id = game;
  end if;
end $$;
revoke execute on function public.set_favorite(text, boolean) from public, anon;
grant execute on function public.set_favorite(text, boolean) to authenticated;

-- load_all also returns your favorites (game ids). Everything else as before (step 2).
create or replace function public.load_all() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'color', x.color, 'created_at', x.created_at, 'claimed', x.account_id is not null)), '[]'::jsonb)
      from public.people x),
    'groups', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.groups x),
    'memberships', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.memberships x),
    'tournaments', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.tournaments x),
    'roster', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.roster x),
    'games', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.games x),
    'copies', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.copies x),
    'copy_owners', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.copy_owners x),
    'scenario_groups', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.scenario_groups x),
    'plays', (select coalesce(jsonb_agg((to_jsonb(x) - 'recorded_by') || jsonb_build_object(
        'recorded_by_person', (select p.id from public.people p where p.account_id = x.recorded_by limit 1))), '[]'::jsonb)
      from public.plays x),
    'play_tournaments', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.play_tournaments x),
    'results', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.results x),
    'favorites', (select coalesce(jsonb_agg(x.game_id order by x.created_at), '[]'::jsonb) from public.favorites x),
    'me', jsonb_build_object(
      'signed_in', auth.uid() is not null,
      'person', (select p.id from public.people p where p.account_id = auth.uid() limit 1))
  )
$$;
grant execute on function public.load_all() to anon, authenticated;
