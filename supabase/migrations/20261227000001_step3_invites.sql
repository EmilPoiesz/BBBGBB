-- BBBGBB database, step 3: invites. Someone in a player's group makes an invite link; the person opens it, signs in,
-- and their login is linked to the player, with every recorded game and their library. See docs/ARCHITECTURE.md.
-- Run once per project, after step 2.

-- An invite stores only a fingerprint (sha256) of the code in the link, so not even a copy of the database holds
-- a usable link. One open invite per player; it works once and expires after 14 days.
create table public.invites (
  token_hash  text primary key,
  person_id   text not null references public.people (id) on delete cascade,
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '14 days',
  used_at     timestamptz,
  used_by     uuid
);
create index on public.invites (person_id);
-- No rules on purpose: nobody reads or writes invites directly, only through the functions below.
alter table public.invites enable row level security;
revoke all on public.invites from anon, authenticated;

create function app_private.token_hash(token text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(coalesce(token, ''), 'UTF8')), 'hex')
$$;

-- Make an invite for a player nobody has claimed, if the signed-in person looks after them (plays in a group with
-- them). Replaces that player's earlier unused invite. Returns { token, expires_at }: the link is built from the token.
create function public.create_invite(person text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  p      public.people;
  token  text;
  expiry timestamptz;
begin
  if auth.uid() is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Sign in first.';
  end if;
  select * into p from public.people where id = person;
  if p.id is null then
    raise exception 'BBBGBB_INVITE' using detail = 'That player doesn’t exist any more.';
  end if;
  if p.account_id is not null then
    raise exception 'BBBGBB_INVITE' using detail = format('%s already has a login.', p.name);
  end if;
  if not app_private.can_manage_person(person) then
    raise exception 'BBBGBB_DENIED' using detail = format('Only people who play with %s can invite them.', p.name);
  end if;
  delete from public.invites where person_id = person and used_at is null;
  token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''); -- 244 random bits
  insert into public.invites (token_hash, person_id) values (app_private.token_hash(token), person)
  returning expires_at into expiry;
  return jsonb_build_object('token', token, 'expires_at', expiry);
end $$;

-- What an invite link is for, so its page can greet the person before they sign in. Anyone with the link may ask.
-- status: open, used (already claimed), expired, or unknown (not a valid link).
create function public.invite_info(token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case
    when i.token_hash is null then jsonb_build_object('status', 'unknown')
    else jsonb_build_object(
      'status', case when i.used_at is not null or p.account_id is not null then 'used'
                     when i.expires_at < now() then 'expired' else 'open' end,
      'person', p.id,
      'name', p.name,
      'invited_by', (select q.name from public.people q where q.account_id = i.created_by limit 1),
      'groups', (select coalesce(jsonb_agg(g.name order by g.name), '[]'::jsonb)
                 from public.memberships m join public.groups g on g.id = m.group_id where m.person_id = p.id),
      'plays', (select count(*) from public.results r where r.person_id = p.id),
      'owns', (select count(distinct c.game_id) from public.copy_owners o join public.copies c on c.id = o.copy_id
               where o.person_id = p.id),
      'expires_at', i.expires_at)
  end
  from (select 1) as one
  left join public.invites i on i.token_hash = app_private.token_hash(token)
  left join public.people p on p.id = i.person_id
$$;

-- Claim the player an invite is for: link the signed-in login to them. Works once. A login can be one player only.
create function public.claim_invite(token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  i    public.invites;
  p    public.people;
  mine public.people;
begin
  if auth.uid() is null then
    raise exception 'BBBGBB_DENIED' using detail = 'Sign in first.';
  end if;
  select * into i from public.invites where token_hash = app_private.token_hash(token) for update;
  if i.token_hash is null then
    raise exception 'BBBGBB_INVITE' using detail = 'This invite link isn’t valid. Check that the whole link was copied.';
  end if;
  select * into p from public.people where id = i.person_id for update;
  if i.used_at is not null or p.account_id is not null then
    raise exception 'BBBGBB_INVITE' using detail = format('This invite has already been used: %s has a login.', p.name);
  end if;
  if i.expires_at < now() then
    raise exception 'BBBGBB_INVITE' using detail = 'This invite has expired. Ask for a new one.';
  end if;
  select * into mine from public.people where account_id = auth.uid();
  if mine.id is not null then
    raise exception 'BBBGBB_INVITE' using detail = format('This login already plays as %s. Sign out, then open the invite again and sign in with the right email.', mine.name);
  end if;
  update public.people set account_id = auth.uid() where id = p.id;
  update public.invites set used_at = now(), used_by = auth.uid() where token_hash = i.token_hash;
  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = p.id order by m.created_at limit 1),
          format('%s claimed their player', p.name),
          jsonb_build_array(jsonb_build_object('table', 'people', 'op', 'claim', 'key', jsonb_build_object('id', p.id))));
  return jsonb_build_object('person', p.id, 'name', p.name);
end $$;

-- Undo a claim (the wrong person claimed, or someone changes email): the player goes back to having no login.
-- Allowed for the person themselves and for admins of a group they're in.
create function public.unlink_player(person text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  p public.people;
begin
  select * into p from public.people where id = person;
  if p.id is null or auth.uid() is null or not (
    p.account_id = auth.uid()
    or exists (select 1 from public.memberships m where m.person_id = person and app_private.is_admin(m.group_id))
  ) then
    raise exception 'BBBGBB_DENIED' using detail = 'Only the player themselves or a group admin can do that.';
  end if;
  update public.people set account_id = null where id = person;
  insert into public.changes (group_id, summary, ops)
  values ((select m.group_id from public.memberships m where m.person_id = person order by m.created_at limit 1),
          format('%s’s login was unlinked', p.name),
          jsonb_build_array(jsonb_build_object('table', 'people', 'op', 'unlink', 'key', jsonb_build_object('id', person))));
end $$;

revoke execute on function public.create_invite(text) from public, anon;
revoke execute on function public.claim_invite(text) from public, anon;
revoke execute on function public.unlink_player(text) from public, anon;
grant execute on function public.create_invite(text) to authenticated;
grant execute on function public.claim_invite(text) to authenticated;
grant execute on function public.unlink_player(text) to authenticated;
grant execute on function public.invite_info(text) to anon, authenticated;
grant execute on function app_private.token_hash(text) to anon, authenticated;
