-- Checks the feedback functions and the screenshots bucket's rules (supabase/migrations/20261215000300_feedback.sql).
-- Run against the throwaway database from docs/screenshots (setup-db.sh, then seed.js), never the live project:
--   psql -h /tmp/nr-demo -p 5544 -U postgres -d nr -v ON_ERROR_STOP=1 -f supabase/tests/feedback.sql
-- Everything runs in one transaction that is rolled back at the end. Stops at the first failure.

begin;

create function pg_temp.act_as(p_username text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub',
    (select d.user_id from public.member_devices d join public.members m on m.id = d.member_id where m.username = p_username limit 1),
    'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;
grant execute on function pg_temp.act_as(text) to public;

create function pg_temp.check(p_name text, p_ok boolean) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL %', p_name; end if;
  raise notice 'ok  %', p_name;
end $$;
grant execute on function pg_temp.check(text, boolean) to public;

create temp table t as select m.id maya, p.id priya from public.members m, public.members p where m.username = 'maya' and p.username = 'priya';
grant select on t to public;
create temp table res (k text, v json);
grant all on res to public;

-- A reader sends feedback with one screenshot of their own.
select pg_temp.act_as('priya');
insert into res select 'good', public.send_feedback('bug', '  The button does nothing  ',
  array[(select priya from t)::text || '/' || gen_random_uuid()::text || '.jpg'], '{"screen":"club"}');
insert into res select 'noscreens', public.send_feedback('idea', 'Dark mode please');
insert into res select 'badkind', public.send_feedback('praise', 'Lovely');
insert into res select 'empty', public.send_feedback('bug', '   ');
insert into res select 'long', public.send_feedback('bug', repeat('x', 2001));
insert into res select 'other_folder', public.send_feedback('bug', 'hi', array[(select maya from t)::text || '/' || gen_random_uuid()::text || '.jpg']);
insert into res select 'four', public.send_feedback('bug', 'hi', array(select (select priya from t)::text || '/' || gen_random_uuid()::text || '.jpg' from generate_series(1, 4)));
insert into res select 'not_jpg', public.send_feedback('bug', 'hi', array[(select priya from t)::text || '/' || gen_random_uuid()::text || '.png']);
reset role;

select pg_temp.check('a good note is saved', (select v->>'ok' from res where k = 'good') = 'true');
select pg_temp.check('the note is trimmed', exists (select 1 from public.feedback where note = 'The button does nothing'));
select pg_temp.check('a note without screenshots is saved', (select v->>'ok' from res where k = 'noscreens') = 'true');
select pg_temp.check('an unknown kind is refused', (select v->>'error' from res where k = 'badkind') = 'BAD_KIND');
select pg_temp.check('an empty note is refused', (select v->>'error' from res where k = 'empty') = 'BAD_NOTE');
select pg_temp.check('a long note is refused', (select v->>'error' from res where k = 'long') = 'BAD_NOTE');
select pg_temp.check('a screenshot in someone else''s folder is refused', (select v->>'error' from res where k = 'other_folder') = 'BAD_SCREENSHOT');
select pg_temp.check('four screenshots are refused', (select v->>'error' from res where k = 'four') = 'TOO_MANY');
select pg_temp.check('only jpg files are accepted', (select v->>'error' from res where k = 'not_jpg') = 'BAD_SCREENSHOT');

-- The table can't be read or written directly.
select pg_temp.act_as('priya');
do $$ begin
  begin perform count(*) from public.feedback; raise exception 'FAIL a reader read the table'; exception when insufficient_privilege then null; end;
  begin insert into public.feedback (member_id, kind, note) values (gen_random_uuid(), 'bug', 'x'); raise exception 'FAIL a reader wrote the table'; exception when insufficient_privilege then null; end;
  raise notice 'ok  the table is closed to readers';
end $$;
-- ...and only the admin, with the Admin screen open, can list it.
do $$ begin
  begin perform public.admin_feedback(); raise exception 'FAIL a reader listed feedback'; exception when others then if sqlerrm <> 'NOT_UNLOCKED' then raise; end if; end;
  raise notice 'ok  a reader cannot list feedback';
end $$;
reset role;

-- The admin, once unlocked, sees both notes with the sender's username, then marks one done.
insert into public.service_admins (member_id, unlocked_until) values ((select maya from t), now() + interval '5 minutes')
  on conflict (member_id) do update set unlocked_until = excluded.unlocked_until;
create temp table fid as select id from public.feedback where note = 'The button does nothing';
grant select on fid to public;
select pg_temp.act_as('maya');
select pg_temp.check('the admin sees the open notes', json_array_length((public.admin_feedback())->'open') = 2);
select pg_temp.check('the admin sees who sent it', (public.admin_feedback())->'open'->0->>'username' = 'priya');
select public.admin_resolve_feedback((select id from fid));
select pg_temp.check('a done note leaves the list', json_array_length((public.admin_feedback())->'open') = 1 and ((public.admin_feedback())->>'done')::int = 1);
reset role;
select pg_temp.check('a done note loses its screenshots', (select cardinality(screenshots) from public.feedback where note = 'The button does nothing') = 0);

-- The bucket's rules, with row security switched on for the local stand-in table (Supabase has it on already):
-- the admin, with Admin open, can read a screenshot; a reader can read only their own folder's.
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated;
grant select on storage.objects to authenticated;
insert into storage.objects (bucket_id, name) values
  ('feedback-screenshots', (select priya from t)::text || '/11111111-1111-1111-1111-111111111111.jpg'),
  ('feedback-screenshots', (select maya from t)::text || '/22222222-2222-2222-2222-222222222222.jpg');
select pg_temp.act_as('maya');
select pg_temp.check('the admin can read any screenshot', (select count(*) from storage.objects where bucket_id = 'feedback-screenshots') = 2);
reset role;
update public.service_admins set unlocked_until = now() - interval '1 minute' where member_id = (select maya from t);
select pg_temp.act_as('maya');
select pg_temp.check('a locked admin reads only their own folder', (select count(*) from storage.objects where bucket_id = 'feedback-screenshots') = 1);
reset role;
select pg_temp.act_as('priya');
select pg_temp.check('a reader reads only their own folder', (select count(*) from storage.objects where bucket_id = 'feedback-screenshots') = 1);
reset role;

-- Ten notes an hour, then it asks to wait.
select pg_temp.act_as('priya');
do $$ declare i int; r json; begin
  for i in 1..12 loop r := public.send_feedback('idea', 'note ' || i); end loop;
  if r->>'error' is distinct from 'RATE_LIMITED' then raise exception 'FAIL no rate limit (%)', r; end if;
  raise notice 'ok  too many notes in an hour are refused';
end $$;
reset role;

-- Deleting the account takes its notes with it.
select pg_temp.check('notes belong to an account with a cascade', exists (
  select 1 from pg_constraint where conname = 'feedback_member_id_fkey' and confdeltype = 'c'));

rollback;
