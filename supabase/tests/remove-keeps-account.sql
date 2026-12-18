-- Checks that removing someone from a club keeps their account (supabase/migrations/20261217000400_remove-keeps-account.sql).
-- Run against the throwaway database from docs/screenshots (setup-db.sh, then seed.js), never the live project:
--   psql -h /tmp/nr-demo -p 5544 -U postgres -d nr -v ON_ERROR_STOP=1 -f supabase/tests/remove-keeps-account.sql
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

create temp table t as select c.id club, m.id maya, p.id priya
  from public.clubs c, public.members m, public.members p
 where c.name = 'Tuesday Night Readers' and m.username = 'maya' and p.username = 'priya';
grant select on t to public;

-- Make priya's only club this one.
delete from public.club_members where member_id = (select priya from t) and club_id <> (select club from t);
do $$ begin
  if (select count(*) from public.club_members where member_id = (select priya from t)) <> 1 then raise exception 'FAIL setup: priya should be in exactly one club'; end if;
end $$;

select pg_temp.allowed('maya', 'select public.remove_member((select club from t), (select priya from t))', 'the organiser removes someone whose only club this is');

do $$ begin
  if exists (select 1 from public.club_members where member_id = (select priya from t)) then raise exception 'FAIL still in the club'; end if;
  if not exists (select 1 from public.members where id = (select priya from t)) then raise exception 'FAIL account was deleted'; end if;
  if not exists (select 1 from public.member_devices where member_id = (select priya from t)) then raise exception 'FAIL devices were deleted'; end if;
  raise notice 'ok  they are out of the club and the account (with its devices) survives';
end $$;

rollback;
