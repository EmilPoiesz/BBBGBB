-- Points, two sides, and games nobody wins.
--
-- * Points: any recorded game may note everyone's points (results.score). The site works the places out from them, and
--   you can still say someone won another way (four mermaids, a coalition, dominance): plays.won_by says how.
--   games.low_wins: in this game the lowest points win.
-- * Two sides (games.sides, e.g. {Mr. X,Detectives}): sides that needn't be the same size. In a recorded game each
--   player's side is their team, by its name.
-- * Everyone can lose (games.can_lose): the game may beat them all. Such a recorded game (plays.nobody_won) has no
--   places, and like a co-op game it counts for no leaderboard.
--
-- (results.points is something else: the place, kept from before.)
--
-- See docs/ARCHITECTURE.md. Run once per project, after the earlier migrations, and before the site that goes with it.

begin;

-- Do the two sides have a name each, and different ones?
create or replace function app_private.sides_ok(sides text[]) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(cardinality(sides) = 2
     and length(btrim(sides[1])) between 1 and 30 and length(btrim(sides[2])) between 1 and 30
     and lower(btrim(sides[1])) <> lower(btrim(sides[2])), false)
$$;
grant execute on function app_private.sides_ok(text[]) to authenticated;

alter table public.games add column if not exists sides text[] check (sides is null or app_private.sides_ok(sides));
alter table public.games add column if not exists can_lose boolean not null default false;
alter table public.games add column if not exists low_wins boolean not null default false;
alter table public.plays add column if not exists nobody_won boolean not null default false;
alter table public.plays add column if not exists won_by text check (won_by is null or length(won_by) <= 60);
alter table public.results add column if not exists score numeric;

-- The new ones are the same for everyone who has the game too, so changing them takes a vote as well.
create or replace function app_private.game_facts(kind text) returns text[]
language sql immutable set search_path = '' as $$
  select array['name', 'family', 'min_players', 'max_players', 'play_time', 'decks', 'jokers', 'coop', 'team_size', 'winner_only',
               'sides', 'can_lose', 'low_wins',
               'scenario_label', 'scenario_count', 'role_label', 'roles', 'setup', 'image', 'image_credit']
         || case when kind = 'cards' then array['notes'] else '{}'::text[] end
$$;

-- As before, knowing the new ones.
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
                   when k in ('roles', 'setup') then '[]'::jsonb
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

commit;
