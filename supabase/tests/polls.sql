-- Checks the poll functions (supabase/migrations/20261217000300_polls.sql).
-- Run against the throwaway database from docs/screenshots (setup-db.sh, then seed.js), never the live project:
--   psql -h /tmp/nr-demo -p 5544 -U postgres -d nr -v ON_ERROR_STOP=1 -f supabase/tests/polls.sql
-- Everything runs in one transaction that is rolled back at the end. Stops at the first failure.

begin;

create function pg_temp.act_as(p_username text) returns void language plpgsql as $$
begin
  reset role;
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

create temp table t as select id club from public.clubs where slug = 'tuesday-night-readers';
grant select on t to public;
create temp table res (k text, v json);
grant all on res to public;

-- A reader can't make a poll; the organiser can.
select pg_temp.act_as('priya');
select pg_temp.check('reader cannot create',
  (public.create_poll((select club from t), 'Tea or coffee?', array['Tea','Coffee'], false, false, null)::jsonb ->> 'error') = 'NOT_ALLOWED');
select pg_temp.act_as('maya');
select pg_temp.check('bad answers refused (one answer)',
  (public.create_poll((select club from t), 'Tea?', array['Tea',' '], false, false, null)::jsonb ->> 'error') = 'BAD_OPTIONS');
select pg_temp.check('duplicate answers refused',
  (public.create_poll((select club from t), 'Tea?', array['Tea','tea'], false, false, null)::jsonb ->> 'error') = 'DUPLICATE_OPTIONS');
select pg_temp.check('question too long refused',
  (public.create_poll((select club from t), repeat('x', 121), array['a','b'], false, false, null)::jsonb ->> 'error') = 'BAD_QUESTION');
select pg_temp.check('a date in the past refused',
  (public.create_poll((select club from t), 'When?', array['a','b'], false, false, current_date - 3)::jsonb ->> 'error') = 'BAD_DATE');
insert into res select 'single', public.create_poll((select club from t), 'How often should we meet?', array['Every week','Every two weeks','Once a month'], false, false, null);
insert into res select 'multi', public.create_poll((select club from t), 'Which days work?', array['Tue','Thu','Sun'], true, true, current_date + 5);
select pg_temp.check('polls made', (select count(*) from res where (v::jsonb ->> 'ok')::boolean) = 2);

-- A reader sees both polls open, with no counts before voting.
select pg_temp.act_as('priya');
select pg_temp.check('reader sees two open polls', json_array_length(public.club_polls((select club from t))) = 2);
select pg_temp.check('counts hidden before voting',
  (select bool_and(o->'count' = 'null'::jsonb) from json_array_elements(public.club_polls((select club from t))) p,
        jsonb_array_elements(p::jsonb->'options') o));

-- Voting: one answer in a single poll, several in a multiple one.
create temp table ids as
  select (p->>'id')::uuid poll, (p->>'multi')::boolean multi,
         (select array_agg((o->>'id')::uuid order by ord) from jsonb_array_elements(p::jsonb->'options') with ordinality x(o, ord)) opts
    from json_array_elements(public.club_polls((select club from t))) p;
grant select on ids to public;
select pg_temp.check('two answers in a single poll refused',
  (public.vote_poll((select poll from ids where not multi), (select opts[1:2] from ids where not multi))::jsonb ->> 'error') = 'BAD_VOTE');
select pg_temp.check('an answer from another poll refused',
  (public.vote_poll((select poll from ids where not multi), (select opts[1:1] from ids where multi))::jsonb ->> 'error') = 'BAD_VOTE');
select pg_temp.check('no answer refused',
  (public.vote_poll((select poll from ids where not multi), '{}')::jsonb ->> 'error') = 'BAD_VOTE');
select pg_temp.check('vote single', (public.vote_poll((select poll from ids where not multi), (select opts[2:2] from ids where not multi))::jsonb ->> 'ok') = 'true');
select pg_temp.check('vote multi', (public.vote_poll((select poll from ids where multi), (select opts[1:2] from ids where multi))::jsonb ->> 'ok') = 'true');
select pg_temp.check('vote again replaces the old vote',
  (public.vote_poll((select poll from ids where not multi), (select opts[3:3] from ids where not multi))::jsonb ->> 'ok') = 'true');
select pg_temp.check('counts show after voting, one vote counted once',
  (select sum((o->>'count')::int) from json_array_elements(public.club_polls((select club from t))) p, jsonb_array_elements(p::jsonb->'options') o
    where not (p->>'multi')::boolean) = 1);
select pg_temp.check('a single poll hides names', (select bool_and(o->'names' = 'null'::jsonb)
  from json_array_elements(public.club_polls((select club from t))) p, jsonb_array_elements(p::jsonb->'options') o where not (p->>'show_voters')::boolean));
select pg_temp.check('a poll that shows names lists them after voting', (select count(*) from
  json_array_elements(public.club_polls((select club from t))) p, jsonb_array_elements(p::jsonb->'options') o,
  jsonb_array_elements_text(o->'names') n where (p->>'show_voters')::boolean) = 2);

-- Another reader hasn't voted: still no counts, and the voters count is public.
select pg_temp.act_as('elin');
select pg_temp.check('counts still hidden for someone who has not voted',
  (select bool_and(o->'count' = 'null'::jsonb) from json_array_elements(public.club_polls((select club from t))) p, jsonb_array_elements(p::jsonb->'options') o));
select pg_temp.check('names hidden too',
  (select bool_and(o->'names' = 'null'::jsonb) from json_array_elements(public.club_polls((select club from t))) p, jsonb_array_elements(p::jsonb->'options') o));
select pg_temp.check('voters count is public', (select bool_and((p->>'voters')::int = 1) from json_array_elements(public.club_polls((select club from t))) p));

-- Someone outside the club sees nothing and can't vote.
select pg_temp.act_as('chidi');
select pg_temp.check('outsider sees nothing', public.club_polls((select club from t))::text = 'null' or public.club_polls((select club from t)) is null);
select pg_temp.check('outsider cannot vote',
  (public.vote_poll((select poll from ids where not multi), (select opts[1:1] from ids where not multi))::jsonb ->> 'error') = 'NOT_ALLOWED');

-- A reader can't close or delete; the organiser can close, and then votes stop and everyone sees counts.
select pg_temp.act_as('priya');
select pg_temp.check('reader cannot close', (public.close_poll((select poll from ids where not multi))::jsonb ->> 'error') = 'NOT_ALLOWED');
select pg_temp.check('reader cannot delete', (public.remove_poll((select poll from ids where not multi))::jsonb ->> 'error') = 'NOT_ALLOWED');
select pg_temp.act_as('maya');
select pg_temp.check('organiser closes', (public.close_poll((select poll from ids where not multi))::jsonb ->> 'ok') = 'true');
select pg_temp.act_as('elin');
select pg_temp.check('a closed poll shows its counts to someone who did not vote',
  (select sum((o->>'count')::int) from json_array_elements(public.club_polls((select club from t))) p, jsonb_array_elements(p::jsonb->'options') o
    where not (p->>'multi')::boolean) = 1);
select pg_temp.check('voting on a closed poll refused',
  (public.vote_poll((select poll from ids where not multi), (select opts[1:1] from ids where not multi))::jsonb ->> 'error') = 'CLOSED');
select pg_temp.check('open polls sort first', (public.club_polls((select club from t))->0->>'open') = 'true');

-- A poll that reaches its closing day's end stops taking votes.
select pg_temp.act_as('maya');
reset role;
update public.polls set closes_at = now() - interval '1 minute' where question = 'Which days work?';
select pg_temp.act_as('elin');
select pg_temp.check('past its closing day refused',
  (public.vote_poll((select poll from ids where multi), (select opts[1:1] from ids where multi))::jsonb ->> 'error') = 'CLOSED');

-- Leaving the club takes your votes; deleting a poll takes everything.
reset role;
select pg_temp.check('priya has votes', (select count(*) from public.poll_votes v join public.members m on m.id = v.member_id where m.username = 'priya') = 3);
delete from public.club_members where club_id = (select club from t) and member_id = (select id from public.members where username = 'priya');
select pg_temp.check('her votes went with her membership', (select count(*) from public.poll_votes v join public.members m on m.id = v.member_id where m.username = 'priya') = 0);
select pg_temp.act_as('maya');
select pg_temp.check('organiser deletes', (public.remove_poll((select poll from ids where not multi))::jsonb ->> 'ok') = 'true');
select pg_temp.check('one poll left', json_array_length(public.club_polls((select club from t))) = 1);

-- Five open polls at most.
do $$ begin
  for i in 1..5 loop perform public.create_poll((select club from t), 'Q' || i, array['a','b'], false, false, null); end loop;
end $$;
select pg_temp.check('the sixth open poll is refused',
  (public.create_poll((select club from t), 'Q6', array['a','b'], false, false, null)::jsonb ->> 'error') = 'TOO_MANY');

rollback;
