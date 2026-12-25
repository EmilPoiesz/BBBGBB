-- BBBGBB database, step 1: the tables, and the rules for who may read or change what.
-- See docs/ARCHITECTURE.md. Run once per Supabase project (SQL Editor → New query → paste → Run).
--
-- Ids are text, made by the site (p-…, g-…, t-…), the same ids as in data/bbbgbb.json.
-- Rows are read back in created_at order, which keeps lists in the order they were added.

-- ============================================================================================
-- Tables
-- ============================================================================================

-- Everyone who plays. Nobody needs a login to be a player: account_id stays empty until the
-- person claims their player with an invite link (step 3). Results and copies point at the
-- person, so claiming brings all their games and their library along.
create table public.people (
  id          text primary key,
  name        text not null check (length(btrim(name)) between 1 and 60),
  color       int,                       -- index into the site's avatar colours
  account_id  uuid unique references auth.users (id) on delete set null,
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now()
);

-- A crew that plays together, e.g. friends or family. Groups decide who may record and see what.
create table public.groups (
  id              text primary key,
  name            text not null check (length(btrim(name)) between 1 and 60),
  public_results  boolean not null default true,   -- anyone with the link can read its results
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now()
);

create table public.memberships (
  group_id    text not null references public.groups (id) on delete cascade,
  person_id   text not null references public.people (id) on delete cascade,
  role        text not null default 'member' check (role in ('admin', 'member')),
  created_at  timestamptz not null default now(),
  primary key (group_id, person_id)
);

-- Seasons and tournaments, each inside a group, each with its own players (the roster).
create table public.tournaments (
  id          text primary key,
  group_id    text not null references public.groups (id) on delete cascade,
  name        text not null check (length(btrim(name)) between 1 and 60),
  kind        text not null default 'tournament' check (kind in ('season', 'tournament')),
  open        boolean not null default true,
  created_at  timestamptz not null default now()
);

create table public.roster (
  tournament_id  text not null references public.tournaments (id) on delete cascade,
  person_id      text not null references public.people (id) on delete cascade,
  created_at     timestamptz not null default now(),
  primary key (tournament_id, person_id)
);

-- The games: what a game is and how it's scored. Who owns it is in copies.
create table public.games (
  id              text primary key,
  name            text not null check (length(btrim(name)) between 1 and 60),
  kind            text not null default 'board' check (kind in ('board', 'cards')),
  family          text,                   -- standalone games in one series, e.g. Bohnanza
  min_players     int,
  max_players     int,
  play_time       int,                    -- minutes
  decks           int,                    -- card games
  jokers          boolean not null default false,
  coop            boolean not null default false,
  team_size       int,
  winner_only     boolean not null default false,
  scenario_label  text,                   -- e.g. Mission
  scenario_count  int,
  scenarios_done  int[],                  -- older hand-ticked scenarios, kept as they were
  role_label      text,                   -- e.g. Faction
  roles           text[] not null default '{}',
  setup           jsonb not null default '[]',   -- [{ label: 'Map', options: ['Autumn', …] }]
  expansions      text[] not null default '{}',
  image           text,                   -- a link, or a small picture as a data: URL
  image_credit    text,
  notes           text,
  extra           jsonb not null default '{}',   -- any other fields from the data file, kept as they are
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  version         int not null default 1      -- goes up on every change, so two editors can't overwrite each other
);

-- A physical copy of a game. Two owners of one copy = co-owned (a couple); two copies = two boxes.
create table public.copies (
  id          text primary key,
  game_id     text not null references public.games (id) on delete cascade,
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now()
);

create table public.copy_owners (
  copy_id     text not null references public.copies (id) on delete cascade,
  person_id   text not null references public.people (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (copy_id, person_id)
);

-- Scenario progress groups (e.g. "Orreveien crew" in Bomb Busters): the players and any hand-ticked scenarios.
create table public.scenario_groups (
  id          text primary key,
  game_id     text not null references public.games (id) on delete cascade,
  name        text,
  players     text[] not null default '{}',   -- person ids
  done        int[] not null default '{}',     -- scenarios ticked off by hand
  created_at  timestamptz not null default now()
);

-- One recorded game ("play"), in one group, counting for some of that group's tournaments.
create table public.plays (
  id                 text primary key,
  group_id           text not null references public.groups (id) on delete cascade,
  game_id            text not null references public.games (id) on delete restrict,
  date               date not null,
  notes              text,
  setup              jsonb,                  -- { Map: 'Winter' }
  expansions         text[],
  winner_only        boolean not null default false,
  coop_won           boolean,                -- co-op and solo games: won or lost. Empty for a competitive game.
  coop_score         numeric,
  scenarios          int[],                  -- scenarios played this session
  scenario_group_id  text,                   -- which scenario_groups row it counts for, if any
  extra              jsonb not null default '{}',
  recorded_by        uuid default auth.uid(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  version            int not null default 1
);

create table public.play_tournaments (
  play_id        text not null references public.plays (id) on delete cascade,
  tournament_id  text not null references public.tournaments (id) on delete cascade,
  created_at     timestamptz not null default now(),
  primary key (play_id, tournament_id)
);

-- Who played, and how each did. Co-op and solo games have no rank.
create table public.results (
  play_id     text not null references public.plays (id) on delete cascade,
  person_id   text not null references public.people (id) on delete restrict,
  rank        int,
  points      int,
  team        text,
  role        text,
  turn        int,
  created_at  timestamptz not null default now(),
  primary key (play_id, person_id)
);

create index on public.memberships (person_id);
create index on public.tournaments (group_id);
create index on public.roster (person_id);
create index on public.copies (game_id);
create index on public.copy_owners (person_id);
create index on public.plays (group_id, date);
create index on public.plays (game_id);
create index on public.play_tournaments (tournament_id);
create index on public.results (person_id);

-- ============================================================================================
-- Helpers for the rules. They live in their own schema, which the public API doesn't expose.
-- "Security definer" lets a rule look things up without tripping over the rules themselves.
-- ============================================================================================

create schema if not exists app_private;
grant usage on schema app_private to anon, authenticated;

-- Is the signed-in person a member (or an admin) of this group?
create function app_private.is_member(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships m join public.people p on p.id = m.person_id
    where m.group_id = g and p.account_id = auth.uid()
  )
$$;

create function app_private.is_admin(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships m join public.people p on p.id = m.person_id
    where m.group_id = g and m.role = 'admin' and p.account_id = auth.uid()
  )
$$;

-- Results are readable by members, and by anyone when the group shares its results.
create function app_private.can_read_group(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.groups where id = g and public_results) or app_private.is_member(g)
$$;

-- Do the signed-in person and this person play in a group together?
create function app_private.shares_group(person text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.memberships theirs
    join public.memberships mine on mine.group_id = theirs.group_id
    join public.people me on me.id = mine.person_id
    where theirs.person_id = person and me.account_id = auth.uid()
  )
$$;

-- May the signed-in person look after this person (their name, their library)? Yes for yourself,
-- and for players nobody has claimed yet who play in a group with you, or whom you added.
create function app_private.can_manage_person(person text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.people p
    where p.id = person
      and auth.uid() is not null
      and (p.account_id = auth.uid()
           or (p.account_id is null and (p.created_by = auth.uid() or app_private.shares_group(person))))
  )
$$;

-- Libraries are visible to yourself and to the people you play with.
create function app_private.can_see_library_of(person text) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
     and (exists (select 1 from public.people where id = person and account_id = auth.uid())
          or app_private.shares_group(person))
$$;

-- A game can be edited by anyone who looks after one of its owners. Games nobody owns
-- (card games, say) by anyone signed in.
create function app_private.can_edit_game(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    not exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = g)
    or exists (
      select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id
      where c.game_id = g and app_private.can_manage_person(o.person_id)
    )
  )
$$;

create function app_private.can_see_copy(copy text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.copies where id = copy and created_by = auth.uid())
      or exists (select 1 from public.copy_owners where copy_id = copy and app_private.can_see_library_of(person_id))
$$;

create function app_private.can_edit_copy(copy text) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    exists (select 1 from public.copy_owners where copy_id = copy and app_private.can_manage_person(person_id))
    or (not exists (select 1 from public.copy_owners where copy_id = copy)
        and exists (select 1 from public.copies where id = copy and created_by = auth.uid()))
  )
$$;

create function app_private.play_group(p text) returns text
language sql stable security definer set search_path = '' as $$
  select group_id from public.plays where id = p
$$;

create function app_private.tournament_group(t text) returns text
language sql stable security definer set search_path = '' as $$
  select group_id from public.tournaments where id = t
$$;

-- A recorded game can be changed by whoever recorded it, and by the group's admins.
create function app_private.can_edit_play(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.plays
    where id = p and auth.uid() is not null and (recorded_by = auth.uid() or app_private.is_admin(group_id))
  )
$$;

grant execute on all functions in schema app_private to anon, authenticated;

-- ============================================================================================
-- Triggers
-- ============================================================================================

-- Every change to a game or a recorded game bumps its version, so a save based on an older
-- version can be refused instead of silently overwriting someone else's change.
create function app_private.touch_row() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.version := old.version + 1;
  new.updated_at := now();
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  return new;
end $$;

create function app_private.touch_play() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.version := old.version + 1;
  new.updated_at := now();
  new.created_at := old.created_at;
  new.recorded_by := old.recorded_by;   -- who recorded it never changes
  new.group_id := old.group_id;         -- nor which group it belongs to
  return new;
end $$;

create trigger games_touch before update on public.games for each row execute function app_private.touch_row();
create trigger plays_touch before update on public.plays for each row execute function app_private.touch_play();

-- Whoever creates a group becomes its first admin (if they have a player).
create function app_private.add_creator_as_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.memberships (group_id, person_id, role)
  select new.id, p.id, 'admin' from public.people p
  where p.account_id = new.created_by
  order by p.created_at
  limit 1;
  return new;
end $$;

create trigger groups_creator_admin after insert on public.groups
for each row execute function app_private.add_creator_as_admin();

-- ============================================================================================
-- Rules (row-level security). Without a rule that allows it, nothing can be read or changed.
-- Visitors ("anon") can only read; changing anything needs a signed-in member.
-- ============================================================================================

alter table public.people           enable row level security;
alter table public.groups           enable row level security;
alter table public.memberships      enable row level security;
alter table public.tournaments      enable row level security;
alter table public.roster           enable row level security;
alter table public.games            enable row level security;
alter table public.copies           enable row level security;
alter table public.copy_owners      enable row level security;
alter table public.scenario_groups  enable row level security;
alter table public.plays            enable row level security;
alter table public.play_tournaments enable row level security;
alter table public.results          enable row level security;

-- People: visible where their group is; you can add players and look after unclaimed ones.
create policy "people: read" on public.people for select using (
  account_id = auth.uid()
  or created_by = auth.uid()
  or exists (select 1 from public.memberships m where m.person_id = people.id and app_private.can_read_group(m.group_id))
);
create policy "people: add" on public.people for insert to authenticated
  with check (created_by = auth.uid() and account_id is null);
create policy "people: edit" on public.people for update to authenticated
  using (app_private.can_manage_person(id)) with check (app_private.can_manage_person(id));
create policy "people: remove unclaimed" on public.people for delete to authenticated using (
  account_id is null and (
    created_by = auth.uid()
    or exists (select 1 from public.memberships m where m.person_id = people.id and app_private.is_admin(m.group_id))
  )
);

-- Groups: admins run them.
create policy "groups: read" on public.groups for select using (app_private.can_read_group(id) or created_by = auth.uid());
create policy "groups: create" on public.groups for insert to authenticated with check (created_by = auth.uid());
create policy "groups: edit" on public.groups for update to authenticated
  using (app_private.is_admin(id)) with check (app_private.is_admin(id));
create policy "groups: delete" on public.groups for delete to authenticated using (app_private.is_admin(id));

-- Memberships: members can bring in new players; only admins change roles or remove people.
create policy "memberships: read" on public.memberships for select using (app_private.can_read_group(group_id));
create policy "memberships: add" on public.memberships for insert to authenticated
  with check (app_private.is_admin(group_id) or (app_private.is_member(group_id) and role = 'member'));
create policy "memberships: change" on public.memberships for update to authenticated
  using (app_private.is_admin(group_id)) with check (app_private.is_admin(group_id));
create policy "memberships: remove" on public.memberships for delete to authenticated using (app_private.is_admin(group_id));

-- Tournaments and their rosters: members run them; deleting one takes an admin.
create policy "tournaments: read" on public.tournaments for select using (app_private.can_read_group(group_id));
create policy "tournaments: create" on public.tournaments for insert to authenticated with check (app_private.is_member(group_id));
create policy "tournaments: edit" on public.tournaments for update to authenticated
  using (app_private.is_member(group_id)) with check (app_private.is_member(group_id));
create policy "tournaments: delete" on public.tournaments for delete to authenticated using (app_private.is_admin(group_id));

create policy "roster: read" on public.roster for select using (app_private.can_read_group(app_private.tournament_group(tournament_id)));
create policy "roster: add" on public.roster for insert to authenticated
  with check (app_private.is_member(app_private.tournament_group(tournament_id)));
create policy "roster: remove" on public.roster for delete to authenticated
  using (app_private.is_member(app_private.tournament_group(tournament_id)));

-- Games: everyone can read what a game is; owners (and those looking after them) edit it.
create policy "games: read" on public.games for select using (true);
create policy "games: add" on public.games for insert to authenticated with check (created_by = auth.uid());
create policy "games: edit" on public.games for update to authenticated
  using (app_private.can_edit_game(id)) with check (true);
create policy "games: delete" on public.games for delete to authenticated using (app_private.can_edit_game(id));

-- Copies: who owns what is visible to the people you play with.
create policy "copies: read" on public.copies for select using (app_private.can_see_copy(id));
create policy "copies: add" on public.copies for insert to authenticated with check (created_by = auth.uid());
create policy "copies: delete" on public.copies for delete to authenticated using (app_private.can_edit_copy(id));

create policy "copy owners: read" on public.copy_owners for select using (app_private.can_see_library_of(person_id));
create policy "copy owners: add" on public.copy_owners for insert to authenticated
  with check (app_private.can_manage_person(person_id));
create policy "copy owners: remove" on public.copy_owners for delete to authenticated
  using (app_private.can_manage_person(person_id));

-- Scenario groups: readable with the history; any signed-in player can keep them up to date.
create policy "scenario groups: read" on public.scenario_groups for select using (true);
create policy "scenario groups: add" on public.scenario_groups for insert to authenticated
  with check (exists (select 1 from public.people where account_id = auth.uid()));
create policy "scenario groups: edit" on public.scenario_groups for update to authenticated
  using (exists (select 1 from public.people where account_id = auth.uid())) with check (true);
create policy "scenario groups: delete" on public.scenario_groups for delete to authenticated
  using (exists (select 1 from public.people where account_id = auth.uid()));

-- Recorded games: members record; the recorder and the group's admins change or delete.
create policy "plays: read" on public.plays for select using (app_private.can_read_group(group_id));
create policy "plays: record" on public.plays for insert to authenticated
  with check (app_private.is_member(group_id) and recorded_by = auth.uid());
create policy "plays: edit" on public.plays for update to authenticated
  using (app_private.can_edit_play(id)) with check (true);
create policy "plays: delete" on public.plays for delete to authenticated using (app_private.can_edit_play(id));

create policy "play tournaments: read" on public.play_tournaments for select
  using (app_private.can_read_group(app_private.play_group(play_id)));
create policy "play tournaments: add" on public.play_tournaments for insert to authenticated
  with check (app_private.can_edit_play(play_id)
              and app_private.tournament_group(tournament_id) = app_private.play_group(play_id));
create policy "play tournaments: remove" on public.play_tournaments for delete to authenticated
  using (app_private.can_edit_play(play_id));

create policy "results: read" on public.results for select using (app_private.can_read_group(app_private.play_group(play_id)));
create policy "results: add" on public.results for insert to authenticated with check (app_private.can_edit_play(play_id));
create policy "results: edit" on public.results for update to authenticated
  using (app_private.can_edit_play(play_id)) with check (app_private.can_edit_play(play_id));
create policy "results: remove" on public.results for delete to authenticated using (app_private.can_edit_play(play_id));

-- ============================================================================================
-- Table access for the public API. The rules above still decide which rows.
-- ============================================================================================

grant usage on schema public to anon, authenticated;
grant select on all tables in schema public to anon, authenticated;
grant insert, update, delete on all tables in schema public to authenticated;
revoke insert, update, delete on all tables in schema public from anon;
-- Emptying a whole table would skip the rules, so nobody gets to do that from outside.
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;

-- A player is only ever claimed through an invite (step 3), never by editing account_id directly.
revoke update on public.people from authenticated;
grant update (name, color) on public.people to authenticated;
