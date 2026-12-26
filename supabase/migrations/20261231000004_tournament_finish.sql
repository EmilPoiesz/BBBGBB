-- Finishing a tournament (and crowning its winner), or reopening it, is for whoever started it, and for the group's
-- admins. The tournaments from before the database knew who started one count as started by the group's admin.
-- load_all says which tournaments you started (started_by_me), so the site shows Finish and Reopen only to them.
-- See docs/ARCHITECTURE.md ("Who may do what"). Run once per project, after the earlier migrations.

update public.tournaments t
set created_by = (
  select a.account_id
  from public.memberships m
  join public.people a on a.id = m.person_id
  where m.group_id = t.group_id and m.role = 'admin' and a.account_id is not null
  order by m.created_at
  limit 1)
where t.created_by is null;

-- Running ↔ finished: only the one who started it, or an admin. Who started it doesn't change either, except by
-- hand (no login, as in the SQL Editor or a restore: allowed).
create function app_private.guard_tournament() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.open is distinct from old.open
     and auth.uid() is not null
     and old.created_by is distinct from auth.uid()
     and not app_private.is_admin(old.group_id) then
    raise exception 'BBBGBB_DENIED'
      using detail = format('Only whoever started %s, or an admin, can %s it.', old.name, case when new.open then 'reopen' else 'finish' end);
  end if;
  if auth.uid() is not null then
    new.created_by := old.created_by;
  end if;
  return new;
end $$;
create trigger tournaments_guard before update on public.tournaments
for each row execute function app_private.guard_tournament();

-- load_all: as before, plus which tournaments you started.
create or replace function public.load_all() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'color', x.color, 'created_at', x.created_at, 'claimed', x.account_id is not null,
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
    'me', jsonb_build_object(
      'signed_in', auth.uid() is not null,
      'person', (select p.id from public.people p where p.account_id = auth.uid() limit 1))
  )
$$;
grant execute on function public.load_all() to anon, authenticated;
