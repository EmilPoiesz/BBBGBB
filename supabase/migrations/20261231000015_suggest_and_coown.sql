-- Someone else's library is theirs: you suggest a game for it, or ask them to confirm they co-own your copy.
--
--   suggest_game    a game for the library of someone who has joined: they add it (or change it first), or say no.
--   invite_coowner  "we co-own this copy": someone who has joined confirms before it's in their library.
--
-- The players you look after (who haven't joined) are still yours to change straight away: their games, and your
-- copies they share. Someone who has joined is only added to a copy by saying yes to a request.
-- See docs/ARCHITECTURE.md ("Who may do what"). Run once per project, after the earlier migrations.

alter table public.requests drop constraint if exists requests_kind_check;
alter table public.requests add constraint requests_kind_check check (kind in ('share', 'change', 'add', 'coown'));
alter table public.requests add column if not exists copy_id text references public.copies (id) on delete cascade;
create unique index if not exists requests_one_add on public.requests (game_id, requester, owner) where kind = 'add';
create unique index if not exists requests_one_coown on public.requests (copy_id, owner) where kind = 'coown';

-- Adding someone to a copy: a copy of someone you look after, and only someone you look after (yourself, or a player
-- who hasn't joined). Someone who has joined comes in by saying yes to "we co-own this".
create or replace function app_private.can_add_owner(copy text, person text) returns boolean
language sql stable security definer set search_path = '' as $$
  select (exists (select 1 from public.copies c where c.id = copy and c.created_by = auth.uid())
          or exists (select 1 from public.copy_owners o where o.copy_id = copy and app_private.can_manage_person(o.person_id)))
     and app_private.can_manage_person(person)
$$;

-- Who someone who has joined is, for a request: one you see, not you, not one you look after.
create function app_private.joined_other(person text) returns public.people
language plpgsql stable security definer set search_path = '' as $$
declare
  them public.people;
begin
  select * into them from public.people where id = person;
  if them.id is null or them.account_id is null or them.id = app_private.me() or not (them.id in (select app_private.visible_people())) then
    raise exception 'BBBGBB_DENIED' using detail = 'You can only ask someone you play with who has joined.';
  end if;
  return them;
end $$;
revoke execute on function app_private.joined_other(text) from public, anon, authenticated;

-- Suggest a game for the library of someone who has joined (who doesn't have it yet).
create function public.suggest_game(game text, person text, note text default null) returns text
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
  if exists (select 1 from public.copies c join public.copy_owners o on o.copy_id = c.id where c.game_id = g.id and o.person_id = them.id) then
    raise exception 'BBBGBB_DENIED' using detail = format('%s has %s already.', them.name, g.name);
  end if;
  insert into public.requests (kind, game_id, requester, owner, note)
  values ('add', g.id, me, them.id, nullif(btrim(coalesce(suggest_game.note, '')), ''))
  on conflict (game_id, requester, owner) where kind = 'add' do update set note = excluded.note;
  perform app_private.log_request(format('%s suggested %s for %s’s library', (select name from public.people where id = me), g.name, them.name), g.id);
  return 'suggested';
end $$;

-- Ask someone who has joined to confirm they co-own a copy (yours, or of a player you look after).
create function public.invite_coowner(copy text, person text) returns text
language plpgsql volatile security definer set search_path = '' as $$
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
  insert into public.requests (kind, game_id, requester, owner, copy_id)
  values ('coown', c.game_id, me, them.id, c.id)
  on conflict (copy_id, owner) where kind = 'coown' do nothing;
  perform app_private.log_request(format('%s asked %s to confirm they co-own %s', (select name from public.people where id = me), them.name,
                                         (select name from public.games where id = c.game_id)), c.game_id);
  return 'asked';
end $$;

-- Answer a request to you. A share: yes joins them to your copy (their own copy of the same game goes: it's the same
-- box). A change: yes means done. A suggested game: yes puts it in your library. Co-owning: yes puts you on their copy
-- (your own copy of the same game goes). No: the request goes (and a game made only for a suggestion, that nobody owns
-- or played, goes with it).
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
    delete from public.copies c
    where c.game_id = r.game_id and c.id <> r.copy_id
      and exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id = me)
      and not exists (select 1 from public.copy_owners o where o.copy_id = c.id and o.person_id <> me);
    perform app_private.log_request(format('%s co-owns %s with %s', (select name from public.people where id = me), gname,
                                           (select name from public.people where id = r.requester)), r.game_id);
    result := 'coowned';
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

revoke execute on function public.suggest_game(text, text, text) from public, anon;
revoke execute on function public.invite_coowner(text, text) from public, anon;
grant execute on function public.suggest_game(text, text, text) to authenticated;
grant execute on function public.invite_coowner(text, text) to authenticated;
