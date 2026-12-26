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

-- Who's who on the test project, for the tests to check before and after (visitors see nothing, so they can't
-- just load it): every player with whether they're claimed, and how many games are recorded.
create or replace function public.test_overview() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.groups where id = 'grp-bbbgbb')
     or not exists (select 1 from public.groups where id = 'grp-bbbgbb-test') then
    raise exception 'test_overview only works on the test project';
  end if;
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;
  return jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'claimed', account_id is not null) order by created_at), '[]'::jsonb)
               from public.people),
    'plays', (select count(*) from public.plays));
end $$;
revoke execute on function public.test_overview() from public, anon;
grant execute on function public.test_overview() to authenticated;
