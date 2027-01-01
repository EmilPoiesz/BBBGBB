-- Teams with a name of their own: not just two sides any more, but as many as a game has.
--
-- * games.sides: the names of the teams in a game where they're always the same ({Mr. X,Detectives}), two to ten of them.
--   In a recorded game each player's team is that name; in any other team game it's a letter.
-- * games.team_size is from before the number of teams was picked when you record a game: any number there only says
--   that a game is played in teams.
--
-- See docs/ARCHITECTURE.md. Run once per project, after the earlier migrations. The site works without it, except for
-- saving a game with more than two names; the site before it works on the new database.

begin;

-- Does each team have a name, and a different one?
create or replace function app_private.sides_ok(sides text[]) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(cardinality(sides) between 2 and 10
     and (select bool_and(length(btrim(s)) between 1 and 30) and count(distinct lower(btrim(s))) = cardinality(sides)
          from unnest(sides) s), false)
$$;

-- Suggesting a change to a game: as before (20261231000028_own_pictures.sql), and it says so about the teams.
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
  typed := app_private.without_pictures(to_jsonb(jsonb_populate_record(null::public.games, coalesce(propose_change.changes, '{}'::jsonb))));
  select jsonb_object_agg(k, v) into clean
  from (
    select k, case when typed -> k <> 'null'::jsonb then typed -> k
                   when k in ('roles', 'setup', 'boxes') then '[]'::jsonb
                   when k in ('jokers', 'coop', 'winner_only', 'can_lose', 'no_turns', 'low_wins') then 'false'::jsonb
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
    raise exception 'BBBGBB_DENIED' using detail = 'Give each team a name of its own (two to ten teams, up to 30 letters).';
  end if;
  if clean ? 'boxes' and not app_private.boxes_ok(clean -> 'boxes') then
    raise exception 'BBBGBB_DENIED' using detail = 'Those expansions don’t look right. Give each one a name of its own.';
  end if;
  if length(clean::text) > 600000 then
    raise exception 'BBBGBB_DENIED' using detail = 'That’s too much for one suggestion.';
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

commit;
