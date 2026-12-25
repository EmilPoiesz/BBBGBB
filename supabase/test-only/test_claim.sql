-- TEST PROJECT ONLY (bbbgbb-test). Never run this on the real project.
--
-- Lets automated tests sign in (anonymously) and act as any player, without email. It refuses to install,
-- and refuses to run, anywhere that doesn't hold the test data (the "BBBGBB test" group) or that holds
-- the real data (the "BBBGBB" group).

do $$
begin
  if exists (select 1 from public.groups where id = 'grp-bbbgbb')
     or not exists (select 1 from public.groups where id = 'grp-bbbgbb-test') then
    raise exception 'This is not the test project (bbbgbb-test). Nothing was installed.';
  end if;
end $$;

create or replace function public.test_claim(person text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.groups where id = 'grp-bbbgbb')
     or not exists (select 1 from public.groups where id = 'grp-bbbgbb-test') then
    raise exception 'test_claim only works on the test project';
  end if;
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;
  update public.people set account_id = null where account_id = auth.uid();
  update public.people set account_id = null where id = person;
  update public.people set account_id = auth.uid() where id = person;
end $$;

revoke execute on function public.test_claim(text) from public, anon;
grant execute on function public.test_claim(text) to authenticated;
