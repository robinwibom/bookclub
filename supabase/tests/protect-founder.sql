-- Checks that the founder of a club is protected (supabase/migrations/20261214001400_protect-founder.sql).
-- Run against the throwaway database from docs/screenshots (setup-db.sh, then seed.js), never the live project:
--   psql -h /tmp/nr-demo -p 5544 -U postgres -d nr -v ON_ERROR_STOP=1 -f supabase/tests/protect-founder.sql
-- Everything runs in one transaction that is rolled back at the end. Prints "ok" lines, and stops at the first failure.

begin;

create function pg_temp.act_as(p_username text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub',
    (select d.user_id from public.member_devices d join public.members m on m.id = d.member_id where m.username = p_username limit 1),
    'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;
grant execute on function pg_temp.act_as(text) to public;

-- Runs a statement as someone and expects it to fail with the given message.
create function pg_temp.refused(p_user text, p_sql text, p_msg text, p_name text) returns void language plpgsql as $$
declare got text;
begin
  perform pg_temp.act_as(p_user);
  begin
    execute p_sql;
    got := null;
  exception when others then got := sqlerrm;
  end;
  reset role;
  if got is distinct from p_msg then raise exception 'FAIL % (wanted %, got %)', p_name, p_msg, coalesce(got, 'success'); end if;
  raise notice 'ok  %', p_name;
end $$;

create function pg_temp.allowed(p_user text, p_sql text, p_name text) returns void language plpgsql as $$
begin
  perform pg_temp.act_as(p_user);
  execute p_sql;
  reset role;
  raise notice 'ok  %', p_name;
end $$;

-- Tuesday Night Readers: maya started it and is its organiser; tomas is a moderator, priya a reader.
create temp table t as select c.id club, m.id maya, tm.id tomas, p.id priya
  from public.clubs c, public.members m, public.members tm, public.members p
 where c.name = 'Tuesday Night Readers' and m.username = 'maya' and tm.username = 'tomas' and p.username = 'priya';
grant select on t to public;

select pg_temp.refused('tomas', 'select public.set_member_role((select club from t), (select maya from t), ''reader'')', 'NOT_ALLOWED',
  'a moderator cannot change the organiser''s role');
select pg_temp.refused('tomas', 'select public.remove_member((select club from t), (select maya from t))', 'NOT_ALLOWED',
  'a moderator cannot remove the organiser');
select pg_temp.refused('tomas', 'select public.set_member_role((select club from t), (select priya from t), ''moderator'')', 'NOT_ALLOWED',
  'a moderator cannot change anyone''s role');

-- The founder makes tomas an organiser too.
select pg_temp.allowed('maya', 'select public.set_member_role((select club from t), (select tomas from t), ''organiser'')', 'the founder makes a second organiser');

select pg_temp.refused('tomas', 'select public.set_member_role((select club from t), (select maya from t), ''moderator'')', 'FOUNDER_PROTECTED',
  'another organiser cannot demote the founder');
select pg_temp.refused('tomas', 'select public.set_member_role((select club from t), (select maya from t), ''reader'')', 'FOUNDER_PROTECTED',
  'another organiser cannot make the founder a reader');
select pg_temp.refused('tomas', 'select public.remove_member((select club from t), (select maya from t))', 'FOUNDER_PROTECTED',
  'another organiser cannot remove the founder');
select pg_temp.refused('maya', 'select public.remove_member((select club from t), (select maya from t))', 'NOT_YOURSELF',
  'the founder still uses Leave club for themselves');

-- Everyone else is as before.
select pg_temp.allowed('tomas', 'select public.set_member_role((select club from t), (select priya from t), ''moderator'')', 'an organiser changes a reader to moderator');
select pg_temp.allowed('maya', 'select public.set_member_role((select club from t), (select tomas from t), ''reader'')', 'the founder demotes another organiser');
select pg_temp.allowed('maya', 'select public.remove_member((select club from t), (select priya from t))', 'the founder removes a member');

do $$
declare r json;
begin
  perform pg_temp.act_as('maya');
  select public.list_members((select club from t)) into r;
  reset role;
  if (select count(*) from json_array_elements(r) e where (e->>'founder')::boolean) <> 1
     or not (select (e->>'founder')::boolean from json_array_elements(r) e where e->>'name' = 'Maya Lindqvist') then
    raise exception 'FAIL list_members marks exactly the founder: %', r;
  end if;
  raise notice 'ok  list_members marks exactly the founder';
end $$;

-- The founder agrees by leaving, once someone else can take over; then nobody is protected any more.
do $$
begin
  perform pg_temp.act_as('maya');
  perform public.set_member_role((select club from t), (select tomas from t), 'organiser');
  perform public.leave_club((select club from t));
  reset role;
  if private.is_founder((select club from t), (select maya from t)) then raise exception 'FAIL founder still protected after leaving'; end if;
  raise notice 'ok  the founder can leave, and is no longer protected';
end $$;

rollback;
