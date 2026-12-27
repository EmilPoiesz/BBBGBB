-- A tournament's players and its name, like a league's, are for whoever started it, and the group's admins: only they
-- add players to it, take them out, or rename it. (The tournaments from before count as started by the group's admin.)
-- Merging players still moves them into the tournaments the merged player was in.
-- See docs/ARCHITECTURE.md ("Who may do what"). Run once per project, after the earlier migrations.

-- May the signed-in person change who plays in this tournament or league?
create or replace function app_private.can_manage_roster(tournament text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tournaments t
    where t.id = tournament
      and app_private.is_member(t.group_id)
      and (t.created_by = auth.uid() or app_private.is_admin(t.group_id)))
$$;

-- Running ↔ finished, and the name: whoever started it, or an admin. What kind it is, which league a season is in and
-- who started it don't change, except by hand (no login, as in the SQL Editor or a restore: allowed).
create or replace function app_private.guard_tournament() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  theirs boolean := auth.uid() is null or old.created_by is not distinct from auth.uid() or app_private.is_admin(old.group_id);
begin
  if new.open is distinct from old.open and not theirs then
    raise exception 'BBBGBB_DENIED'
      using detail = format('Only whoever started %s, or an admin, can %s it.', old.name, case when new.open then 'reopen' else 'finish' end);
  end if;
  if new.name is distinct from old.name and not theirs then
    raise exception 'BBBGBB_DENIED' using detail = format('Only whoever started %s, or an admin, can rename it.', old.name);
  end if;
  if auth.uid() is not null then
    new.created_by := old.created_by;
    new.kind := old.kind;
    new.league_id := old.league_id;
  end if;
  return new;
end $$;
