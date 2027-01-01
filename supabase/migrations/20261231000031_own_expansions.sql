-- Expansions you own by themselves.
--
-- You can have an expansion without the game it goes with, or share one and not the other. Until now which expansions you
-- have was a list of names on your copy of the game (copies.expansions). Now each is a copy of its own:
--
-- * copies.box: which of the game's expansions this is a copy of (the id it has in games.boxes); none: the game itself. Such
--   a copy has its own owners, notes and pictures, like any other. Having one is having something of that game: you see the
--   game, and have a say in it.
-- * What an expansion adds to the game stays on the game (games.boxes), the same for everyone.
-- * load_all gives the copies of expansions apart (box_copies), with their owners.
-- * own_game, leave_copy and ask_share can be about an expansion. Leaving a game takes your expansions for it along, unless you
--   say otherwise; sharing one (ask_share, invite_coowner) can bring them along: requests.with_copies.
-- * A new copy of an expansion is for everyone who shares your copy of the game: the players you look after straight away, and
--   someone who has joined is asked first.
-- * search_games finds expansions too.
-- * A picture of an expansion, or of something it brings (a faction), is on your copy of that expansion, if you have one.
-- * An expansion taken off a game's list stays on the copies people have, out of sight: if it comes back (a change is undone), so
--   do those. (Nothing goes by name any more, so renaming one needs nothing either.)
--
-- What's on the copies now becomes copies of their own, with the same owners, and the pictures of what each brings.
--
-- See docs/ARCHITECTURE.md ("Expansions"). Run once per project, after the earlier migrations, and before publishing the site
-- that goes with it. The last lines show how many expansions everyone has. The site before it works on the new database, without
-- the expansions people have. Running it again does no harm.

begin;

-- ============================================================================================
-- What a copy is of
-- ============================================================================================

alter table public.copies add column if not exists box text check (box ~ '^[A-Za-z0-9-]{1,40}$');

-- Tidies a copy before it's saved, as before. A page from before this that still sends names of expansions is told.
create or replace function app_private.tidy_copy() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    new.id := old.id;                 -- a copy stays a copy of the same thing
    new.game_id := old.game_id;
    new.box := old.box;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.expansions := nullif(new.expansions, '{}');
  if new.expansions is not null and current_user in ('anon', 'authenticated') then
    raise exception 'BBBGBB_DENIED' using detail = 'Each expansion you have is a copy of its own now. Reload the page to say which ones you have.';
  end if;
  new.notes := nullif(btrim(new.notes), '');
  if new.house_rules is not null then
    new.house_rules := case when exists (select 1 from public.games g where g.id = new.game_id and g.kind = 'cards')
                            then app_private.clean_house_rules(new.house_rules) end;
  end if;
  return new;
end $$;

-- What a copy is of, as it's written: "Root", or "Homeland (Root)".
create or replace function app_private.copy_name(game text, box text) returns text
language sql stable security definer set search_path = '' as $$
  select case when copy_name.box is null then g.name
              when position(lower(g.name) in lower(b.name)) > 0 then b.name
              else coalesce(b.name, 'An expansion') || ' (' || g.name || ')' end
  from public.games g
  left join lateral (select x ->> 'name' as name from jsonb_array_elements(g.boxes) x where x ->> 'id' = copy_name.box) b on true
  where g.id = copy_name.game
$$;
revoke execute on function app_private.copy_name(text, text) from public, anon, authenticated;

-- Renaming an expansion, or taking it off the list, leaves the copies alone now.
drop trigger if exists games_boxes_copies on public.games;
drop function if exists app_private.rename_on_copies();

-- ============================================================================================
-- Your pictures: each on the copy it goes with
-- ============================================================================================

-- Is this picture (copy_pictures.what) of this expansion (one of games.boxes), or of something it brings?
create or replace function app_private.box_brings(box jsonb, what text) returns boolean
language sql immutable set search_path = '' as $$
  select what = 'box:' || (box ->> 'id')
      or (what like 'name:%' and (coalesce(box -> 'roles', '[]'::jsonb) ? substr(what, 6)
                                  or exists (select 1 from jsonb_each(coalesce(box -> 'setup', '{}'::jsonb)) s where s.value ? substr(what, 6))))
$$;
revoke execute on function app_private.box_brings(jsonb, text) from public, anon, authenticated;

-- Is it of something the game itself comes with? (A name can be both: a character in the game, and a captain in an expansion.)
create or replace function app_private.game_brings(game text, what text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(bool_or(
           (n.name = any (g.roles) and not exists (select 1 from jsonb_array_elements(g.boxes) b where b -> 'roles' ? n.name))
           or exists (select 1 from jsonb_array_elements(g.setup) c
                      where c -> 'options' ? n.name
                        and not exists (select 1 from jsonb_array_elements(g.boxes) b where b -> 'setup' -> (c ->> 'label') ? n.name))), false)
  from public.games g, (select substr(game_brings.what, 6) as name) n
  where g.id = game_brings.game and game_brings.what like 'name:%'
$$;
revoke execute on function app_private.game_brings(text, text) from public, anon, authenticated;

-- Your copies a picture could be on, the one it goes on first: of the game, for what the game itself comes with; of the first
-- expansion that brings it; of the game; then the rest. Which one you see goes the same way (js/dbshape.js: picturesByGame).
create or replace function app_private.picture_copies(game text, what text) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(c.id order by case when c.box is null then case when app_private.game_brings(c.game_id, picture_copies.what) then 0 else 1000 end
                                               when app_private.box_brings(b.v, picture_copies.what) then b.i else 1000 + b.i end,
                                          c.created_at, c.id), '{}')
  from public.copies c
  join public.games g on g.id = c.game_id
  left join lateral (select x.v, x.i from jsonb_array_elements(g.boxes) with ordinality x(v, i) where x.v ->> 'id' = c.box) b on true
  where c.game_id = picture_copies.game and c.id in (select app_private.my_copies()) and (c.box is null or b.i is not null)
$$;
revoke execute on function app_private.picture_copies(text, text) from public, anon;
grant execute on function app_private.picture_copies(text, text) to authenticated;

-- A save and your pictures at once, as before (20261231000028_own_pictures.sql).
create or replace function public.save_with_pictures(p_ops jsonb, p_summary text, p_group text, p_pictures jsonb) returns void
language plpgsql volatile security invoker set search_path = '' as $$
declare
  p      record;
  mine   text[];
begin
  perform public.apply_changes(p_ops, p_summary, p_group);
  for p in select g.key as game, x.key as what, x.value as picture
           from jsonb_each(coalesce(p_pictures, '{}'::jsonb)) g, jsonb_each(g.value) x loop
    mine := app_private.picture_copies(p.game, p.what);
    if cardinality(mine) = 0 then
      raise exception 'BBBGBB_DENIED' using detail = 'Pictures go on your own copy: add the game to your library first.';
    end if;
    if p.picture = 'null'::jsonb then   -- the one you see goes
      delete from public.copy_pictures x
      where x.what = p.what and x.copy_id = (select y.copy_id from public.copy_pictures y where y.what = p.what and y.copy_id = any (mine)
                                             order by array_position(mine, y.copy_id) limit 1);
      continue;
    end if;
    insert into public.copy_pictures (copy_id, what, image, credit)
    values (mine[1], p.what, p.picture ->> 'image', left(nullif(btrim(p.picture ->> 'credit'), ''), 500))
    on conflict (copy_id, what) do update set image = excluded.image, credit = excluded.credit;
    if (select count(*) from public.copy_pictures x where x.copy_id = mine[1]) > 300 then
      raise exception 'BBBGBB_DENIED' using detail = 'That’s a lot of pictures for one game: 300 at most.';
    end if;
  end loop;
end $$;
revoke execute on function public.save_with_pictures(jsonb, text, text, jsonb) from public, anon;
grant execute on function public.save_with_pictures(jsonb, text, text, jsonb) to authenticated;

-- ============================================================================================
-- The names on the copies: copies of their own
-- ============================================================================================

create or replace function app_private.expansions_to_copies() returns integer
language plpgsql set search_path = '' as $$
declare
  c     public.copies;
  b     jsonb;
  cid   text;
  whose text[];
  n     integer := 0;
begin
  -- A name that isn't on its game's list (from an older backup) goes on it first.
  with noted as (
    select distinct on (k.game_id, lower(left(btrim(e), 60))) k.game_id, left(btrim(e), 60) as name, k.created_at
    from public.copies k, unnest(k.expansions) e
    where btrim(e) <> '' and k.box is null
    order by k.game_id, lower(left(btrim(e), 60)), k.created_at
  )
  update public.games g
  set boxes = g.boxes || x.more
  from (select m.game_id, jsonb_agg(jsonb_build_object('id', 'x' || substr(md5(m.game_id || ' ' || lower(m.name)), 1, 8), 'name', m.name) order by m.created_at, m.name) as more
        from noted m join public.games y on y.id = m.game_id and y.kind = 'board'
        where not exists (select 1 from jsonb_array_elements(y.boxes) z where lower(btrim(z ->> 'name')) = lower(m.name))
        group by m.game_id) x
  where g.id = x.game_id;

  for c in select x.* from public.copies x where x.expansions is not null and x.box is null order by x.created_at, x.id loop
    for b in select e.v from public.games g, jsonb_array_elements(g.boxes) with ordinality e(v, i)
             where g.id = c.game_id and g.kind = 'board'
               and exists (select 1 from unnest(c.expansions) x where lower(left(btrim(x), 60)) = lower(btrim(e.v ->> 'name')))
             order by e.i loop
      whose := array(select o.person_id from public.copy_owners o where o.copy_id = c.id
                     and not exists (select 1 from public.copies x join public.copy_owners xo on xo.copy_id = x.id
                                     where x.game_id = c.game_id and x.box = b ->> 'id' and xo.person_id = o.person_id));
      continue when cardinality(whose) = 0;
      cid := 'cp-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
      insert into public.copies (id, game_id, box, created_by, created_at) values (cid, c.game_id, b ->> 'id', c.created_by, c.created_at);
      insert into public.copy_owners (copy_id, person_id, created_at)
        select cid, o.person_id, o.created_at from public.copy_owners o where o.copy_id = c.id and o.person_id = any (whose);
      update public.copy_pictures p set copy_id = cid where p.copy_id = c.id and app_private.box_brings(b, p.what) and not app_private.game_brings(c.game_id, p.what);
      n := n + 1;
    end loop;
  end loop;
  update public.copies set expansions = null where expansions is not null;

  if n > 0 then
    insert into public.changes (summary, ops)
    values (format('Expansions are copies of their own now: %s', n),
            jsonb_build_array(jsonb_build_object('table', 'copies', 'op', 'expansions to copies', 'copies', n)));
  end if;
  return n;
end $$;
revoke execute on function app_private.expansions_to_copies() from public, anon, authenticated;

select app_private.expansions_to_copies();

-- ============================================================================================
-- Requests: also about an expansion, or a game with its expansions
-- ============================================================================================

-- box: the expansion it's about. with_copies: about the game, and these copies of its expansions along with it.
alter table public.requests add column if not exists box text;
alter table public.requests add column if not exists with_copies text[];
drop index if exists public.requests_one_share;
drop index if exists public.requests_one_left;
create unique index requests_one_share on public.requests (game_id, requester, owner, coalesce(box, '')) where kind = 'share';
create unique index requests_one_left on public.requests (game_id, requester, owner, coalesce(box, '')) where kind = 'left';

-- Asked before this, when sharing a game brought its expansions along: still so.
update public.requests r
set with_copies = array(select c.id from public.copies c join public.copy_owners o on o.copy_id = c.id
                        where c.game_id = r.game_id and c.box is not null and o.person_id = case when r.kind = 'share' then r.owner else r.requester end)
where r.kind in ('share', 'coown') and r.box is null and r.with_copies is null;

-- What a request is about, in words: "Homeland (Root)", "Root and Homeland" or "Root and its 3 expansions".
create or replace function app_private.request_about(r public.requests) returns text
language sql stable security definer set search_path = '' as $$
  select app_private.copy_name(r.game_id, r.box)
         || case count(b.name) when 0 then '' when 1 then ' and ' || min(b.name) else format(' and its %s expansions', count(b.name)) end
  from public.copies c
  join public.games g on g.id = c.game_id
  cross join lateral (select x ->> 'name' as name from jsonb_array_elements(g.boxes) x where x ->> 'id' = c.box) b
  where c.id = any (r.with_copies)
$$;
revoke execute on function app_private.request_about(public.requests) from public, anon, authenticated;

create or replace function app_private.my_requests() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'kind', r.kind, 'game', r.game_id, 'box', r.box, 'game_name', app_private.request_about(r), 'note', r.note,
           'direction', case when r.owner = me.id then 'in' else 'out' end,
           'person', other.id, 'name', other.name, 'color', other.color) order by r.created_at), '[]'::jsonb)
  from public.requests r
  join public.people me on me.account_id = auth.uid() and me.id in (r.owner, r.requester)
  join public.people other on other.id = case when r.owner = me.id then r.requester else r.owner end
$$;
grant execute on function app_private.my_requests() to anon, authenticated;

-- Someone joins a copy. What they had of the same thing by themselves is that same box: it folds into this one.
create or replace function app_private.join_copy(cid text, who text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  c    public.copies;
  own  text;
begin
  select * into c from public.copies where id = cid;
  insert into public.copy_owners (copy_id, person_id) values (cid, who) on conflict do nothing;
  for own in select x.id from public.copies x
             where x.game_id = c.game_id and x.box is not distinct from c.box and x.id <> cid
               and array(select o.person_id from public.copy_owners o where o.copy_id = x.id) = array[who] loop
    perform app_private.fold_copy(own, cid);
    delete from public.copies where id = own;
  end loop;
end $$;
revoke execute on function app_private.join_copy(text, text) from public, anon, authenticated;

-- Ask to share someone's copy of a game (then with the expansions they have for it), or of an expansion (box).
drop function if exists public.ask_share(text, text, text);
create or replace function public.ask_share(game text, owner text, note text default null, box text default null) returns text
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare
  me    text := app_private.me();
  them  public.people;
  r     public.requests;
  about text := app_private.copy_name(ask_share.game, ask_share.box);
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  select * into them from public.people where id = ask_share.owner;
  if them.id is null or them.account_id is null or them.id = me or not (them.id in (select app_private.visible_people())) then
    raise exception 'BBBGBB_DENIED' using detail = 'You can only ask someone you play with who has joined.';
  end if;
  if not exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id
                 where c.game_id = ask_share.game and c.box is not distinct from ask_share.box and o.person_id = them.id) then
    raise exception 'BBBGBB_DENIED' using detail = format('%s doesn’t have that %s.', them.name, case when ask_share.box is null then 'game' else 'expansion' end);
  end if;
  if exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id join public.copy_owners mine on mine.copy_id = c.id
             where c.game_id = ask_share.game and c.box is not distinct from ask_share.box and o.person_id = them.id and mine.person_id = me) then
    raise exception 'BBBGBB_DENIED' using detail = format('You already share %s’s copy.', them.name);
  end if;
  insert into public.requests (kind, game_id, box, requester, owner, note, with_copies)
  values ('share', ask_share.game, ask_share.box, me, them.id, nullif(btrim(coalesce(ask_share.note, '')), ''),
          case when ask_share.box is null then
            array(select c.id from public.copies c join public.copy_owners o on o.copy_id = c.id
                  where c.game_id = ask_share.game and c.box is not null and o.person_id = them.id
                    and not exists (select 1 from public.copy_owners x where x.copy_id = c.id and x.person_id = me)
                  order by c.created_at, c.id) end)
  on conflict (game_id, requester, owner, coalesce(box, '')) where kind = 'share'
  do update set note = excluded.note, with_copies = excluded.with_copies
  returning * into r;
  perform app_private.log_request(format('%s asked %s to share %s', (select name from public.people where id = me), them.name, about), r.game_id);
  return 'asked';
end $$;
revoke execute on function public.ask_share(text, text, text, text) from public, anon;
grant execute on function public.ask_share(text, text, text, text) to authenticated;

-- Ask someone who has joined to confirm they co-own a copy: of a game (with_copies: and of these expansions), or of an expansion.
drop function if exists public.invite_coowner(text, text);
create or replace function public.invite_coowner(copy text, person text, with_copies text[] default null) returns text
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare
  me   text := app_private.me();
  them public.people;
  c    public.copies;
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  them := app_private.joined_other(invite_coowner.person);
  select * into c from public.copies where id = invite_coowner.copy;
  if c.id is null or not exists (select 1 from public.copy_owners o where o.copy_id = c.id and app_private.can_manage_person(o.person_id)) then
    raise exception 'BBBGBB_DENIED' using detail = 'That copy isn’t yours.';
  end if;
  if exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id = them.id) then
    return 'already';
  end if;
  insert into public.requests (kind, game_id, box, requester, owner, copy_id, with_copies)
  values ('coown', c.game_id, c.box, me, them.id, c.id,
          array(select x.id from public.copies x
                where x.id = any (invite_coowner.with_copies) and x.game_id = c.game_id and x.box is not null and x.id <> c.id
                  and exists (select 1 from public.copy_owners o where o.copy_id = x.id and app_private.can_manage_person(o.person_id))
                  and not exists (select 1 from public.copy_owners o where o.copy_id = x.id and o.person_id = them.id)
                order by x.created_at, x.id))
  on conflict (copy_id, owner) where kind = 'coown' do update set with_copies = excluded.with_copies;
  perform app_private.log_request(format('%s asked %s to confirm they co-own %s', (select name from public.people where id = me), them.name,
                                         app_private.copy_name(c.game_id, c.box)), c.game_id);
  return 'asked';
end $$;
revoke execute on function public.invite_coowner(text, text, text[]) from public, anon;
grant execute on function public.invite_coowner(text, text, text[]) to authenticated;

-- Suggesting a game to someone who only has an expansion for it: why not.
create or replace function public.suggest_game(game text, person text, note text default null) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  me   text := app_private.me();
  them public.people;
  g    public.games;
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  them := app_private.joined_other(suggest_game.person);
  select * into g from public.games where id = suggest_game.game;
  if g.id is null or g.kind <> 'board' then
    raise exception 'BBBGBB_DENIED' using detail = 'That game isn’t there any more.';
  end if;
  if exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = g.id and c.box is null and o.person_id = them.id) then
    raise exception 'BBBGBB_DENIED' using detail = format('%s has %s already.', them.name, g.name);
  end if;
  insert into public.requests (kind, game_id, requester, owner, note)
  values ('add', g.id, me, them.id, nullif(btrim(coalesce(suggest_game.note, '')), ''))
  on conflict (game_id, requester, owner) where kind = 'add' do update set note = excluded.note;
  perform app_private.log_request(format('%s suggested %s for %s’s library', (select name from public.people where id = me), g.name, them.name), g.id);
  return 'suggested';
end $$;

-- Answering one, as before (20261231000017_game_votes.sql), for an expansion, or a game and its expansions, as well.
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
  gname := app_private.request_about(r);
  if accept and r.kind = 'share' then
    select c.id into cid from public.copies c join public.copy_owners o on o.copy_id = c.id
    where c.game_id = r.game_id and c.box is not distinct from r.box and o.person_id = me order by c.created_at, c.id limit 1;
    if cid is null then
      delete from public.requests where id = r.id;
      raise exception 'BBBGBB_DENIED' using detail = 'You don’t have that game any more.';
    end if;
    perform app_private.join_copy(c.id, r.requester) from public.copies c
    where c.id = cid or (c.id = any (r.with_copies) and exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id = me));
    perform app_private.log_request(format('%s and %s share %s', (select name from public.people where id = me),
                                           (select name from public.people where id = r.requester), gname), r.game_id);
    result := 'shared';
  elsif accept and r.kind = 'add' then
    if not exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = r.game_id and c.box is null and o.person_id = me) then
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
    perform app_private.join_copy(c.id, me) from public.copies c where c.id = r.copy_id or c.id = any (r.with_copies);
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

-- ============================================================================================
-- Into a library, and out of it
-- ============================================================================================

-- A copy of a game in your library (or that of a player you look after), or of one of its expansions (box). That one is for
-- whoever shares the copy of the game too, if they don't have it yet: the players you look after; who has joined is asked (asked).
drop function if exists public.own_game(text, text);
create or replace function public.own_game(game text, person text default null, box text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  who   text := coalesce(own_game.person, app_private.me());
  g     public.games;
  cid   text;
  what  text := app_private.copy_name(own_game.game, own_game.box);
  name  text;
  o     record;
  asked text[] := '{}';
begin
  if app_private.me() is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  select * into g from public.games x where x.id = own_game.game;
  if g.id is null then
    raise exception 'BBBGBB_DENIED' using detail = 'That game isn’t there any more.';
  end if;
  name := g.name;
  if own_game.box is not null then
    select b ->> 'name' into name from jsonb_array_elements(g.boxes) b where b ->> 'id' = own_game.box;
    if name is null then
      raise exception 'BBBGBB_DENIED' using detail = 'That expansion isn’t there any more.';
    end if;
  end if;
  if not app_private.can_manage_person(who) then
    raise exception 'BBBGBB_DENIED' using detail = 'Only they can add games to their library.';
  end if;
  if exists (select 1 from public.copies c join public.copy_owners x on x.copy_id = c.id
             where c.game_id = g.id and c.box is not distinct from own_game.box and x.person_id = who) then
    return jsonb_build_object('already', true, 'name', name);
  end if;
  cid := 'cp-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  insert into public.copies (id, game_id, box, created_by) values (cid, g.id, own_game.box, auth.uid());
  insert into public.copy_owners (copy_id, person_id) values (cid, who);
  if own_game.box is not null then
    for o in select p.id, p.name, p.account_id from public.copy_owners x join public.people p on p.id = x.person_id
             where x.copy_id = (select c.id from public.copies c join public.copy_owners y on y.copy_id = c.id
                                where c.game_id = g.id and c.box is null and y.person_id = who order by c.created_at, c.id limit 1)
               and p.id <> who
               and not exists (select 1 from public.copies c join public.copy_owners y on y.copy_id = c.id
                               where c.game_id = g.id and c.box = own_game.box and y.person_id = p.id)
             order by x.created_at, p.id loop
      if app_private.can_manage_person(o.id) then
        insert into public.copy_owners (copy_id, person_id) values (cid, o.id);
      elsif o.account_id is not null then
        insert into public.requests (kind, game_id, box, requester, owner, copy_id) values ('coown', g.id, own_game.box, app_private.me(), o.id, cid);
        asked := asked || o.name;
      end if;
    end loop;
  end if;
  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = app_private.me() order by m.created_at limit 1),
          format('Add %s to %s’s library', what, (select p.name from public.people p where p.id = who)),
          jsonb_build_array(jsonb_build_object('table', 'copies', 'op', 'insert', 'key', jsonb_build_object('id', cid),
                                               'after', jsonb_build_object('game_id', g.id, 'box', own_game.box, 'owner', who))));
  return jsonb_build_object('copy', cid, 'name', name, 'asked', asked);
end $$;
revoke execute on function public.own_game(text, text, text) from public, anon;
grant execute on function public.own_game(text, text, text) to authenticated;

-- Take yourself (or a player you look after) off their copy of a game and of the expansions they have for it; alone: only of the
-- game; box: only of that expansion. A copy goes when nobody's left on it; else the others on it who have joined get a note, when
-- it's your own library.
drop function if exists public.leave_copy(text, text);
create or replace function public.leave_copy(game text, person text default null, box text default null, alone boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare
  me     text := app_private.me();
  who    text := coalesce(leave_copy.person, app_private.me());
  c      public.copies;
  about  text := app_private.copy_name(leave_copy.game, leave_copy.box);
  told   text[] := '{}';
  logged jsonb := '[]'::jsonb;
  others integer := 0;
begin
  if me is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Start as a player first.';
  end if;
  if not app_private.can_manage_person(who) then
    raise exception 'BBBGBB_DENIED' using detail = 'Only they can change their library.';
  end if;
  for c in select x.* from public.copies x join public.copy_owners o on o.copy_id = x.id
           where x.game_id = leave_copy.game and o.person_id = who
             and case when leave_copy.box is not null then x.box = leave_copy.box else x.box is null or not coalesce(leave_copy.alone, false) end
           order by x.box nulls first, x.created_at, x.id loop
    delete from public.copy_owners where copy_id = c.id and person_id = who;
    logged := logged || jsonb_build_object('table', 'copy_owners', 'op', 'delete', 'key', jsonb_build_object('copy_id', c.id, 'person_id', who));
    others := others + (c.box is distinct from leave_copy.box)::integer;
    if not exists (select 1 from public.copy_owners where copy_id = c.id) then
      delete from public.copies where id = c.id;
    elsif who = me then
      insert into public.requests (kind, game_id, box, requester, owner, copy_id)
      select 'left', c.game_id, c.box, me, o.person_id, c.id
      from public.copy_owners o join public.people p on p.id = o.person_id
      where o.copy_id = c.id and p.account_id is not null and o.person_id <> me
      on conflict (game_id, requester, owner, coalesce(box, '')) where kind = 'left' do nothing;
      told := told || array(select o.person_id from public.copy_owners o join public.people p on p.id = o.person_id
                            where o.copy_id = c.id and p.account_id is not null and o.person_id <> me);
    end if;
  end loop;
  if logged = '[]'::jsonb then
    return jsonb_build_object('left', false, 'told', 0);
  end if;
  delete from public.games g
  where g.id = leave_copy.game and g.kind = 'cards' and g.created_by = auth.uid()
    and not exists (select 1 from public.copies x where x.game_id = g.id)
    and not exists (select 1 from public.plays x where x.game_id = g.id);
  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = me order by m.created_at limit 1),
          format('Remove %s%s from %s’s library', about, case when others > 0 then ' and its expansions' else '' end,
                 (select name from public.people where id = who)),
          logged);
  return jsonb_build_object('left', true, 'told', (select count(distinct x) from unnest(told) x));
end $$;
revoke execute on function public.leave_copy(text, text, text, boolean) from public, anon;
grant execute on function public.leave_copy(text, text, text, boolean) to authenticated;

-- Finding a game as you type, as before (20261231000028_own_pictures.sql), or one by its expansions: boxes, those that match.
create or replace function public.search_games(q text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', g.id, 'name', g.name, 'family', g.family, 'min_players', g.min_players, 'max_players', g.max_players,
           'play_time', g.play_time, 'coop', g.coop, 'owners', g.owners, 'boxes', coalesce(g.found, '[]'::jsonb))
         order by g.named desc, lower(g.name), g.owners desc, g.id), '[]'::jsonb)
  from (select x.*, position(lower(btrim(q)) in lower(x.name)) > 0 as named, b.found,
               (select count(distinct o.person_id) from public.copies c join public.copy_owners o on o.copy_id = c.id
                where c.game_id = x.id and c.box is null) as owners
        from public.games x
        cross join lateral (select jsonb_agg(jsonb_build_object('id', y.v ->> 'id', 'name', y.v ->> 'name') order by y.i) as found
                            from jsonb_array_elements(x.boxes) with ordinality y(v, i)
                            where position(lower(btrim(q)) in lower(y.v ->> 'name')) > 0) b
        where x.kind = 'board'
          and app_private.me() is not null
          and length(btrim(coalesce(q, ''))) >= 2
          and (position(lower(btrim(q)) in lower(x.name)) > 0 or b.found is not null)
        order by position(lower(btrim(q)) in lower(x.name)) > 0 desc, lower(x.name), x.id
        limit 8) g
$$;

-- Merging two players, as before (20261231000017_game_votes.sql).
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
  -- The same game, or the same expansion, in both their libraries is one copy. The ones folded away are logged with their owners.
  select coalesce(array_agg(later.id), '{}') into folded
  from public.copies later
  where exists (select 1 from public.copy_owners o where o.copy_id = later.id and o.person_id = keep)
    and exists (
      select 1 from public.copies earlier
      where earlier.game_id = later.game_id and earlier.box is not distinct from later.box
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
    where earlier.game_id = later.game_id and earlier.box is not distinct from later.box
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

-- ============================================================================================
-- Loading
-- ============================================================================================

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
    'copies', (select coalesce(jsonb_agg(to_jsonb(x) - array['created_by', 'expansions']), '[]'::jsonb) from public.copies x where x.box is null),
    'copy_owners', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.copy_owners x
      where x.copy_id not in (select c.id from public.copies c where c.box is not null)),
    -- Of expansions, with their owners. (Apart, as a page from before this takes every copy for one of the game.)
    'box_copies', (select coalesce(jsonb_agg((to_jsonb(x) - array['created_by', 'expansions']) || jsonb_build_object(
        'owners', (select coalesce(jsonb_agg(to_jsonb(o)), '[]'::jsonb) from public.copy_owners o where o.copy_id = x.id))), '[]'::jsonb)
      from public.copies x join public.games g on g.id = x.game_id
      where x.box is not null and g.boxes @> jsonb_build_array(jsonb_build_object('id', x.box))),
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

commit;

-- How it went: how many games and expansions everyone has now.
select coalesce(p.name, '(all)') as whose, count(*) filter (where c.box is null) as games, count(*) filter (where c.box is not null) as expansions
from public.copies c join public.copy_owners o on o.copy_id = c.id join public.people p on p.id = o.person_id
group by grouping sets ((p.name), ())
order by p.name nulls last;
