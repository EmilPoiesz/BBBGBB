-- One game, many libraries: what's yours stays yours, and what's shared is changed by a vote.
--
-- Everyone who has Azul has a copy of the same Azul. Until now editing it changed everything for everyone. Now:
--
-- * Your copy holds what's personal: your notes, the expansions you own, the colour you picked. A shared box shares
--   them. (Card games are nobody's, so their notes and colour stay on the game.)
-- * The rest (name, players, play time, roles, setup, picture…) is the same for everyone who has the game, and nobody
--   is in charge of it. Anyone who has it may fill in what's missing, and when nobody else has it, change anything.
--   Changing what's already there is suggested, and put to a vote.
-- * A vote: up to five of the others who have the game, drawn at random (those who have played lately first), are
--   asked. It goes live when at least two in three of the answers are yes. Silence is a yes: after a week without a no
--   it goes live too.
-- * Then everyone who has the game is told, and each of them may object, once. That's a new vote, on changing it back,
--   that asks people who weren't asked before where it can.
-- * The admin of the first group (the one everybody joins) can settle a vote that someone said no to.
-- * Nobody deletes a game that's in someone else's library.
--
--   propose_change    suggest a change to a game: which details become what, and why.
--   vote_change       yes or no, when you're asked.
--   object_change     it's live and you disagree: vote on changing it back.
--   take_back_change  you didn't mean it.
--   seen_change       OK, I've read it.
--   decide_change     the admin settles it.
--   settle_changes    votes whose week is up. No timer: the site calls it when load_all says there are any.
--
-- See docs/ARCHITECTURE.md ("Changing a game several people have"). Run once per project, after the earlier
-- migrations, and before the site that goes with it.

alter table public.copies add column if not exists expansions text[];  -- the ones that are in this box
alter table public.copies add column if not exists notes text check (notes is null or length(notes) <= 1000);
alter table public.copies add column if not exists color text check (color is null or color ~ '^#[0-9a-fA-F]{6}$');

create table public.game_changes (
  id            bigint generated always as identity primary key,
  game_id       text not null references public.games (id) on delete cascade,
  person_id     text references public.people (id) on delete set null,         -- who suggested it
  changes       jsonb not null,                                                -- { max_players: 5 }
  was           jsonb not null,                                                -- what those were when it was suggested
  note          text check (length(note) <= 500),                              -- why
  objection_to  bigint references public.game_changes (id) on delete cascade,  -- changing that one back
  by_admin      boolean not null default false,                                -- the admin settled it
  status        text not null default 'voting'
                check (status in ('voting', 'live', 'rejected', 'outdated', 'undone', 'withdrawn')),
  created_at    timestamptz not null default now(),
  decided_at    timestamptz
);
create index on public.game_changes (game_id);
create index on public.game_changes (objection_to);
create index game_changes_voting on public.game_changes (created_at) where status = 'voting';

-- Who was asked, what they said, and who still has to read how it ended.
create table public.game_change_people (
  change_id  bigint not null references public.game_changes (id) on delete cascade,
  person_id  text not null references public.people (id) on delete cascade,
  asked      boolean not null default false,
  vote       boolean,
  voted_at   timestamptz,
  news       boolean not null default false,
  primary key (change_id, person_id)
);
create index on public.game_change_people (person_id);

-- No rules: only the functions below read and change them. Nobody is told who voted what.
alter table public.game_changes enable row level security;
alter table public.game_change_people enable row level security;
revoke all on public.game_changes, public.game_change_people from anon, authenticated;
grant select on public.game_changes, public.game_change_people to service_role; -- the nightly backup reads everything

-- ============================================================================================
-- Who has a say
-- ============================================================================================

-- Who has a say in what a game is (g; null: every game): everyone who has joined and has it, and whoever added an owner
-- who hasn't joined. When there's nobody like that (a card game is nobody's): whoever has played it, or added it.
create function app_private.voters(g text) returns table (game_id text, person_id text)
language sql stable security definer set search_path = '' as $$
  with holder as (
    select c.game_id, case when p.account_id is not null then p.id else a.id end as person_id
    from public.copies c
    join public.copy_owners o on o.copy_id = c.id
    join public.people p on p.id = o.person_id
    left join public.people a on p.account_id is null and a.account_id = p.created_by
    where g is null or c.game_id = g
  )
  select h.game_id, h.person_id from holder h where h.person_id is not null
  union
  select x.game_id, p.id
  from public.plays x join public.results r on r.play_id = x.id join public.people p on p.id = r.person_id
  where p.account_id is not null and (g is null or x.game_id = g)
    and x.game_id not in (select h.game_id from holder h where h.person_id is not null)
  union
  select x.id, p.id
  from public.games x join public.people p on p.account_id = x.created_by
  where (g is null or x.id = g)
    and x.id not in (select h.game_id from holder h where h.person_id is not null)
$$;
revoke execute on function app_private.voters(text) from public, anon, authenticated;

-- The games someone else has a say in too, for load_all: there, changing what's there takes a vote.
create function app_private.games_with_others() returns setof text
language sql stable security definer set search_path = '' as $$
  select distinct v.game_id from app_private.voters(null) v where v.person_id is distinct from (select app_private.me())
$$;

-- May the signed-in player change what's already there, just like that? When nobody else has a say in it.
create function app_private.may_change_game(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.me() is not null
     and not exists (select 1 from app_private.voters(g) v where v.person_id <> app_private.me())
$$;

-- The admin of the group everybody joins (start_player: the first one). Making a group of your own doesn't make you this.
create function app_private.is_steward() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(app_private.is_admin((select id from public.groups order by created_at, id limit 1)), false)
$$;

-- Does someone else have it: an owner the signed-in player doesn't look after?
create function app_private.others_have(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id
    where c.game_id = g and not app_private.can_manage_person(o.person_id))
$$;

-- Touching a game at all: as before (you look after an owner, or nobody owns it), and whoever may change it. What they
-- may touch is up to keep_facts, below.
create or replace function app_private.can_edit_game(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.me() is not null and (
    not exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = g)
    or exists (
      select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id
      where c.game_id = g and app_private.can_manage_person(o.person_id)
    )
    or app_private.may_change_game(g)
  )
$$;

-- Deleting one: only when nobody else has it, or a say in it.
create function app_private.can_delete_game(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.may_change_game(g) and not app_private.others_have(g)
$$;

grant execute on function app_private.games_with_others(), app_private.is_steward() to anon, authenticated; -- load_all, as whoever calls it
grant execute on function app_private.may_change_game(text), app_private.others_have(text), app_private.can_delete_game(text) to authenticated;

drop policy "games: delete" on public.games;
create policy "games: delete" on public.games for delete to authenticated using (app_private.can_delete_game(id));

-- Nothing there yet?
create function app_private.is_blank(v jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select v is null or v in ('null'::jsonb, '""'::jsonb, '[]'::jsonb, '{}'::jsonb)
$$;
grant execute on function app_private.is_blank(jsonb) to authenticated;

-- What a save may change on a game others have a say in: only what's missing. It runs as whoever saves, so it holds for
-- saves from the site and not for the functions below (they check for themselves) or the SQL Editor.
-- (scenarios_done is progress, ticked by whoever plays, not a detail of the game. And a card game's colour is only
-- decoration: anyone may pick another.)
create function app_private.keep_facts() returns trigger
language plpgsql set search_path = '' as $$
declare
  was   jsonb;
  is_   jsonb;
  k     text;
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;
  new.created_by := old.created_by;   -- whoever added it has a say in it
  if new.kind is distinct from old.kind and app_private.others_have(old.id) then
    raise exception 'BBBGBB_DENIED' using detail = format('%s is in someone else’s library too, so it stays what it is.', old.name);
  end if;
  if app_private.may_change_game(old.id) then
    return new;
  end if;
  was := to_jsonb(old) - array['id', 'version', 'created_at', 'updated_at', 'created_by', 'scenarios_done'];
  is_ := to_jsonb(new);
  for k in select jsonb_object_keys(was) loop
    if not app_private.is_blank(was -> k) and (was -> k) is distinct from (is_ -> k)
       and not (k = 'extra' and (is_ -> k) @> ((was -> k) - 'color')) then
      raise exception 'BBBGBB_DENIED'
        using detail = format('Others have %s too. You can fill in what’s missing; changing what’s there takes a vote. Reload the page to suggest it.', old.name);
    end if;
  end loop;
  return new;
end $$;
create trigger games_keep_facts before update on public.games for each row execute function app_private.keep_facts();

-- ============================================================================================
-- Your copy: notes, expansions and colour
-- ============================================================================================

create policy "copies: edit" on public.copies for update to authenticated
  using (app_private.can_edit_copy(id)) with check (true);

create function app_private.tidy_copy() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    new.id := old.id;                 -- a copy stays a copy of the same game
    new.game_id := old.game_id;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.expansions := nullif(new.expansions, '{}');
  new.notes := nullif(btrim(new.notes), '');
  return new;
end $$;
create trigger copies_tidy before insert or update on public.copies for each row execute function app_private.tidy_copy();

-- Two copies turn out to be one box: what's noted on the one that goes, onto the one that stays. The one that stays
-- keeps its colour; notes and expansions of both are kept.
create function app_private.fold_copy(gone text, stays text) returns void
language sql volatile security definer set search_path = '' as $$
  update public.copies k
  set expansions = array(select e from unnest(coalesce(k.expansions, '{}') || coalesce(x.expansions, '{}')) with ordinality u(e, i)
                         group by e order by min(i)),
      notes = case when k.notes is null then x.notes
                   when x.notes is null or position(x.notes in k.notes) > 0 then k.notes
                   else left(k.notes || E'\n' || x.notes, 1000) end,
      color = coalesce(k.color, x.color)
  from public.copies x
  where k.id = stays and x.id = gone and gone <> stays
$$;
revoke execute on function app_private.fold_copy(text, text) from public, anon, authenticated;

-- ============================================================================================
-- Suggesting a change, and voting on it
-- ============================================================================================

-- How long a vote may take, how long you can object once it's live, and how many are asked.
create function app_private.vote_time() returns interval language sql immutable set search_path = '' as $$ select interval '7 days' $$;
create function app_private.object_time() returns interval language sql immutable set search_path = '' as $$ select interval '30 days' $$;
create function app_private.vote_size() returns integer language sql immutable set search_path = '' as $$ select 5 $$;

-- The details that are the same for everyone. (A card game's notes are its rules, so they are too.)
create function app_private.game_facts(kind text) returns text[]
language sql immutable set search_path = '' as $$
  select array['name', 'family', 'min_players', 'max_players', 'play_time', 'decks', 'jokers', 'coop', 'team_size', 'winner_only',
               'scenario_label', 'scenario_count', 'role_label', 'roles', 'setup', 'image', 'image_credit']
         || case when kind = 'cards' then array['notes'] else '{}'::text[] end
$$;

-- What those details are now: { max_players: 4 }, for the ones asked for.
create function app_private.facts_now(g text, keys jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(k, to_jsonb(x) -> k), '{}'::jsonb)
  from public.games x, jsonb_object_keys(coalesce(keys, '{}'::jsonb)) k
  where x.id = g
$$;

-- Has this player been in a recorded game lately, or recorded one? They're the ones likely to answer.
create function app_private.active_lately(person text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.plays p
    where p.date > current_date - 90
      and (p.recorded_by = (select x.account_id from public.people x where x.id = active_lately.person)
           or exists (select 1 from public.results r where r.play_id = p.id and r.person_id = active_lately.person)))
$$;

-- In the change log, with nobody's name: how a vote ended isn't one person's doing. (It also tells open pages to reload.)
create function app_private.log_vote(summary text, op jsonb) returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.changes (group_id, account_id, summary, ops)
  values ((select id from public.groups order by created_at, id limit 1), null, summary, jsonb_build_array(op))
$$;

-- Make a change that was voted for, and log it like any other save.
create function app_private.change_game(g text, changes jsonb, summary text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  before jsonb;
  cols   text;
begin
  select to_jsonb(x) into before from public.games x where x.id = g for update;
  select string_agg(format('%1$I = r.%1$I', k), ', ') into cols
  from jsonb_object_keys(changes) k where k = any (app_private.game_facts(before ->> 'kind'));
  if cols is null then
    return;
  end if;
  execute format('update public.games t set %s from jsonb_populate_record(null::public.games, $1) r where t.id = $2', cols) using changes, g;
  perform app_private.log_vote(summary, jsonb_build_object('table', 'games', 'op', 'update', 'key', jsonb_build_object('id', g), 'before', before, 'after', changes));
end $$;

-- Where a vote stands, and what comes of it: its status afterwards. With y yes, n no and r still to answer, it's live
-- as soon as two in three is certain, and turned down as soon as that can't be reached. After a week those who said
-- nothing don't count, and nobody saying no is a yes. A detail that's no longer what it was when the change was
-- suggested: nothing to vote on. verdict: the admin's, whatever the answers are.
create function app_private.settle_change(change bigint, verdict boolean default null) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  c       public.game_changes;
  gname   text;
  y       integer;
  n       integer;
  r       integer;
  result  text;
  how     text;
begin
  select * into c from public.game_changes x where x.id = settle_change.change for update;
  if c.id is null or (c.status <> 'voting' and verdict is null) then
    return c.status;
  end if;
  select g.name into gname from public.games g where g.id = c.game_id for update;
  select count(*) filter (where p.vote), count(*) filter (where not p.vote), count(*) filter (where p.asked and p.vote is null)
    into y, n, r
  from public.game_change_people p where p.change_id = c.id;
  if app_private.facts_now(c.game_id, c.changes) is distinct from c.was then
    result := 'outdated';
  elsif verdict is not null then
    result := case when verdict then 'live' else 'rejected' end;
  elsif c.created_at <= now() - app_private.vote_time() then
    result := case when y >= 2 * n then 'live' else 'rejected' end;
  elsif y > 0 and y >= 2 * (n + r) then
    result := 'live';
  elsif y + r < 2 * n then
    result := 'rejected';
  else
    return 'voting';
  end if;
  update public.game_changes set status = result, decided_at = now(), by_admin = verdict is not null where id = c.id;

  how := case when verdict is not null then 'settled by the admin' else format('%s yes, %s no', y, n) end;
  if result = 'live' then
    perform app_private.change_game(c.game_id, c.changes,
      format(case when c.objection_to is null then '%s changed by a vote (%s)' else 'A change to %s was undone by a vote (%s)' end, gname, how));
    if c.objection_to is not null then
      update public.game_changes set status = 'undone', decided_at = now() where id = c.objection_to;
      update public.game_change_people set news = false where change_id = c.objection_to;
    end if;
  else
    perform app_private.log_vote(format(case when result = 'outdated' then 'A suggested change to %s was overtaken' else 'A change to %s was turned down (%s)' end, gname, how),
                                 jsonb_build_object('table', 'game_changes', 'op', result, 'key', jsonb_build_object('id', c.id)));
  end if;

  -- Who hears about it. Live: everyone who has the game, and whoever suggested it. Otherwise: whoever suggested it,
  -- and when it was turned down, the admin, who can settle it.
  insert into public.game_change_people (change_id, person_id, news)
  select c.id, who.person_id, true
  from (
    select c.person_id where c.person_id is not null
    union
    select v.person_id from app_private.voters(c.game_id) v where result = 'live'
    union
    select m.person_id from public.memberships m join public.people p on p.id = m.person_id
    where result = 'rejected' and m.role = 'admin' and p.account_id is not null
      and m.group_id = (select id from public.groups order by created_at, id limit 1)
  ) who
  on conflict (change_id, person_id) do update set news = true;
  return result;
end $$;

-- Start a vote: who's asked. For an objection, people who weren't asked about the change first, and whoever suggested it
-- last. Then those who have played lately. Then chance. Returns how many were asked.
create function app_private.start_vote(g text, changes jsonb, was jsonb, note text, objection_to bigint default null) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  me     text := app_private.me();
  cid    bigint;
  asked  integer;
  words  text := nullif(btrim(coalesce(start_vote.note, '')), '');
begin
  if length(words) > 500 then
    raise exception 'BBBGBB_DENIED' using detail = 'Say why in at most 500 letters.';
  end if;
  if exists (select 1 from public.game_changes c where c.game_id = g and c.status = 'voting' and c.changes ?| array(select jsonb_object_keys(start_vote.changes))) then
    raise exception 'BBBGBB_DENIED' using detail = 'That’s being voted on already. Wait for the answers first.';
  end if;
  insert into public.game_changes (game_id, person_id, changes, was, note, objection_to)
  values (g, me, start_vote.changes, start_vote.was, words, start_vote.objection_to) returning id into cid;
  insert into public.game_change_people (change_id, person_id, asked)
  select cid, v.person_id, true
  from app_private.voters(g) v
  left join public.game_changes first on first.id = start_vote.objection_to
  where v.person_id <> me
  order by v.person_id is not distinct from first.person_id,
           exists (select 1 from public.game_change_people p where p.change_id = first.id and p.person_id = v.person_id and p.asked),
           not app_private.active_lately(v.person_id),
           random()
  limit app_private.vote_size();
  get diagnostics asked = row_count;
  if asked = 0 then
    raise exception 'BBBGBB_DENIED' using detail = 'Nobody else has it: you can change it yourself.';
  end if;
  return asked;
end $$;

revoke execute on function app_private.vote_time(), app_private.object_time(), app_private.vote_size(), app_private.game_facts(text),
  app_private.facts_now(text, jsonb), app_private.active_lately(text), app_private.log_vote(text, jsonb),
  app_private.change_game(text, jsonb, text), app_private.settle_change(bigint, boolean),
  app_private.start_vote(text, jsonb, jsonb, text, bigint) from public, anon, authenticated;

-- Suggest a change to a game: which details become what ({ "max_players": 5 }), and why. Returns how many were asked.
-- Not while one of those details is being voted on; and what was turned down can't be tried again by the same person for
-- a month (someone else may).
create function public.propose_change(game text, changes jsonb, note text default null) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  me      text := app_private.me();
  g       public.games;
  typed   jsonb;
  clean   jsonb;
  merged  jsonb;
  asked   integer;
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  perform app_private.settle_change(c.id) from public.game_changes c   -- its week may be up
  where c.game_id = propose_change.game and c.status = 'voting';
  select * into g from public.games x where x.id = propose_change.game for update;
  if g.id is null or not (g.id in (select app_private.visible_games())) then
    raise exception 'BBBGBB_DENIED' using detail = 'That game isn’t there any more.';
  end if;

  -- Only the shared details, as their own types, and only what would really change.
  typed := to_jsonb(jsonb_populate_record(null::public.games, coalesce(propose_change.changes, '{}'::jsonb)));
  select jsonb_object_agg(k, v) into clean
  from (
    select k, case when typed -> k <> 'null'::jsonb then typed -> k
                   when k in ('roles', 'setup') then '[]'::jsonb
                   when k in ('jokers', 'coop', 'winner_only') then 'false'::jsonb
                   else 'null'::jsonb end as v
    from jsonb_object_keys(coalesce(propose_change.changes, '{}'::jsonb)) k
    where k = any (app_private.game_facts(g.kind))
  ) x
  where v is distinct from (to_jsonb(g) -> k);
  if clean is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Change what should be different first.';
  end if;
  merged := to_jsonb(g) || clean;
  if length(btrim(coalesce(merged ->> 'name', ''))) not between 1 and 60 then
    raise exception 'BBBGBB_DENIED' using detail = 'Give the game a name (up to 60 letters).';
  end if;
  if (merged ->> 'min_players')::int > (merged ->> 'max_players')::int then
    raise exception 'BBBGBB_DENIED' using detail = 'Min players can’t be more than max players.';
  end if;
  if clean ? 'setup' and (jsonb_typeof(clean -> 'setup') <> 'array' or exists (
       select 1 from jsonb_array_elements(clean -> 'setup') c
       where jsonb_typeof(c -> 'label') is distinct from 'string' or jsonb_typeof(c -> 'options') is distinct from 'array')) then
    raise exception 'BBBGBB_DENIED' using detail = 'That game setup doesn’t look right.';
  end if;
  if length(clean::text) > 600000 then
    raise exception 'BBBGBB_DENIED' using detail = 'That’s too much for one suggestion. Try a smaller picture.';
  end if;
  if exists (
       select 1 from public.game_changes c
       where c.game_id = g.id and c.person_id = me
         and c.status in ('rejected', 'undone', 'withdrawn') and c.decided_at > now() - app_private.object_time()
         and not exists (select 1 from jsonb_object_keys(c.changes) k where (clean -> k) is distinct from (c.changes -> k))) then
    raise exception 'BBBGBB_DENIED' using detail = 'That was turned down less than a month ago. Someone else who has the game can suggest it.';
  end if;

  asked := app_private.start_vote(g.id, clean, app_private.facts_now(g.id, clean), propose_change.note);
  perform app_private.log_request(format('%s suggested a change to %s', (select name from public.people where id = me), g.name), g.id);
  return asked;
end $$;

-- Yes or no, when you're asked. Returns where it stands: 'voting' while others still have to answer.
create function public.vote_change(change bigint, yes boolean) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  me      text := app_private.me();
  c       public.game_changes;
  result  text;
begin
  select * into c from public.game_changes x where x.id = vote_change.change for update;
  update public.game_change_people p set vote = vote_change.yes, voted_at = now()
  where p.change_id = c.id and p.person_id = me and p.asked and c.status = 'voting' and vote_change.yes is not null;
  if not found then
    raise exception 'BBBGBB_DENIED' using detail = 'That vote is over already.';
  end if;
  result := app_private.settle_change(c.id);
  if (result = 'live' and yes) or (result = 'rejected' and not yes) then   -- as you wanted, and you know it now
    update public.game_change_people p set news = false where p.change_id = c.id and p.person_id = me;
  end if;
  return result;
end $$;

-- You have the game, and a change that's live isn't right: vote on changing it back. Once each, within a month.
create function public.object_change(change bigint, note text default null) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  me     text := app_private.me();
  c      public.game_changes;
  gname  text;
  asked  integer;
begin
  select * into c from public.game_changes x where x.id = object_change.change for update;
  select g.name into gname from public.games g where g.id = c.game_id for update;
  if me is null or c.id is null or c.objection_to is not null or c.status <> 'live' or c.person_id is not distinct from me
     or c.decided_at <= now() - app_private.object_time()
     or not exists (select 1 from app_private.voters(c.game_id) v where v.person_id = me) then
    raise exception 'BBBGBB_DENIED' using detail = 'You can’t object to that (any more).';
  end if;
  if exists (select 1 from public.game_changes x where x.objection_to = c.id and x.status = 'voting') then
    raise exception 'BBBGBB_DENIED' using detail = 'Someone has objected already: it’s being voted on.';
  end if;
  if exists (select 1 from public.game_changes x where x.objection_to = c.id and x.person_id = me) then
    raise exception 'BBBGBB_DENIED' using detail = 'You’ve objected to that once already.';
  end if;
  if app_private.facts_now(c.game_id, c.changes) is distinct from c.changes then
    raise exception 'BBBGBB_DENIED' using detail = format('%s has changed again since.', gname);
  end if;
  asked := app_private.start_vote(c.game_id, c.was, c.changes, object_change.note, c.id);
  update public.game_change_people p set news = false where p.change_id = c.id and p.person_id = me;
  perform app_private.log_request(format('%s objected to a change to %s', (select name from public.people where id = me), gname), c.game_id);
  return asked;
end $$;

-- You suggested it (or objected), and didn't mean it. Once someone has answered it counts as turned down, so nobody
-- keeps trying until the right people are asked.
create function public.take_back_change(change bigint) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  c  public.game_changes;
begin
  select * into c from public.game_changes x where x.id = take_back_change.change for update;
  if c.id is null or c.status <> 'voting' or c.person_id is distinct from app_private.me() or app_private.me() is null then
    raise exception 'BBBGBB_DENIED' using detail = 'That vote is over already.';
  end if;
  if exists (select 1 from public.game_change_people p where p.change_id = c.id and p.vote is not null) then
    update public.game_changes set status = 'withdrawn', decided_at = now() where id = c.id;
  else
    delete from public.game_changes where id = c.id;
  end if;
  return 'withdrawn';
end $$;

-- OK, I've read how it ended.
create function public.seen_change(change bigint) returns void
language sql volatile security definer set search_path = '' as $$
  update public.game_change_people p set news = false where p.change_id = seen_change.change and p.person_id = app_private.me()
$$;

-- The admin settles it: a vote someone said no to, or an objection, either way; or one that was turned down after all.
create function public.decide_change(change bigint, live boolean) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  c       public.game_changes;
  result  text;
begin
  select * into c from public.game_changes x where x.id = decide_change.change for update;
  if not app_private.is_steward() or c.id is null or live is null
     or not ((c.status = 'voting' and (c.objection_to is not null or exists (select 1 from public.game_change_people p where p.change_id = c.id and not p.vote)))
             or (c.status = 'rejected' and live)) then
    raise exception 'BBBGBB_DENIED' using detail = 'There’s nothing to settle there (any more).';
  end if;
  if c.status = 'rejected' and app_private.facts_now(c.game_id, c.changes) is distinct from c.was then
    raise exception 'BBBGBB_DENIED' using detail = 'That game has changed since.';
  end if;
  if c.status = 'rejected' and exists (select 1 from public.game_changes x where x.game_id = c.game_id and x.status = 'voting'
                                         and x.changes ?| array(select jsonb_object_keys(c.changes))) then
    raise exception 'BBBGBB_DENIED' using detail = 'That’s being voted on again. Settle that one.';
  end if;
  result := app_private.settle_change(c.id, live);
  update public.game_change_people p set news = false where p.change_id = c.id and p.person_id = app_private.me();
  return result;
end $$;

-- Votes whose week is up: any? (for load_all), and settle them. Returns how many there were.
create function app_private.votes_due() returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.me() is not null
     and exists (select 1 from public.game_changes c where c.status = 'voting' and c.created_at <= now() - app_private.vote_time())
$$;
create function public.settle_changes() returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  due  bigint;
  n    integer := 0;
begin
  if app_private.me() is null then
    return 0;
  end if;
  for due in select c.id from public.game_changes c where c.status = 'voting' and c.created_at <= now() - app_private.vote_time()
             order by c.created_at, c.id limit 50 loop
    begin
      perform app_private.settle_change(due);
    exception when integrity_constraint_violation or data_exception then   -- it can't be made: don't trip over it every time
      update public.game_changes set status = 'outdated', decided_at = now() where id = due;
    end;
    n := n + 1;
  end loop;
  return n;
end $$;

revoke execute on function public.propose_change(text, jsonb, text), public.vote_change(bigint, boolean), public.object_change(bigint, text),
  public.take_back_change(bigint), public.seen_change(bigint), public.decide_change(bigint, boolean), public.settle_changes() from public, anon;
grant execute on function public.propose_change(text, jsonb, text), public.vote_change(bigint, boolean), public.object_change(bigint, text),
  public.take_back_change(bigint), public.seen_change(bigint), public.decide_change(bigint, boolean), public.settle_changes() to authenticated;

-- What there is for you, for load_all. role: 'vote' you're asked; 'mine' you suggested it, and it's being voted on;
-- 'settle' the admin can; 'open' it's being voted on, for a game you have; 'news' how it ended. How many said yes or
-- no only once it's over (or to the admin, when it's theirs to settle), and never who. Two people with the same game
-- needn't know each other, and who has a game is only for people they play with: then there's no name with it.
create function app_private.my_changes() returns jsonb
language sql stable security definer set search_path = '' as $$
  with you as (select app_private.me() as id, app_private.is_steward() as steward),
  yours as (select v.game_id from app_private.voters(null) v where v.person_id = (select id from you)),
  c as (
    select x.*, g.name as game_name, you.id as me, you.steward, coalesce(p.news, false) as news,
           coalesce(p.asked and p.vote is null, false) as to_answer,
           n.yes, n.no, n.asked, x.game_id in (select game_id from yours) as has_it,
           app_private.facts_now(x.game_id, x.changes) as facts
    from you
    join public.game_changes x on you.id is not null
    join public.games g on g.id = x.game_id
    left join public.game_change_people p on p.change_id = x.id and p.person_id = you.id
    cross join lateral (
      select count(*) filter (where q.vote) as yes, count(*) filter (where not q.vote) as no, count(*) filter (where q.asked) as asked
      from public.game_change_people q where q.change_id = x.id) n
    where x.status = 'voting' or (p.news and x.decided_at > now() - app_private.object_time())
  ),
  shown as (
    select c.*, c.steward and (c.objection_to is not null or c.no > 0) as disputed,
           case when c.status <> 'voting' then case when c.person_id = c.me or (c.status = 'live' and c.has_it) or (c.status = 'rejected' and c.steward) then 'news' end
                when c.person_id = c.me then 'mine'
                when c.facts <> c.was then null          -- overtaken: settled when its week is up
                when c.to_answer then 'vote'
                when c.steward and (c.objection_to is not null or c.no > 0) then 'settle'
                when c.has_it then 'open' end as role
    from c
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'game', s.game_id, 'game_name', s.game_name, 'role', s.role, 'status', s.status,
           'changes', s.changes, 'was', s.was - 'image', 'note', s.note,
           'objection', s.objection_to is not null, 'mine', s.person_id is not distinct from s.me,
           'person', p.id, 'name', p.name, 'color', p.color,
           'asked', s.asked, 'answered', s.yes + s.no,
           'yes', case when s.status <> 'voting' or s.disputed then s.yes end,
           'no', case when s.status <> 'voting' or s.disputed then s.no end,
           'until', s.created_at + app_private.vote_time(),
           'by_admin', s.by_admin,
           'can_object', s.status = 'live' and s.objection_to is null and s.has_it and s.person_id is distinct from s.me and s.facts = s.changes
                         and not exists (select 1 from public.game_changes o where o.objection_to = s.id and (o.status = 'voting' or o.person_id = s.me)),
           'objected', exists (select 1 from public.game_changes o where o.objection_to = s.id and o.status = 'voting'),
           'can_decide', (s.disputed and s.role in ('mine', 'settle')) or (s.steward and s.status = 'rejected' and s.facts = s.was))
         order by s.created_at, s.id), '[]'::jsonb)
  from shown s
  left join public.people p on p.id = s.person_id and p.id <> s.me and p.id in (select app_private.visible_people())
  where s.role is not null
$$;
grant execute on function app_private.my_changes(), app_private.votes_due() to anon, authenticated; -- load_all, as whoever calls it

-- ============================================================================================
-- What was there before, and knows about the copies now
-- ============================================================================================

-- Answer a request to you, as before. When two copies turn out to be one box, what was noted on both is kept.
create or replace function public.answer_request(request bigint, accept boolean) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  me  text := app_private.me();
  r   public.requests;
  cid text;
  gname text;
  result text := case when accept then 'done' else 'declined' end;
begin
  select * into r from public.requests where id = answer_request.request for update;
  if me is null or r.id is null or r.owner <> me then
    raise exception 'BBBGBB_DENIED' using detail = 'That request isn’t there any more.';
  end if;
  select name into gname from public.games where id = r.game_id;
  if accept and r.kind = 'share' then
    select c.id into cid from public.copies c join public.copy_owners o on o.copy_id = c.id
    where c.game_id = r.game_id and o.person_id = me order by c.created_at, c.id limit 1;
    if cid is null then
      delete from public.requests where id = r.id;
      raise exception 'BBBGBB_DENIED' using detail = 'You don’t have that game any more.';
    end if;
    insert into public.copy_owners (copy_id, person_id) values (cid, r.requester) on conflict do nothing;
    perform app_private.fold_copy(c.id, cid) from public.copies c
    where c.game_id = r.game_id and c.id <> cid
      and exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id = r.requester)
      and not exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id <> r.requester);
    delete from public.copies c
    where c.game_id = r.game_id and c.id <> cid
      and exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id = r.requester)
      and not exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id <> r.requester);
    perform app_private.log_request(format('%s and %s share %s', (select name from public.people where id = me),
                                           (select name from public.people where id = r.requester), gname), r.game_id);
    result := 'shared';
  elsif accept and r.kind = 'add' then
    if not exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = r.game_id and o.person_id = me) then
      cid := 'cp-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
      insert into public.copies (id, game_id, created_by) values (cid, r.game_id, auth.uid());
      insert into public.copy_owners (copy_id, person_id) values (cid, me);
    end if;
    perform app_private.log_request(format('%s added %s to their library (suggested by %s)', (select name from public.people where id = me), gname,
                                           (select name from public.people where id = r.requester)), r.game_id);
    result := 'added';
  elsif accept and r.kind = 'coown' then
    if r.copy_id is null or not exists (select 1 from public.copies where id = r.copy_id) then
      delete from public.requests where id = r.id;
      raise exception 'BBBGBB_DENIED' using detail = 'That copy isn’t there any more.';
    end if;
    insert into public.copy_owners (copy_id, person_id) values (r.copy_id, me) on conflict do nothing;
    perform app_private.fold_copy(c.id, r.copy_id) from public.copies c
    where c.game_id = r.game_id and c.id <> r.copy_id
      and exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id = me)
      and not exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id <> me);
    delete from public.copies c
    where c.game_id = r.game_id and c.id <> r.copy_id
      and exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id = me)
      and not exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id <> me);
    perform app_private.log_request(format('%s co-owns %s with %s', (select name from public.people where id = me), gname,
                                           (select name from public.people where id = r.requester)), r.game_id);
    result := 'coowned';
  elsif r.kind = 'left' then
    if accept then
      delete from public.copy_owners where copy_id = r.copy_id and person_id = me;
      delete from public.copies c where c.id = r.copy_id and not exists (select 1 from public.copy_owners o where o.copy_id = c.id);
      perform app_private.log_request(format('%s removed %s from their library too', (select name from public.people where id = me), gname), r.game_id);
      result := 'removed';
    else
      result := 'kept';
    end if;
  end if;
  delete from public.requests where id = r.id;
  -- A game made only for this suggestion: nobody owns or played it, nobody else is asked about it, and whoever
  -- suggested it added it. It goes too.
  if not accept and r.kind = 'add' then
    delete from public.games g
    where g.id = r.game_id
      and g.created_by = (select p.account_id from public.people p where p.id = r.requester)
      and not exists (select 1 from public.copies c where c.game_id = g.id)
      and not exists (select 1 from public.plays x where x.game_id = g.id)
      and not exists (select 1 from public.requests q where q.game_id = g.id);
  end if;
  return result;
end $$;

-- Merging players, as before; what was noted on a copy that's folded into another is kept.
create or replace function app_private.merge_into(keep text, gone text, summary text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  k            public.people;
  g            public.people;
  clash        text;
  gone_plays   text[];
  gone_copies  text[];
  folded       text[];
  folded_rows  jsonb;
  before       jsonb;
begin
  select * into k from public.people where id = keep for update;
  select * into g from public.people where id = gone for update;
  if k.id is null or g.id is null then
    raise exception 'BBBGBB_MERGE' using detail = 'That player doesn’t exist any more.';
  end if;
  if keep = gone then
    raise exception 'BBBGBB_MERGE' using detail = 'Pick two different players.';
  end if;
  if g.account_id is not null then
    raise exception 'BBBGBB_MERGE' using detail = format('%s has a login, so they can’t be merged into someone else.', g.name);
  end if;
  select gm.name into clash
  from public.results a
  join public.results b on b.play_id = a.play_id and b.person_id = gone
  join public.plays p on p.id = a.play_id
  join public.games gm on gm.id = p.game_id
  where a.person_id = keep
  order by p.date
  limit 1;
  if clash is not null then
    raise exception 'BBBGBB_MERGE' using detail = format('%s and %s played %s together, so they’re two different people.', k.name, g.name, clash);
  end if;

  select coalesce(array_agg(play_id), '{}') into gone_plays from public.results where person_id = gone;
  select coalesce(array_agg(copy_id), '{}') into gone_copies from public.copy_owners where person_id = gone;
  before := jsonb_build_object(
    'person', to_jsonb(g),
    'results', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.results x where x.person_id = gone),
    'roster', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.roster x where x.person_id = gone),
    'memberships', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.memberships x where x.person_id = gone),
    'copy_owners', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.copy_owners x where x.person_id = gone),
    'favorites', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.favorites x where x.person_id = gone),
    'scenario_groups', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.scenario_groups x where gone = any (x.players)));

  update public.results set person_id = keep where person_id = gone;
  update public.plays set updated_at = now() where id = any (gone_plays);

  insert into public.roster (tournament_id, person_id, created_at)
    select tournament_id, keep, created_at from public.roster where person_id = gone
    on conflict do nothing;
  delete from public.roster where person_id = gone;
  insert into public.memberships (group_id, person_id, role, created_at)
    select group_id, keep, 'member', created_at from public.memberships where person_id = gone
    on conflict do nothing;
  delete from public.memberships where person_id = gone;

  insert into public.copy_owners (copy_id, person_id, created_at)
    select copy_id, keep, created_at from public.copy_owners where person_id = gone
    on conflict do nothing;
  delete from public.copy_owners where person_id = gone;
  -- The same box recorded for each of the two is one copy. The ones folded away are logged with their owners.
  select coalesce(array_agg(later.id), '{}') into folded
  from public.copies later
  where exists (select 1 from public.copy_owners o where o.copy_id = later.id and o.person_id = keep)
    and exists (
      select 1 from public.copies earlier
      where earlier.game_id = later.game_id
        and (earlier.created_at, earlier.id) < (later.created_at, later.id)
        and (earlier.id = any (gone_copies) or later.id = any (gone_copies))
        and array(select person_id from public.copy_owners where copy_id = earlier.id order by person_id)
          = array(select person_id from public.copy_owners where copy_id = later.id order by person_id));
  select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object(
           'owners', (select coalesce(jsonb_agg(to_jsonb(o)), '[]'::jsonb) from public.copy_owners o where o.copy_id = c.id))), '[]'::jsonb)
    into folded_rows
  from public.copies c where c.id = any (folded);
  -- What was noted on a folded copy (notes, expansions, colour) goes onto the one that's kept.
  perform app_private.fold_copy(later.id, (
    select earlier.id from public.copies earlier
    where earlier.game_id = later.game_id
      and array(select person_id from public.copy_owners where copy_id = earlier.id order by person_id)
        = array(select person_id from public.copy_owners where copy_id = later.id order by person_id)
    order by earlier.created_at, earlier.id limit 1))
  from public.copies later where later.id = any (folded);
  delete from public.copies where id = any (folded);

  insert into public.favorites (person_id, game_id, created_at)
    select keep, game_id, created_at from public.favorites where person_id = gone
    on conflict do nothing;
  delete from public.favorites where person_id = gone;

  update public.scenario_groups s
  set players = array(
    select p from unnest(array_replace(s.players, gone, keep)) with ordinality as u(p, i)
    group by p order by min(i))
  where gone = any (s.players);

  delete from public.people where id = gone;

  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = keep order by m.created_at limit 1),
          summary,
          jsonb_build_array(jsonb_build_object('table', 'people', 'op', 'merge', 'key', jsonb_build_object('id', gone),
                                               'into', keep, 'before', before, 'folded_copies', folded_rows)));
end $$;

-- load_all: as before, plus whether you may change each game just like that, and the votes that concern you.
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
    'games', (select coalesce(jsonb_agg((to_jsonb(x) - 'created_by') || jsonb_build_object(
        'may_change', (select app_private.me()) is not null and x.id not in (select app_private.games_with_others()))), '[]'::jsonb)
      from public.games x),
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
    'game_changes', app_private.my_changes(),
    'votes_due', app_private.votes_due(),
    'hidden', (select coalesce(jsonb_agg(h.hidden_id order by h.created_at), '[]'::jsonb) from public.hidden_people h),
    'me', jsonb_build_object(
      'signed_in', auth.uid() is not null,
      'person', (select p.id from public.people p where p.account_id = auth.uid() limit 1))
  )
$$;
grant execute on function public.load_all() to anon, authenticated;

-- ============================================================================================
-- What's there already
-- ============================================================================================

-- Notes, expansions and colours move from each board game to every copy of it: until now they were everyone's. The
-- change log keeps what each game had.
do $$
declare
  had jsonb;
begin
  select jsonb_agg(jsonb_build_object('table', 'games', 'op', 'move to copies', 'key', jsonb_build_object('id', g.id),
                                      'before', jsonb_build_object('expansions', g.expansions, 'notes', g.notes, 'color', g.extra -> 'color')))
    into had
  from public.games g where g.kind = 'board' and (g.expansions <> '{}' or g.notes is not null or g.extra ? 'color');
  if had is null then
    return;
  end if;
  update public.copies c
  set expansions = coalesce(c.expansions, g.expansions),
      notes = coalesce(c.notes, left(g.notes, 1000)),
      color = coalesce(c.color, substring(g.extra ->> 'color' from '^#[0-9a-fA-F]{6}$'))
  from public.games g
  where g.id = c.game_id and g.kind = 'board' and (g.expansions <> '{}' or g.notes is not null or g.extra ? 'color');
  insert into public.changes (summary, ops) values ('Notes, expansions and colours moved to each copy', had);
end $$;
alter table public.games disable trigger games_touch;   -- the same games: their versions stay
update public.games set expansions = '{}', notes = null, extra = extra - 'color'
where kind = 'board' and (expansions <> '{}' or notes is not null or extra ? 'color');
alter table public.games enable trigger games_touch;
