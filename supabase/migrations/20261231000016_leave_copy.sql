-- Removing a game you share from your library: the others who share the box and have joined get a note ("Emil removed
-- Azul from their games library") and choose: keep it in theirs, or remove it too.
--
--   leave_copy       take yourself (or a player you look after) off your copy of a game; tell whoever shares it.
--   answer_request   for that note: yes takes you off the copy too; no keeps it.
-- See docs/ARCHITECTURE.md. Run once per project, after the earlier migrations.

alter table public.requests drop constraint if exists requests_kind_check;
alter table public.requests add constraint requests_kind_check check (kind in ('share', 'change', 'add', 'coown', 'left'));
create unique index if not exists requests_one_left on public.requests (game_id, requester, owner) where kind = 'left';

-- Take yourself (or a player you look after) off their copy of a game. The copy goes when nobody's left on it; else the
-- others on it who have joined get a note, when it's your own copy you're leaving.
create function public.leave_copy(game text, person text default null) returns jsonb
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
revoke execute on function public.leave_copy(text, text) from public, anon;
grant execute on function public.leave_copy(text, text) to authenticated;

-- Answer a request to you. A share: yes joins them to your copy (their own copy of the same game goes: it's the same
-- box). A change: yes means done. A suggested game: yes puts it in your library. Co-owning: yes puts you on their copy
-- (your own copy of the same game goes). Someone left a box you share: yes takes you off it too; no keeps it. No: the
-- request goes (and a game made only for a suggestion, that nobody owns or played, goes with it).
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
