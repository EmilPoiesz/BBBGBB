-- Sharing a copy with someone who has joined: you may add a joined player you play with as a co-owner of a copy that's
-- yours (one you made, or that someone you look after owns), as a couple sharing one box does. Until now only they
-- could put a game in their library. They still look after it: only they take themselves off it. And nobody adds
-- anyone (themselves included) to a copy that isn't theirs.
-- See docs/ARCHITECTURE.md ("Who may do what"). Run once per project, after the earlier migrations.

-- May the signed-in person add this person as an owner of this copy? The copy has to be yours (you made it, or
-- someone you look after owns it), so nobody puts themselves on someone else's box. Then: someone you look after
-- (yourself, a player without a login), or a joined player you play with.
create function app_private.can_add_owner(copy text, person text) returns boolean
language sql stable security definer set search_path = '' as $$
  select (exists (select 1 from public.copies c where c.id = copy and c.created_by = auth.uid())
          or exists (select 1 from public.copy_owners o where o.copy_id = copy and app_private.can_manage_person(o.person_id)))
     and (app_private.can_manage_person(person)
          or (exists (select 1 from public.people p where p.id = person and p.account_id is not null)
              and person in (select app_private.visible_people())))
$$;
grant execute on function app_private.can_add_owner(text, text) to authenticated;

drop policy "copy owners: add" on public.copy_owners;
create policy "copy owners: add" on public.copy_owners for insert to authenticated
  with check (app_private.can_add_owner(copy_id, person_id));
