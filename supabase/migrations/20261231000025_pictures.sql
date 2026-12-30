-- Pictures of what players pick: Root's factions, the Vagabond's characters, the Knaves' captains.
--
-- * games.pictures: by name, { "Vagabond": { "image": "data:image/webp;base64,…", "credit": "…" }, "Thief": { … } }. The same for
--   everyone who has the game. Something on two lists (the Thief is a character and a captain) has one picture.
-- * They're a detail of the game like the others: adding one fills in what's missing, and another picture, or none, for
--   something that has one takes a vote.
--
-- See docs/ARCHITECTURE.md ("Expansions"). Run once per project, after the earlier migrations, and before publishing the
-- site that goes with it (that one saves the new column). The site before it works on the new database.

begin;

create or replace function app_private.pictures_ok(v jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select case when v is null or jsonb_typeof(v) <> 'object' then false else
    (select count(*) from jsonb_object_keys(v)) <= 200
    and not exists (
      select 1 from jsonb_each(v) p
      where length(btrim(p.key)) not between 1 and 60 or jsonb_typeof(p.value) <> 'object'
         or case when jsonb_typeof(p.value) = 'object' then
              p.value - array['image', 'credit'] <> '{}'::jsonb
              or jsonb_typeof(p.value -> 'image') is distinct from 'string' or (p.value ->> 'image') !~ '^(data:image/|https?://)'
              or (p.value ? 'credit' and jsonb_typeof(p.value -> 'credit') <> 'string')
            end)
  end
$$;
grant execute on function app_private.pictures_ok(jsonb) to authenticated;

alter table public.games add column if not exists pictures jsonb not null default '{}' check (app_private.pictures_ok(pictures));

-- As before, knowing pictures.
create or replace function app_private.game_facts(kind text) returns text[]
language sql immutable set search_path = '' as $$
  select array['name', 'family', 'min_players', 'max_players', 'play_time', 'decks', 'jokers', 'coop', 'team_size', 'winner_only',
               'sides', 'can_lose', 'low_wins',
               'scenario_label', 'scenario_count', 'role_label', 'roles', 'setup', 'image', 'image_credit']
         || case when kind = 'cards' then array['notes'] else array['boxes', 'pictures'] end
$$;

-- Pictures: every one that was there is still the same. (js/dbshape.js says the same: onlyAdds.)
create or replace function app_private.only_adds(col text, was jsonb, is_ jsonb, boxes jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select case
    when not is_ @> was then false
    when col in ('boxes', 'pictures') then true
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
       and not (k in ('boxes', 'roles', 'setup', 'pictures') and app_private.boxes_ok(new.boxes) and app_private.only_adds(k, was -> k, is_ -> k, new.boxes)) then
      raise exception 'BBBGBB_DENIED'
        using detail = format('Others have %s too. You can fill in what’s missing; changing what’s there takes a vote. Reload the page to suggest it.', old.name);
    end if;
  end loop;
  return new;
end $$;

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
                   when k = 'pictures' then '{}'::jsonb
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
  if clean ? 'pictures' and not app_private.pictures_ok(clean -> 'pictures') then
    raise exception 'BBBGBB_DENIED' using detail = 'Those pictures don’t look right.';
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
