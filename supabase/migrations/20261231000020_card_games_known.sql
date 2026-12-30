-- Card games: you know them, you don't have them.
--
-- Everyone has a deck of cards; what counts is whether you know the game. And there's no one right way to play it:
-- every table has its house rules. So nothing about a card game goes to a vote any more:
--
-- * You know a card game when you've played it, or added it to your games. Adding it makes a copy that's yours, like a
--   board game's, only it stands for knowing it (own_game does card games too now).
-- * As long as nobody else knows it, you just change it. Once others do, what you change is your own version, on your
--   copy: copies.house_rules holds what you play (or call) differently, { "decks": 1, "notes": "Aces low" }. The
--   others keep theirs, and whoever comes to know it starts from the game as it was added.
-- * Votes on card games that are still going stop: what was suggested becomes the suggester's own version.
--
-- See docs/ARCHITECTURE.md ("Card games"). Run once per project, after the earlier migrations, and before the site that
-- goes with it.

begin;

alter table public.copies add column if not exists house_rules jsonb;

-- House rules as they're kept: only a card game's details, each of its own type, and nothing a game couldn't be.
create or replace function app_private.clean_house_rules(v jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  t     public.games;
  kept  jsonb;
begin
  if v is null or jsonb_typeof(v) <> 'object' then
    return null;
  end if;
  select jsonb_object_agg(k, v -> k) into kept
  from jsonb_object_keys(v) k
  where k = 'color' or (k = any (app_private.game_facts('cards')) and k not in ('role_label', 'roles', 'image', 'image_credit'));
  if kept is null then
    return null;
  end if;
  select * into t from jsonb_populate_record(null::public.games, kept - 'color');   -- each as its own type, or it isn't saved
  select jsonb_object_agg(k, case when k = 'color' then to_jsonb(kept ->> k) else to_jsonb(t) -> k end) into kept
  from jsonb_object_keys(kept) k;
  if (kept ? 'name' and length(btrim(coalesce(t.name, ''))) not between 1 and 60)
     or length(t.notes) > 1000 or length(kept::text) > 20000
     or (kept ->> 'color') !~ '^#[0-9a-fA-F]{6}$'
     or (t.sides is not null and not app_private.sides_ok(t.sides))
     or (t.setup is not null and jsonb_typeof(t.setup) <> 'null' and (jsonb_typeof(t.setup) <> 'array' or exists (
           select 1 from jsonb_array_elements(t.setup) c
           where jsonb_typeof(c -> 'label') is distinct from 'string' or jsonb_typeof(c -> 'options') is distinct from 'array'))) then
    raise exception 'BBBGBB_DENIED' using detail = 'Those details don’t look right.';
  end if;
  return kept;
end $$;
grant execute on function app_private.clean_house_rules(jsonb), app_private.game_facts(text) to authenticated;

-- As before; and house rules are for card games only.
create or replace function app_private.tidy_copy() returns trigger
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
  if new.house_rules is not null then
    new.house_rules := case when exists (select 1 from public.games g where g.id = new.game_id and g.kind = 'cards')
                            then app_private.clean_house_rules(new.house_rules) end;
  end if;
  return new;
end $$;

-- As before (two copies turn out to be one: merged players), keeping house rules too.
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
  where k.id = stays and x.id = gone and gone <> stays
$$;

-- Who has a say in what a game is, as before: everyone who has it. For a card game, everyone who knows it: whoever added
-- it to their games, has played it, or added it to BBBGBB.
create or replace function app_private.voters(g text) returns table (game_id text, person_id text)
language sql stable security definer set search_path = '' as $$
  with holder as (
    select c.game_id, case when p.account_id is not null then p.id else a.id end as person_id
    from public.copies c
    join public.copy_owners o on o.copy_id = c.id
    join public.people p on p.id = o.person_id
    left join public.people a on p.account_id is null and a.account_id = p.created_by
    where g is null or c.game_id = g
  ),
  -- Board games that somebody has: there, playing it or having added it gives no say.
  had as (
    select h.game_id from holder h join public.games x on x.id = h.game_id where h.person_id is not null and x.kind <> 'cards'
  )
  select h.game_id, h.person_id from holder h where h.person_id is not null
  union
  select x.game_id, p.id
  from public.plays x join public.results r on r.play_id = x.id join public.people p on p.id = r.person_id
  where p.account_id is not null and (g is null or x.game_id = g) and x.game_id not in (select had.game_id from had)
  union
  select x.id, p.id
  from public.games x join public.people p on p.account_id = x.created_by
  where (g is null or x.id = g) and x.id not in (select had.game_id from had)
$$;

-- Card games are there for everyone signed in, as before: also once someone has added one to their games. (Who knows it is
-- only for people they play with, like who has a board game.)
create or replace function app_private.visible_games() returns setof text
language sql stable security definer set search_path = '' as $$
  select g.id from public.games g
  where auth.uid() is not null and (
    g.kind = 'cards'
    or g.created_by = auth.uid()
    or not exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = g.id)
    or g.id in (select c.game_id from public.copies c where c.id in (select app_private.visible_copies()))
    or g.id in (select p.game_id from public.plays p where p.id in (select app_private.visible_plays()))
  )
$$;

-- Touching a game at all, as before; card games stay open to everyone signed in (keep_facts says what they may change).
create or replace function app_private.can_edit_game(g text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.me() is not null and (
    exists (select 1 from public.games x where x.id = g and x.kind = 'cards')
    or not exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = g)
    or exists (
      select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id
      where c.game_id = g and app_private.can_manage_person(o.person_id)
    )
    or app_private.may_change_game(g)
  )
$$;

-- What a save may change on a game others have a say in, as before. A card game others know: nothing at all, as what you
-- do differently is on your copy.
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
    if not app_private.is_blank(was -> k) and (was -> k) is distinct from (is_ -> k) then
      raise exception 'BBBGBB_DENIED'
        using detail = format('Others have %s too. You can fill in what’s missing; changing what’s there takes a vote. Reload the page to suggest it.', old.name);
    end if;
  end loop;
  return new;
end $$;

-- No votes on card games, whichever way one is started (suggesting a change, objecting to one).
create or replace function app_private.no_card_votes() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.games g where g.id = new.game_id and g.kind = 'cards') then
    raise exception 'BBBGBB_DENIED' using detail = 'Card games aren’t voted on: everyone has their own version. Reload the page and try again.';
  end if;
  return new;
end $$;
revoke execute on function app_private.no_card_votes() from public, anon, authenticated;
drop trigger if exists game_changes_no_cards on public.game_changes;
create trigger game_changes_no_cards before insert on public.game_changes for each row execute function app_private.no_card_votes();

-- Add a copy of this game to someone's library, as before: yours (the default), or that of someone you look after. For a
-- card game: they know it.
create or replace function public.own_game(game text, person text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  who  text := coalesce(own_game.person, app_private.me());
  g    public.games;
  cid  text;
  whose text;
begin
  if app_private.me() is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  select * into g from public.games where id = own_game.game;
  if g.id is null then
    raise exception 'BBBGBB_DENIED' using detail = 'That game isn’t there any more.';
  end if;
  if not app_private.can_manage_person(who) then
    raise exception 'BBBGBB_DENIED' using detail = 'Only they can add games to their library.';
  end if;
  select p.name into whose from public.people p where p.id = who;
  if exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = g.id and o.person_id = who) then
    return jsonb_build_object('already', true, 'name', g.name);
  end if;
  cid := 'cp-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  insert into public.copies (id, game_id, created_by) values (cid, g.id, auth.uid());
  insert into public.copy_owners (copy_id, person_id) values (cid, who);
  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = app_private.me() order by m.created_at limit 1),
          format('Add %s to %s’s library', g.name, whose),
          jsonb_build_array(jsonb_build_object('table', 'copies', 'op', 'insert', 'key', jsonb_build_object('id', cid),
                                               'after', jsonb_build_object('game_id', g.id, 'owner', who))));
  return jsonb_build_object('copy', cid, 'name', g.name);
end $$;

-- Take yourself (or a player you look after) off your copy of a game, as before. A card game you added yourself, that
-- nobody else has in their games and nobody has played, goes altogether: it was a mistake, or a try.
create or replace function public.leave_copy(game text, person text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  me    text := app_private.me();
  who   text := coalesce(leave_copy.person, app_private.me());
  cid   text;
  gname text;
  told  integer := 0;
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  if not app_private.can_manage_person(who) then
    raise exception 'BBBGBB_DENIED' using detail = 'Only they can change their library.';
  end if;
  select c.id into cid from public.copies c join public.copy_owners o on o.copy_id = c.id
  where c.game_id = leave_copy.game and o.person_id = who order by c.created_at, c.id limit 1;
  select name into gname from public.games where id = leave_copy.game;
  if cid is null then
    return jsonb_build_object('left', false, 'told', 0);
  end if;
  delete from public.copy_owners where copy_id = cid and person_id = who;
  if not exists (select 1 from public.copy_owners where copy_id = cid) then
    delete from public.copies where id = cid;
    delete from public.games g
    where g.id = leave_copy.game and g.kind = 'cards' and g.created_by = auth.uid()
      and not exists (select 1 from public.copies c where c.game_id = g.id)
      and not exists (select 1 from public.plays x where x.game_id = g.id);
  elsif who = me then
    insert into public.requests (kind, game_id, requester, owner, copy_id)
    select 'left', leave_copy.game, me, o.person_id, cid
    from public.copy_owners o join public.people p on p.id = o.person_id
    where o.copy_id = cid and p.account_id is not null and o.person_id <> me
    on conflict (game_id, requester, owner) where kind = 'left' do nothing;
    get diagnostics told = row_count;
  end if;
  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = me order by m.created_at limit 1),
          format('Remove %s from %s’s library', gname, (select name from public.people where id = who)),
          jsonb_build_array(jsonb_build_object('table', 'copy_owners', 'op', 'delete', 'key', jsonb_build_object('copy_id', cid, 'person_id', who))));
  return jsonb_build_object('left', true, 'told', told);
end $$;

-- Votes on card games that are still going: what was suggested is the suggester's own version now, and nobody is asked, or
-- told how an earlier one ended.
do $$
declare
  c    record;
  cid  text;
begin
  for c in
    select x.id, x.game_id, x.person_id, x.changes, p.account_id
    from public.game_changes x join public.games g on g.id = x.game_id join public.people p on p.id = x.person_id
    where g.kind = 'cards' and x.status = 'voting' and x.objection_to is null
    order by x.created_at, x.id
  loop
    select k.id into cid from public.copies k join public.copy_owners o on o.copy_id = k.id
    where k.game_id = c.game_id and o.person_id = c.person_id order by k.created_at, k.id limit 1;
    if cid is null then
      cid := 'cp-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
      insert into public.copies (id, game_id, created_by) values (cid, c.game_id, c.account_id);
      insert into public.copy_owners (copy_id, person_id) values (cid, c.person_id);
    end if;
    update public.copies k set house_rules = coalesce(k.house_rules, '{}') || c.changes where k.id = cid;
  end loop;
  update public.game_changes x set status = 'withdrawn', decided_at = now()
  from public.games g where g.id = x.game_id and g.kind = 'cards' and x.status = 'voting';
  update public.game_change_people p set news = false
  from public.game_changes x join public.games g on g.id = x.game_id
  where x.id = p.change_id and g.kind = 'cards' and p.news;
end $$;

commit;
