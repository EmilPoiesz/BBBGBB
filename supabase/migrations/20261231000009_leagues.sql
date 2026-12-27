-- Leagues: a group of players that keeps playing, in numbered seasons. The league holds the players (its roster); each
-- season is a tournament inside it (league_id) whose players are the league's, and a game counts for the season that's
-- running. Ending a season crowns its champion and starts the next one: that's for whoever started the league, and
-- the group's admins. So is reopening a season that ended too soon, while the next one has no games yet.
-- Each season from before becomes a league with the same id, name and players, and its games become its Season 1;
-- if it was finished, Season 2 is ready for the next game.
-- See docs/ARCHITECTURE.md ("Who may do what"). Run once per project, after the earlier migrations.

alter table public.tournaments drop constraint if exists tournaments_kind_check;
alter table public.tournaments add constraint tournaments_kind_check check (kind in ('tournament', 'league', 'season'));
alter table public.tournaments add column if not exists league_id text references public.tournaments (id) on delete cascade;
create index if not exists tournaments_league_id_idx on public.tournaments (league_id);

-- ============================================================================================
-- The seasons from before: each becomes a league (keeping its id, name, players and who started it). Its games move
-- to its Season 1, which is running or finished as the old season was; a finished one gets a running Season 2.
-- ============================================================================================
insert into public.tournaments (id, group_id, name, kind, open, created_at, created_by, league_id)
select t.id || '-s1', t.group_id, 'Season 1', 'season', t.open, t.created_at + interval '1 millisecond', t.created_by, t.id
from public.tournaments t
where t.kind = 'season' and t.league_id is null;

update public.play_tournaments pt
set tournament_id = pt.tournament_id || '-s1'
where pt.tournament_id in (select t.id from public.tournaments t where t.kind = 'season' and t.league_id is null);

insert into public.tournaments (id, group_id, name, kind, open, created_by, league_id)
select t.id || '-s2', t.group_id, 'Season 2', 'season', true, t.created_by, t.id
from public.tournaments t
where t.kind = 'season' and t.league_id is null and not t.open;

update public.tournaments set kind = 'league', open = true where kind = 'season' and league_id is null;

-- A season is always inside a league, and only a season is.
alter table public.tournaments add constraint tournaments_season_in_league check ((kind = 'season') = (league_id is not null));

-- ============================================================================================
-- Who sees a season: whoever sees its league (its players, whoever started it, the group's admins).
-- ============================================================================================
create or replace function app_private.visible_tournaments() returns setof text
language sql stable security definer set search_path = '' as $$
  with seen as (
    select t.id from public.tournaments t
    where auth.uid() is not null and (
      t.created_by = auth.uid()
      or app_private.is_admin(t.group_id)
      or t.id in (select r.tournament_id from public.roster r join public.people me on me.id = r.person_id
                  where me.account_id = auth.uid())
    )
  )
  select id from seen
  union
  select s.id from public.tournaments s where s.league_id in (select id from seen)
$$;

-- ============================================================================================
-- A new season: inside a league of the same group, started by whoever started the league (or an admin), and it
-- counts as started by whoever started the league, so they can end it too.
-- ============================================================================================
create function app_private.guard_new_season() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  league public.tournaments;
begin
  if new.league_id is null then
    return new;
  end if;
  select * into league from public.tournaments where id = new.league_id;
  if league.id is null or league.kind <> 'league' or league.group_id <> new.group_id then
    raise exception 'BBBGBB_DENIED' using detail = 'A season belongs to a league in the same group.';
  end if;
  if auth.uid() is not null and league.created_by is distinct from auth.uid() and not app_private.is_admin(league.group_id) then
    raise exception 'BBBGBB_DENIED'
      using detail = format('Only whoever started %s, or an admin, can start its next season.', league.name);
  end if;
  new.created_by := league.created_by;
  return new;
end $$;
create trigger tournaments_new_season before insert on public.tournaments
for each row execute function app_private.guard_new_season();

-- Running ↔ finished: as before (whoever started it, or an admin). What kind it is and which league a season is in
-- don't change either, except by hand (no login, as in the SQL Editor or a restore: allowed).
create or replace function app_private.guard_tournament() returns trigger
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
    new.kind := old.kind;
    new.league_id := old.league_id;
  end if;
  return new;
end $$;

-- Deleting: admins, as before. Whoever started a league may also take away one of its seasons that has no games
-- (to reopen the season before it, when it was ended too soon).
create function app_private.season_is_empty(season text) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.play_tournaments pt where pt.tournament_id = season)
$$;
grant execute on function app_private.season_is_empty(text) to authenticated;

drop policy "tournaments: delete" on public.tournaments;
create policy "tournaments: delete" on public.tournaments for delete to authenticated using (
  app_private.is_admin(group_id)
  or (kind = 'season' and created_by = auth.uid() and app_private.season_is_empty(id))
);
