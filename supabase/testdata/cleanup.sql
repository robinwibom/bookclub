-- Remove every trace of the six test members made by seed.sql.
-- Test rows use fixed IDs starting with 7e57da7a (members and their fake
-- devices), so this touches nothing else. Safe to run more than once.
begin;

-- Books the test members suggested (ranks, ratings and read marks on them go too).
delete from public.cleared_ranks
 where book_id in (select id from public.books where added_by::text like '7e57da7a-%')
    or chosen_book in (select id from public.books where added_by::text like '7e57da7a-%');
delete from public.cleared_stars
 where book_id in (select id from public.books where added_by::text like '7e57da7a-%')
    or chosen_book in (select id from public.books where added_by::text like '7e57da7a-%');
delete from public.books where added_by::text like '7e57da7a-%';

-- Their read marks and stars, keyed by fake device id.
delete from public.read_marks where device_id::text like '7e57da7a-%';
delete from public.stars where device_id::text like '7e57da7a-%';
delete from public.cleared_stars where device_id::text like '7e57da7a-%';

-- The members. Ranks, ratings and any phone linked to them go with the cascade.
delete from public.cleared_ranks where member_id::text like '7e57da7a-%';
delete from public.members where id::text like '7e57da7a-%';

commit;
