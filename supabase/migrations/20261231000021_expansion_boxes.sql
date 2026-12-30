-- Expansions: what's in each box.
--
-- Until now an expansion was only a name on someone's copy. Now a game knows its expansions, the same for everyone who
-- has it: games.boxes, [{ "id", "name", "image", "credit", "roles", "setup", "players" }]. All but the id and name may
-- be left out:
--
-- * roles and setup: what it adds, by name: { "roles": ["Lizard Cult"], "setup": { "Map": ["Lake"] } }. Those are also
--   on the game's own lists (games.roles, games.setup), where one that's in no expansion comes with the game itself.
-- * players: with it, the game is for up to this many.
--
-- Which ones you own is still on your copy (copies.expansions), by name; renaming one here renames it there.
--
-- It's a detail of the game like the others: you may fill in what's missing (another expansion, its picture, what else
-- it adds, with the new roles and options that brings), and changing what's there takes a vote.
--
-- What people have noted on their copies becomes each game's list. Recorded games stay as they are.
--
-- See docs/ARCHITECTURE.md ("Expansions"). Run once per project, after the earlier migrations, and before the site that
-- goes with it.

begin;

-- A list of names?
create or replace function app_private.names_ok(v jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
begin
  if v is null or jsonb_typeof(v) <> 'array' then
    return false;
  end if;
  return not exists (select 1 from jsonb_array_elements(v) x where jsonb_typeof(x) <> 'string');
end $$;

-- Is this a list of expansions as described above, each with an id and a name of its own?
create or replace function app_private.boxes_ok(v jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  b     jsonb;
  ids   text[] := '{}';
  names text[] := '{}';
begin
  if v is null or jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 60 then
    return false;
  end if;
  for b in select x from jsonb_array_elements(v) x loop
    if jsonb_typeof(b) <> 'object' or b - array['id', 'name', 'image', 'credit', 'roles', 'setup', 'players'] <> '{}'::jsonb
       or jsonb_typeof(b -> 'id') is distinct from 'string' or (b ->> 'id') !~ '^[A-Za-z0-9-]{1,40}$'
       or jsonb_typeof(b -> 'name') is distinct from 'string' or length(btrim(b ->> 'name')) not between 1 and 60
       or (b ->> 'id') = any (ids) or lower(btrim(b ->> 'name')) = any (names) then
      return false;
    end if;
    ids := ids || (b ->> 'id');
    names := names || lower(btrim(b ->> 'name'));
    if (b ? 'image' and (jsonb_typeof(b -> 'image') <> 'string' or (b ->> 'image') !~ '^(data:image/|https?://)'))
       or (b ? 'credit' and jsonb_typeof(b -> 'credit') <> 'string')
       or (b ? 'players' and (jsonb_typeof(b -> 'players') <> 'number' or (b ->> 'players')::numeric not between 1 and 30))
       or (b ? 'roles' and not app_private.names_ok(b -> 'roles')) then
      return false;
    end if;
    if b ? 'setup' then
      if jsonb_typeof(b -> 'setup') <> 'object' then
        return false;
      end if;
      if exists (select 1 from jsonb_each(b -> 'setup') s where not app_private.names_ok(s.value)) then
        return false;
      end if;
    end if;
  end loop;
  return true;
end $$;
grant execute on function app_private.boxes_ok(jsonb), app_private.names_ok(jsonb) to authenticated;

alter table public.games add column if not exists boxes jsonb not null default '[]' check (app_private.boxes_ok(boxes));

-- A detail that's the same for everyone who has the game. (Card games have no expansions.)
create or replace function app_private.game_facts(kind text) returns text[]
language sql immutable set search_path = '' as $$
  select array['name', 'family', 'min_players', 'max_players', 'play_time', 'decks', 'jokers', 'coop', 'team_size', 'winner_only',
               'sides', 'can_lose', 'low_wins',
               'scenario_label', 'scenario_count', 'role_label', 'roles', 'setup', 'image', 'image_credit']
         || case when kind = 'cards' then array['notes'] else array['boxes'] end
$$;

-- Does this only add to what was there? Expansions: every one still there, with everything it had. Roles and setup
-- options: every one still there, and each new one comes with an expansion. (js/dbshape.js says the same: onlyAdds.)
create or replace function app_private.only_adds(col text, was jsonb, is_ jsonb, boxes jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select case
    when not is_ @> was then false
    when col = 'boxes' then true
    when col = 'roles' then not exists (
      select 1 from jsonb_array_elements(is_) r
      where not was @> jsonb_build_array(r) and not exists (select 1 from jsonb_array_elements(boxes) b where b -> 'roles' @> jsonb_build_array(r)))
    when col = 'setup' then not exists (
      select 1 from jsonb_array_elements(is_) c, jsonb_array_elements(c -> 'options') o
      where not was @> jsonb_build_array(jsonb_build_object('label', c -> 'label', 'options', jsonb_build_array(o)))
        and not exists (select 1 from jsonb_array_elements(boxes) b where b -> 'setup' -> (c ->> 'label') @> jsonb_build_array(o)))
    else false
  end
$$;
grant execute on function app_private.only_adds(text, jsonb, jsonb, jsonb) to authenticated;

-- What a save may change on a game others have a say in, as before: what's missing, and now also what an expansion adds.
create or replace function app_private.keep_facts() returns trigger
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
    if (was -> k) is distinct from (is_ -> k) and old.kind = 'cards' then
      raise exception 'BBBGBB_DENIED'
        using detail = format('Others know %s too, and keep how they play it: what you change is your own version. Reload the page to do that.', old.name);
    end if;
    if not app_private.is_blank(was -> k) and (was -> k) is distinct from (is_ -> k)
       and not (k in ('boxes', 'roles', 'setup') and app_private.boxes_ok(new.boxes) and app_private.only_adds(k, was -> k, is_ -> k, new.boxes)) then
      raise exception 'BBBGBB_DENIED'
        using detail = format('Others have %s too. You can fill in what’s missing; changing what’s there takes a vote. Reload the page to suggest it.', old.name);
    end if;
  end loop;
  return new;
end $$;

-- An expansion renamed, or taken off the list: also on the copies that have it.
create or replace function app_private.rename_on_copies() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  b    record;
begin
  for b in
    select o ->> 'name' as was, (select n ->> 'name' from jsonb_array_elements(new.boxes) n where n ->> 'id' = o ->> 'id') as is_
    from jsonb_array_elements(old.boxes) o
  loop
    if b.is_ is null then
      update public.copies set expansions = array_remove(expansions, b.was) where game_id = new.id and b.was = any (expansions);
    elsif b.is_ <> b.was then
      update public.copies set expansions = array_replace(expansions, b.was, b.is_) where game_id = new.id and b.was = any (expansions);
    end if;
  end loop;
  return null;
end $$;
revoke execute on function app_private.rename_on_copies() from public, anon, authenticated;
drop trigger if exists games_boxes_copies on public.games;
create trigger games_boxes_copies after update of boxes on public.games for each row
  when (old.boxes is distinct from new.boxes) execute function app_private.rename_on_copies();

-- As before, knowing expansions.
create or replace function public.propose_change(game text, changes jsonb, note text default null) returns integer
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
                   when k in ('roles', 'setup', 'boxes') then '[]'::jsonb
                   when k in ('jokers', 'coop', 'winner_only', 'can_lose', 'low_wins') then 'false'::jsonb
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
  if clean ? 'sides' and clean -> 'sides' <> 'null'::jsonb and not app_private.sides_ok(array(select jsonb_array_elements_text(clean -> 'sides'))) then
    raise exception 'BBBGBB_DENIED' using detail = 'Give the two sides different names (up to 30 letters).';
  end if;
  if clean ? 'boxes' and not app_private.boxes_ok(clean -> 'boxes') then
    raise exception 'BBBGBB_DENIED' using detail = 'Those expansions don’t look right. Give each one a name of its own.';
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

-- What people have noted on their copies so far: each game's list, the first noted first. The same name written with
-- other capitals is the same expansion, and gets written the same way.
alter table public.games disable trigger games_touch;   -- the same games: their versions stay
with noted as (
  select c.game_id, left(btrim(e.name), 60) as name, lower(left(btrim(e.name), 60)) as key, c.created_at, c.id, e.i
  from public.copies c join public.games g on g.id = c.game_id and g.kind = 'board' and g.boxes = '[]',
       unnest(c.expansions) with ordinality e(name, i)
  where btrim(e.name) <> ''
), one_each as (
  select distinct on (game_id, key) * from noted order by game_id, key, created_at, id, i
)
update public.games g
set boxes = (select jsonb_agg(jsonb_build_object('id', 'x' || substr(md5(g.id || ' ' || o.key), 1, 8), 'name', o.name) order by o.created_at, o.id, o.i)
             from one_each o where o.game_id = g.id)
where g.id in (select game_id from one_each);
alter table public.games enable trigger games_touch;
update public.copies c
set expansions = array(select coalesce(b ->> 'name', e.name)
                       from unnest(c.expansions) with ordinality e(name, i)
                       left join jsonb_array_elements(g.boxes) b on lower(b ->> 'name') = lower(left(btrim(e.name), 60))
                       order by e.i)
from public.games g
where g.id = c.game_id and g.kind = 'board'
  and exists (select 1 from unnest(c.expansions) x where not g.boxes @> jsonb_build_array(jsonb_build_object('name', x)));

commit;
