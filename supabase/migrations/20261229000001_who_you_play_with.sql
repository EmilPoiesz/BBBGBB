-- Only who you play with. A signed-in player sees the people they share games with: everyone they've played a
-- recorded game with or share a tournament with, the players they added, and who they own a game with. They see
-- only the tournaments they're in, the recorded games they played or that count for those tournaments, and the
-- games those people own or played. A group's admin still sees everything in the group. Visitors see nothing.
-- See docs/ARCHITECTURE.md ("Who sees what"). Run once per project, after the earlier migrations.

-- ============================================================================================
-- Tournaments remember who made them, so you see one you started even if you don't play in it.
-- ============================================================================================

alter table public.tournaments add column if not exists created_by uuid default auth.uid();

-- ============================================================================================
-- Visitors: groups no longer share their results with anyone who has the link.
-- ============================================================================================

alter table public.groups alter column public_results set default false;
update public.groups set public_results = false;

create or replace function app_private.can_read_group(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.is_member(g)
$$;

-- ============================================================================================
-- What the signed-in person may see. Each returns ids, worked out once per query
-- ("id in (select app_private.visible_people())"), so a long list stays quick.
-- ============================================================================================

-- Tournaments: the ones you play in or started, and all of a group's if you're its admin.
create function app_private.visible_tournaments() returns setof text
language sql stable security definer set search_path = '' as $$
  select t.id from public.tournaments t
  where auth.uid() is not null and (
    t.created_by = auth.uid()
    or app_private.is_admin(t.group_id)
    or t.id in (select r.tournament_id from public.roster r join public.people me on me.id = r.person_id
                where me.account_id = auth.uid())
  )
$$;

-- Recorded games: the ones you played in or recorded, the ones that count for a tournament you can see, and all of
-- a group's if you're its admin.
create function app_private.visible_plays() returns setof text
language sql stable security definer set search_path = '' as $$
  select x.id from public.plays x
  where auth.uid() is not null and (
    x.recorded_by = auth.uid()
    or app_private.is_admin(x.group_id)
    or x.id in (select r.play_id from public.results r join public.people me on me.id = r.person_id
                where me.account_id = auth.uid())
    or x.id in (select pt.play_id from public.play_tournaments pt
                where pt.tournament_id in (select app_private.visible_tournaments()))
  )
$$;

-- People: yourself and the players you added; everyone in the tournaments and recorded games you can see (so
-- everyone you've played with or share a tournament with); who you own a copy of a game with; and all of a group's
-- players if you're its admin.
create function app_private.visible_people() returns setof text
language sql stable security definer set search_path = '' as $$
  select x.id from public.people x
  where auth.uid() is not null and (
    x.account_id = auth.uid()
    or x.created_by = auth.uid()
    or x.id in (select m.person_id from public.memberships m where app_private.is_admin(m.group_id))
    or x.id in (select r.person_id from public.roster r where r.tournament_id in (select app_private.visible_tournaments()))
    or x.id in (select r.person_id from public.results r where r.play_id in (select app_private.visible_plays()))
    or x.id in (select theirs.person_id from public.copy_owners theirs
                join public.copy_owners mine on mine.copy_id = theirs.copy_id
                join public.people me on me.id = mine.person_id
                where me.account_id = auth.uid())
  )
$$;

-- Copies of games: the ones you made, and the ones someone you can see owns.
create function app_private.visible_copies() returns setof text
language sql stable security definer set search_path = '' as $$
  select c.id from public.copies c
  where auth.uid() is not null and (
    c.created_by = auth.uid()
    or c.id in (select o.copy_id from public.copy_owners o where o.person_id in (select app_private.visible_people()))
  )
$$;

-- Games: the ones nobody owns (card games, say), the ones you added, the ones someone you can see owns, and the
-- ones in the recorded games you can see.
create function app_private.visible_games() returns setof text
language sql stable security definer set search_path = '' as $$
  select g.id from public.games g
  where auth.uid() is not null and (
    g.created_by = auth.uid()
    or not exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = g.id)
    or g.id in (select c.game_id from public.copies c where c.id in (select app_private.visible_copies()))
    or g.id in (select p.game_id from public.plays p where p.id in (select app_private.visible_plays()))
  )
$$;

-- The same, one at a time, for the other rules.
create or replace function app_private.can_see_library_of(person text) returns boolean
language sql stable security definer set search_path = '' as $$
  select person in (select app_private.visible_people())
$$;

create or replace function app_private.can_see_copy(copy text) returns boolean
language sql stable security definer set search_path = '' as $$
  select copy in (select app_private.visible_copies())
$$;

-- Looking after an unclaimed player (their name, their library): only one you can see.
create or replace function app_private.can_manage_person(person text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.people p
    where p.id = person
      and auth.uid() is not null
      and (p.account_id = auth.uid()
           or (p.account_id is null
               and (p.created_by = auth.uid()
                    or (app_private.shares_group(person) and person in (select app_private.visible_people())))))
  )
$$;

grant execute on all functions in schema app_private to anon, authenticated;

-- ============================================================================================
-- The reading rules, now for signed-in players only.
-- ============================================================================================

drop policy "people: read" on public.people;
create policy "people: read" on public.people for select to authenticated
  using (id in (select app_private.visible_people()));

drop policy "groups: read" on public.groups;
create policy "groups: read" on public.groups for select to authenticated
  using (app_private.is_member(id) or created_by = auth.uid());

drop policy "memberships: read" on public.memberships;
create policy "memberships: read" on public.memberships for select to authenticated
  using (app_private.is_member(group_id) and person_id in (select app_private.visible_people()));

drop policy "tournaments: read" on public.tournaments;
create policy "tournaments: read" on public.tournaments for select to authenticated
  using (id in (select app_private.visible_tournaments()));

drop policy "roster: read" on public.roster;
create policy "roster: read" on public.roster for select to authenticated
  using (tournament_id in (select app_private.visible_tournaments()));

drop policy "games: read" on public.games;
create policy "games: read" on public.games for select to authenticated
  using (id in (select app_private.visible_games()));

drop policy "copies: read" on public.copies;
create policy "copies: read" on public.copies for select to authenticated
  using (id in (select app_private.visible_copies()));

drop policy "copy owners: read" on public.copy_owners;
create policy "copy owners: read" on public.copy_owners for select to authenticated
  using (person_id in (select app_private.visible_people()));

-- Scenario progress: for games you can see, when you can see everyone in the group.
drop policy "scenario groups: read" on public.scenario_groups;
create policy "scenario groups: read" on public.scenario_groups for select to authenticated
  using (game_id in (select app_private.visible_games()) and players <@ array(select app_private.visible_people()));

drop policy "plays: read" on public.plays;
create policy "plays: read" on public.plays for select to authenticated
  using (id in (select app_private.visible_plays()));

drop policy "play tournaments: read" on public.play_tournaments;
create policy "play tournaments: read" on public.play_tournaments for select to authenticated
  using (play_id in (select app_private.visible_plays()) and tournament_id in (select app_private.visible_tournaments()));

drop policy "results: read" on public.results;
create policy "results: read" on public.results for select to authenticated
  using (play_id in (select app_private.visible_plays()));

drop policy "favorites: yours and the people you play with" on public.favorites;
create policy "favorites: yours and the people you play with" on public.favorites for select to authenticated
  using (person_id in (select app_private.visible_people()) and game_id in (select app_private.visible_games()));

-- The change log names people and games, so it's for whoever made the change and the group's admins.
drop policy "changes: read" on public.changes;
create policy "changes: read" on public.changes for select to authenticated
  using (account_id = auth.uid() or app_private.is_admin(group_id));

-- ============================================================================================
-- Live updates: a bare "something changed in your group" (no names), instead of the change log itself.
-- ============================================================================================

create table public.change_signals (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  group_id    text references public.groups (id) on delete cascade,
  account_id  uuid                                -- who saved, so their own page doesn't reload twice
);
alter table public.change_signals enable row level security;
create policy "change signals: your groups" on public.change_signals for select to authenticated
  using (app_private.is_member(group_id));
grant select on public.change_signals to authenticated;

create function app_private.signal_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.change_signals where at < now() - interval '1 day';   -- only "just now" matters
  insert into public.change_signals (group_id, account_id) values (new.group_id, new.account_id);
  return null;
end $$;
create trigger changes_signal after insert on public.changes for each row execute function app_private.signal_change();

alter publication supabase_realtime add table public.change_signals;
alter publication supabase_realtime drop table public.changes;

-- ============================================================================================
-- load_all: as before, without who started a tournament.
-- ============================================================================================

create or replace function public.load_all() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'color', x.color, 'created_at', x.created_at, 'claimed', x.account_id is not null)), '[]'::jsonb)
      from public.people x),
    'groups', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.groups x),
    'memberships', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.memberships x),
    'tournaments', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.tournaments x),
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
    'me', jsonb_build_object(
      'signed_in', auth.uid() is not null,
      'person', (select p.id from public.people p where p.account_id = auth.uid() limit 1))
  )
$$;
grant execute on function public.load_all() to anon, authenticated;
