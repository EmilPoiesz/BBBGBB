-- How a tournament's leaderboard ranks its players (and so who wins it): average place (the default, empty), most
-- wins, win rate, players beaten, or points per place. A league's goes for its running season; a season that's
-- finished keeps the one it was played under. Changing it is for whoever started the tournament or league, and the
-- group's admins, like its name. Anyone can still look at a leaderboard another way on the site, just for themselves.
-- See docs/ARCHITECTURE.md ("Who may do what"). Run once per project, after the earlier migrations.

alter table public.tournaments add column if not exists ranking text
  check (ranking in ('avg', 'wins', 'winrate', 'beaten', 'points'));

-- Running ↔ finished, the name and the ranking: whoever started it, or an admin. What kind it is, which league a season
-- is in and who started it don't change, except by hand (no login, as in the SQL Editor or a restore: allowed).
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
  if new.ranking is distinct from old.ranking and not theirs then
    raise exception 'BBBGBB_DENIED' using detail = format('Only whoever started %s, or an admin, can change how it’s ranked.', old.name);
  end if;
  if auth.uid() is not null then
    new.created_by := old.created_by;
    new.kind := old.kind;
    new.league_id := old.league_id;
  end if;
  return new;
end $$;
