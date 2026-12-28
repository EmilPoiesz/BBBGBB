-- Removing a player you added, and taking a friend off your lists.
--
-- remove_player: whoever added a player who hasn't joined (or an admin) removes them. If they're in recorded games,
-- the games stay as they are, with the player's name in them: the player is marked removed (out of every list,
-- picker and tournament for everyone; their copies of games go, shared ones stay with the others). A player in no
-- recorded game is simply deleted.
--
-- hide_person: "Remove friend" ends a friendship and takes that person off your own lists (Friends, the pickers),
-- even if you've played together; your games together stay for both of you. Asking to be friends again (or saying
-- yes) brings them back. hidden_people holds who each player has taken off their lists; only they read it.
-- See docs/ARCHITECTURE.md. Run once per project, after the earlier migrations.

alter table public.people add column if not exists removed boolean not null default false;

create table if not exists public.hidden_people (
  person_id   text not null references public.people (id) on delete cascade,  -- whose lists
  hidden_id   text not null references public.people (id) on delete cascade,  -- who's taken off them
  created_at  timestamptz not null default clock_timestamp(),
  primary key (person_id, hidden_id)
);
alter table public.hidden_people enable row level security;
create policy "hidden people: your own" on public.hidden_people for select to authenticated
  using (person_id = app_private.me());
grant select on public.hidden_people to anon, authenticated, service_role;  -- rows only for their owner; changed only through hide_person

-- ============================================================================================
-- Remove a player you added (or, as an admin, any player who hasn't joined).
-- ============================================================================================
create function public.remove_player(person text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  p public.people;
  g text;
  played boolean;
begin
  select * into p from public.people where id = person;
  if p.id is null then
    raise exception 'BBBGBB_DENIED' using detail = 'There’s no such player.';
  end if;
  if p.account_id is not null then
    raise exception 'BBBGBB_DENIED' using detail = format('%s has joined: only an admin can unlink them first.', p.name);
  end if;
  if auth.uid() is null or not (
    p.created_by = auth.uid()
    or exists (select 1 from public.memberships m where m.person_id = p.id and app_private.is_admin(m.group_id))) then
    raise exception 'BBBGBB_DENIED' using detail = format('Only whoever added %s, or an admin, can remove them.', p.name);
  end if;
  select m.group_id into g from public.memberships m where m.person_id = p.id order by m.created_at limit 1;
  played := exists (select 1 from public.results r where r.person_id = p.id);

  -- Copies only they owned go; a shared copy stays with its other owners.
  delete from public.copies c
  where c.id in (select o.copy_id from public.copy_owners o where o.person_id = p.id)
    and not exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id <> p.id);

  if played then
    update public.people set removed = true where id = p.id;
    delete from public.roster where person_id = p.id;
    delete from public.copy_owners where person_id = p.id;
    delete from public.favorites where person_id = p.id;
    delete from public.invites where person_id = p.id;
  else
    delete from public.people where id = p.id;
  end if;

  insert into public.changes (group_id, summary, ops)
  values (g, format('Remove player %s%s', p.name, case when played then ' (their games stay)' else '' end),
          jsonb_build_array(jsonb_build_object('table', 'people', 'op', case when played then 'remove' else 'delete' end,
                                               'key', jsonb_build_object('id', p.id), 'before', to_jsonb(p))));
  return case when played then 'removed' else 'deleted' end;
end $$;
revoke execute on function public.remove_player(text) from public, anon;
grant execute on function public.remove_player(text) to authenticated;

-- ============================================================================================
-- Take someone off your lists (ending any friendship), or put them back.
-- ============================================================================================
create function public.hide_person(person text, hide boolean default true) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  me text := app_private.me();
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  if person = me then
    raise exception 'BBBGBB_DENIED' using detail = 'You can’t take yourself off your own lists.';
  end if;
  if hide then
    delete from public.friendships where (requester = me and addressee = person) or (requester = person and addressee = me);
    insert into public.hidden_people (person_id, hidden_id) values (me, person) on conflict do nothing;
    return 'hidden';
  end if;
  delete from public.hidden_people where person_id = me and hidden_id = person;
  return 'shown';
end $$;
revoke execute on function public.hide_person(text, boolean) from public, anon;
grant execute on function public.hide_person(text, boolean) to authenticated;

-- ============================================================================================
-- load_all: as before, plus whether a player was removed, and who you've taken off your lists.
-- ============================================================================================
create or replace function public.load_all() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'color', x.color, 'created_at', x.created_at, 'claimed', x.account_id is not null,
        'removed', x.removed,
        'added_by_me', x.created_by is not distinct from auth.uid() and auth.uid() is not null)), '[]'::jsonb)
      from public.people x),
    'groups', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.groups x),
    'memberships', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.memberships x),
    'tournaments', (select coalesce(jsonb_agg((to_jsonb(x) - 'created_by') || jsonb_build_object(
        'started_by_me', x.created_by is not distinct from auth.uid() and auth.uid() is not null)), '[]'::jsonb)
      from public.tournaments x),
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
    'favorites', (select coalesce(jsonb_agg(jsonb_build_object('person_id', x.person_id, 'game_id', x.game_id) order by x.created_at), '[]'::jsonb)
      from public.favorites x),
    'friendships', app_private.my_friendships(),
    'requests', app_private.my_requests(),
    'hidden', (select coalesce(jsonb_agg(h.hidden_id order by h.created_at), '[]'::jsonb) from public.hidden_people h),
    'me', jsonb_build_object(
      'signed_in', auth.uid() is not null,
      'person', (select p.id from public.people p where p.account_id = auth.uid() limit 1))
  )
$$;
grant execute on function public.load_all() to anon, authenticated;
