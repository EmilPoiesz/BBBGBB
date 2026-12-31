-- Pictures are your own.
--
-- Box art and faction art belong to their publishers. Until now a picture someone added was on the game, so everyone who
-- had it (and anyone searching for it) got it too. Now:
--
-- * copy_pictures: a picture is on your copy, and only you see it, and whoever co-owns that copy. Not the people you play
--   with (who do see your copy's notes), and not the admin. Of what: 'game' (its box), 'box:<id>' (an expansion) or
--   'name:<name>' (a faction, character or captain).
-- * Everyone else sees the game's initials on its colour, or a picture of their own.
-- * games.image, image_credit and pictures, and the pictures in games.boxes, stay empty. A page from before this that still
--   sends one is told to reload.
-- * Pictures are never in the change log or in a vote.
--
-- The pictures there are now each go to one copy: that of whoever added it, as far as the change log says, else the
-- admin's. One of a game neither of them has goes away. They're also taken out of old votes and the change log. This can't
-- be undone, except from a backup.
--
-- See docs/ARCHITECTURE.md ("Pictures"). Run once per project, after the earlier migrations, and before publishing the site
-- that goes with it. The last lines show how many pictures moved. The site before it works on the new database, without
-- pictures. Running it again does no harm. (A first version of this file, never published, also had icons for everyone; where
-- that one ran, running this one takes them off again.)

begin;

-- ============================================================================================
-- Your pictures
-- ============================================================================================

-- What a picture is of.
create or replace function app_private.picture_of_ok(what text) returns boolean
language sql immutable set search_path = '' as $$
  select what = 'game' or what ~ '^box:[A-Za-z0-9-]{1,40}$' or (what like 'name:%' and length(btrim(substr(what, 6))) between 1 and 60)
$$;
grant execute on function app_private.picture_of_ok(text) to authenticated;

create table if not exists public.copy_pictures (
  copy_id     text not null references public.copies (id) on delete cascade,
  what        text not null check (app_private.picture_of_ok(what)),
  image       text not null check (image ~ '^(data:image/|https?://)' and length(image) <= 600000),
  credit      text check (length(credit) <= 500),
  created_at  timestamptz not null default clock_timestamp(),
  primary key (copy_id, what)
);

-- The copies you're an owner of yourself. (Not those of players you look after, and an admin has no more than anyone.)
create or replace function app_private.my_copies() returns setof text
language sql stable security definer set search_path = '' as $$
  select o.copy_id from public.copy_owners o where o.person_id = (select app_private.me())
$$;
revoke execute on function app_private.my_copies() from public, anon;
grant execute on function app_private.my_copies() to authenticated;

alter table public.copy_pictures enable row level security;
drop policy if exists "copy pictures: your own" on public.copy_pictures;
create policy "copy pictures: your own" on public.copy_pictures for all to authenticated
  using (copy_id in (select app_private.my_copies())) with check (copy_id in (select app_private.my_copies()));
revoke all on public.copy_pictures from anon, authenticated;
grant select on public.copy_pictures to anon; -- load_all runs as the visitor too; the rules give them no rows
grant select, insert, update, delete on public.copy_pictures to authenticated;
grant select on public.copy_pictures to service_role; -- the nightly backup reads everything

-- Save changes and your pictures together: all of it or nothing. The changes as for apply_changes; the pictures by game, on
-- your copy of it: { "<game>": { "game": { "image": "…", "credit": "…" }, "name:Thief": null } }, null to take one off. The
-- pictures aren't in the change log. Runs as the caller, so the rules above apply.
create or replace function public.save_with_pictures(p_ops jsonb, p_summary text, p_group text, p_pictures jsonb) returns void
language plpgsql volatile security invoker set search_path = '' as $$
declare
  g    record;
  cid  text;
begin
  perform public.apply_changes(p_ops, p_summary, p_group);
  for g in select key as id, value as pictures from jsonb_each(coalesce(p_pictures, '{}'::jsonb)) loop
    select c.id into cid from public.copies c join public.copy_owners o on o.copy_id = c.id
    where c.game_id = g.id and o.person_id = app_private.me() order by c.created_at, c.id limit 1;
    if cid is null then
      raise exception 'BBBGBB_DENIED' using detail = 'Pictures go on your own copy: add the game to your library first.';
    end if;
    delete from public.copy_pictures p
    where p.copy_id = cid and p.what in (select x.key from jsonb_each(g.pictures) x where x.value = 'null'::jsonb);
    insert into public.copy_pictures (copy_id, what, image, credit)
    select cid, x.key, x.value ->> 'image', left(nullif(btrim(x.value ->> 'credit'), ''), 500)
    from jsonb_each(g.pictures) x where x.value <> 'null'::jsonb
    on conflict (copy_id, what) do update set image = excluded.image, credit = excluded.credit;
    if (select count(*) from public.copy_pictures p where p.copy_id = cid) > 300 then
      raise exception 'BBBGBB_DENIED' using detail = 'That’s a lot of pictures for one game: 300 at most.';
    end if;
  end loop;
end $$;
revoke execute on function public.save_with_pictures(jsonb, text, text, jsonb) from public, anon;
grant execute on function public.save_with_pictures(jsonb, text, text, jsonb) to authenticated;

-- Two copies turn out to be one box, as before; the pictures of both are kept too. Of the same thing: the one that stays has.
create or replace function app_private.fold_copy(gone text, stays text) returns void
language sql volatile security definer set search_path = '' as $$
  update public.copies k
  set expansions = array(select e from unnest(coalesce(k.expansions, '{}') || coalesce(x.expansions, '{}')) with ordinality u(e, i)
                         group by e order by min(i)),
      notes = case when k.notes is null then x.notes
                   when x.notes is null or position(x.notes in k.notes) > 0 then k.notes
                   else left(k.notes || E'\n' || x.notes, 1000) end,
      color = coalesce(k.color, x.color),
      house_rules = nullif(coalesce(x.house_rules, '{}') || coalesce(k.house_rules, '{}'), '{}')
  from public.copies x
  where k.id = stays and x.id = gone and gone <> stays;
  insert into public.copy_pictures (copy_id, what, image, credit, created_at)
  select stays, p.what, p.image, p.credit, p.created_at from public.copy_pictures p where p.copy_id = gone and gone <> stays
  on conflict (copy_id, what) do nothing;
$$;
revoke execute on function app_private.fold_copy(text, text) from public, anon, authenticated;

-- ============================================================================================
-- Pictures off the games
-- ============================================================================================

alter table public.games drop column if exists icons; -- (see the top)
drop function if exists app_private.icons_ok(jsonb);

-- A game's row, or what changes in one, without its pictures.
create or replace function app_private.without_pictures(v jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(v) <> 'object' then v
    else (v - array['image', 'image_credit', 'pictures'])
      || case when jsonb_typeof(v -> 'boxes') = 'array' then
           jsonb_build_object('boxes', (select coalesce(jsonb_agg(case when jsonb_typeof(b.x) = 'object' then b.x - array['image', 'credit'] else b.x end order by b.i), '[]'::jsonb)
                                        from jsonb_array_elements(v -> 'boxes') with ordinality b(x, i)))
         else '{}'::jsonb end
  end
$$;

-- Nobody puts a picture on a game again: a page from before this one is told.
create or replace function app_private.no_shared_pictures() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('anon', 'authenticated')
     and (new.image is not null or new.pictures <> '{}'::jsonb or jsonb_path_exists(new.boxes, '$[*].image')) then
    raise exception 'BBBGBB_DENIED' using detail = 'Pictures are your own now: only you see them. Reload the page, then add yours.';
  end if;
  return new;
end $$;
drop trigger if exists games_no_pictures on public.games;
create trigger games_no_pictures before insert or update on public.games for each row execute function app_private.no_shared_pictures();

-- As before, without pictures.
create or replace function app_private.game_facts(kind text) returns text[]
language sql immutable set search_path = '' as $$
  select array['name', 'family', 'min_players', 'max_players', 'play_time', 'decks', 'jokers', 'coop', 'team_size', 'winner_only',
               'sides', 'can_lose', 'no_turns', 'scores_points', 'low_wins',
               'scenario_label', 'scenario_count', 'role_label', 'roles', 'setup']
         || case when kind = 'cards' then array['notes'] else array['boxes'] end
$$;

-- (js/dbshape.js says the same: onlyAdds.)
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
    raise exception 'BBBGBB_DENIED' using detail = 'Give the two sides different names (up to 30 letters).';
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

-- Finding a game someone has added: what it is, as before, without anyone's picture of it.
create or replace function public.search_games(q text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', g.id, 'name', g.name, 'family', g.family, 'min_players', g.min_players, 'max_players', g.max_players,
           'play_time', g.play_time, 'coop', g.coop, 'owners', g.owners)
         order by lower(g.name), g.owners desc, g.id), '[]'::jsonb)
  from (select x.*, (select count(distinct o.person_id) from public.copies c join public.copy_owners o on o.copy_id = c.id
                     where c.game_id = x.id) as owners
        from public.games x
        where x.kind = 'board'
          and app_private.me() is not null
          and length(btrim(coalesce(q, ''))) >= 2
          and position(lower(btrim(q)) in lower(x.name)) > 0
        order by lower(x.name), x.id
        limit 8) g
$$;

-- load_all: as before, plus your own pictures, and none on the games.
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
    'games', (select coalesce(jsonb_agg((to_jsonb(x) - array['created_by', 'image', 'image_credit', 'pictures']) || jsonb_build_object(
        'may_change', (select app_private.me()) is not null and x.id not in (select app_private.games_with_others()))), '[]'::jsonb)
      from public.games x),
    'copies', (select coalesce(jsonb_agg(to_jsonb(x) - 'created_by'), '[]'::jsonb) from public.copies x),
    'copy_owners', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.copy_owners x),
    'copy_pictures', (select coalesce(jsonb_agg(jsonb_build_object('copy_id', x.copy_id, 'what', x.what, 'image', x.image, 'credit', x.credit)
        order by x.created_at, x.what), '[]'::jsonb) from public.copy_pictures x),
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

-- ============================================================================================
-- The pictures there are
-- ============================================================================================

-- Pictures that are on games, as before this: each to one copy (see the top), and out of the votes and the change log. Also
-- run after restoring a backup from before this (tools/restore-sql.mjs). Returns { moved, gone }, or null with nothing to do.
create or replace function app_private.pictures_to_copies() returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  admin   text;
  n       integer;
  moved   integer;
  result  jsonb;
begin
  select count(*) into n from public.games g where g.image is not null or g.pictures <> '{}'::jsonb or jsonb_path_exists(g.boxes, '$[*].image');
  if n > 0 then
    select m.person_id into admin from public.memberships m join public.people p on p.id = m.person_id
    where m.role = 'admin' and p.account_id is not null and m.group_id = (select x.id from public.groups x order by x.created_at, x.id limit 1)
    order by m.created_at, m.person_id limit 1;

    create temp table pictures_there on commit drop as
      select g.id as game, 'game' as what, g.image, g.image_credit as credit from public.games g
      union all
      select g.id, 'box:' || (b ->> 'id'), b ->> 'image', b ->> 'credit' from public.games g, jsonb_array_elements(g.boxes) b
      union all
      select g.id, 'name:' || btrim(p.key), p.value ->> 'image', p.value ->> 'credit' from public.games g, jsonb_each(g.pictures) p;
    delete from pg_temp.pictures_there t where t.image is null;

    -- Everything about a game that someone saved, or suggested and got.
    create temp table pictures_said on commit drop as
      select c.at, p.id as person, op -> 'key' ->> 'id' as game, (op -> 'after')::text as said
      from public.changes c join public.people p on p.account_id = c.account_id, jsonb_array_elements(c.ops) op
      where op ->> 'table' = 'games' and op ->> 'op' in ('insert', 'update') and (op -> 'after')::text like '%"image"%'
      union all
      select c.created_at, c.person_id, c.game_id, c.changes::text from public.game_changes c
      where c.status = 'live' and c.person_id is not null and c.changes::text like '%"image"%';

    insert into public.copy_pictures (copy_id, what, image, credit)
    select x.copy_id, x.what, x.image, left(nullif(btrim(x.credit), ''), 500)
    from (
      select t.*, (
        select c.id from public.copies c join public.copy_owners o on o.copy_id = c.id
        cross join lateral (
          select (select s.person from pg_temp.pictures_said s where s.game = t.game and position(to_jsonb(t.image)::text in s.said) > 0 order by s.at limit 1) as by_whom) a
        where c.game_id = t.game and o.person_id in (a.by_whom, admin)
        order by o.person_id is not distinct from a.by_whom desc, c.created_at, c.id limit 1) as copy_id
      from pg_temp.pictures_there t
      where app_private.picture_of_ok(t.what) and t.image ~ '^(data:image/|https?://)' and length(t.image) <= 600000) x
    where x.copy_id is not null
    on conflict (copy_id, what) do nothing;
    get diagnostics moved = row_count;
    select jsonb_build_object('moved', moved, 'gone', count(*) - moved) into result from pg_temp.pictures_there;
    drop table pg_temp.pictures_there, pg_temp.pictures_said;

    update public.games g set image = null, image_credit = null, pictures = '{}'::jsonb, boxes = app_private.without_pictures(to_jsonb(g)) -> 'boxes'
    where g.image is not null or g.image_credit is not null or g.pictures <> '{}'::jsonb or jsonb_path_exists(g.boxes, '$[*].image');
  end if;

  -- Votes: one that was only about pictures goes altogether.
  update public.game_changes c set changes = app_private.without_pictures(c.changes), was = app_private.without_pictures(c.was)
  where c.changes is distinct from app_private.without_pictures(c.changes) or c.was is distinct from app_private.without_pictures(c.was);
  delete from public.game_changes c where c.changes = '{}'::jsonb or c.changes = c.was;

  update public.changes c
  set ops = (select jsonb_agg(case when op.x ->> 'table' <> 'games' then op.x else
                op.x || case when op.x ? 'before' then jsonb_build_object('before', app_private.without_pictures(op.x -> 'before')) else '{}'::jsonb end
                     || case when op.x ? 'after' then jsonb_build_object('after', app_private.without_pictures(op.x -> 'after')) else '{}'::jsonb end end order by op.i)
             from jsonb_array_elements(c.ops) with ordinality op(x, i))
  where jsonb_path_exists(c.ops, '$[*] ? (@.table == "games").*.image ? (@ != null)') or jsonb_path_exists(c.ops, '$[*] ? (@.table == "games").*.pictures.*')
     or jsonb_path_exists(c.ops, '$[*] ? (@.table == "games").*.boxes[*].image');

  if result is not null then
    insert into public.changes (summary, ops)
    values (format('Pictures moved off the games: %s to a copy, %s gone', result ->> 'moved', result ->> 'gone'),
            jsonb_build_array(jsonb_build_object('table', 'copy_pictures', 'op', 'move to copies') || result));
  end if;
  return result;
end $$;

revoke execute on function app_private.without_pictures(jsonb), app_private.no_shared_pictures(), app_private.pictures_to_copies() from public, anon, authenticated;

select app_private.pictures_to_copies();

commit;

-- How it went: how many pictures each player has now, and what the move said.
select coalesce(p.name, '(all)') as whose, count(x.what) as pictures,
       (select c.summary from public.changes c where c.summary like 'Pictures moved off the games:%' order by c.at desc limit 1) as moved
from public.copy_pictures x join public.copy_owners o on o.copy_id = x.copy_id join public.people p on p.id = o.person_id
group by grouping sets ((p.name), ());
