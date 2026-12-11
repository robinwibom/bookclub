-- Six throwaway members so the board looks like a real club.
-- Every test row uses a fixed ID starting with 7e57da7a and every name ends in
-- "(test)". cleanup.sql removes it all. Re-running this file starts over.
-- Each test member's PIN is 1234, so you can sign in as one on a phone to see
-- the app as them (that phone stays linked until cleanup or "forget device").
-- Run as the service role (SQL editor or the Supabase connector).
-- Books are found by title, so the titles below must exist as live books.
begin;

-- Start from nothing (same steps as cleanup.sql).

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


-- The members: m = member id, d = their fake device id.
insert into public.members (id, name, pin_hash, created_at) values
  ('7e57da7a-0000-4000-8000-000000000001', 'Maja (test)',  extensions.crypt('1234', extensions.gen_salt('bf')), now() - interval '60 days'),
  ('7e57da7a-0000-4000-8000-000000000002', 'Jonas (test)', extensions.crypt('1234', extensions.gen_salt('bf')), now() - interval '58 days'),
  ('7e57da7a-0000-4000-8000-000000000003', 'Elin (test)',  extensions.crypt('1234', extensions.gen_salt('bf')), now() - interval '55 days'),
  ('7e57da7a-0000-4000-8000-000000000004', 'Oskar (test)', extensions.crypt('1234', extensions.gen_salt('bf')), now() - interval '41 days'),
  ('7e57da7a-0000-4000-8000-000000000005', 'Sara (test)',  extensions.crypt('1234', extensions.gen_salt('bf')), now() - interval '30 days'),
  ('7e57da7a-0000-4000-8000-000000000006', 'Karim (test)', extensions.crypt('1234', extensions.gen_salt('bf')), now() - interval '9 days');

insert into public.member_devices (user_id, member_id)
select ('7e57da7a-0000-4000-9000-00000000000' || n)::uuid, ('7e57da7a-0000-4000-8000-00000000000' || n)::uuid
from generate_series(1, 6) n;

-- Two suggestions of their own, with page counts.
insert into public.books (id, title, author, description, added_by, created_at, status, pages) values
  ('7e57da7a-0000-4000-a000-000000000001', 'Babel', 'R. F. Kuang',
   'Oxford, 1836. Robin Swift is trained in the magic of translation at the Royal Institute, the heart of an empire built on silver and words.',
   '7e57da7a-0000-4000-9000-000000000003', now() - interval '12 days', 'suggested', 545),
  ('7e57da7a-0000-4000-a000-000000000002', 'The Remains of the Day', 'Kazuo Ishiguro',
   'An English butler takes a motoring trip across the West Country in 1956 and looks back on decades of service at Darlington Hall.',
   '7e57da7a-0000-4000-9000-000000000004', now() - interval '6 days', 'suggested', 258);

-- Top-3 rankings (5 complete, Karim has picked only two so far).
insert into public.ranks (member_id, position, book_id, updated_at)
select ('7e57da7a-0000-4000-8000-00000000000' || r.n)::uuid, r.pos, b.id, now() - (r.n || ' days')::interval
from (values
  (1, 1, 'Piranesi'), (1, 2, 'Circe'), (1, 3, 'Station Eleven'),
  (2, 1, 'Project Hail Mary'), (2, 2, 'The Overstory'), (2, 3, 'Piranesi'),
  (3, 1, 'Babel'), (3, 2, 'Piranesi'), (3, 3, 'Tomorrow, and Tomorrow, and Tomorrow'),
  (4, 1, 'The Remains of the Day'), (4, 2, 'A Gentleman in Moscow'), (4, 3, 'Project Hail Mary'),
  (5, 1, 'Tomorrow, and Tomorrow, and Tomorrow'), (5, 2, 'Circe'), (5, 3, 'Klara and the Sun'),
  (6, 1, 'Piranesi'), (6, 2, 'Project Hail Mary')
) r(n, pos, title)
join public.books b on b.title = r.title and b.status = 'suggested' and b.deleted_at is null;

-- Ratings on the Read shelf (null score = "I didn't read it").
insert into public.ratings (member_id, book_id, score, skipped, updated_at)
select ('7e57da7a-0000-4000-8000-00000000000' || r.n)::uuid, b.id, r.score, r.score is null, now() - (r.n || ' days')::interval
from (values
  (1, 'Never Let Me Go', 4.5), (2, 'Never Let Me Go', 3.5), (3, 'Never Let Me Go', 5.0), (4, 'Never Let Me Go', 4.0), (5, 'Never Let Me Go', null),
  (1, 'The Midnight Library', 3.0), (2, 'The Midnight Library', 2.5), (3, 'The Midnight Library', 3.5), (5, 'The Midnight Library', 4.0), (6, 'The Midnight Library', 2.0),
  (1, 'Educated', 4.0), (2, 'Educated', 4.5), (4, 'Educated', 5.0), (5, 'Educated', 4.5), (6, 'Educated', null)
) r(n, title, score)
join public.books b on b.title = r.title and b.status = 'read' and b.deleted_at is null;

-- "I've read it" marks: the Read shelf plus a few suggestions people already know.
insert into public.read_marks (device_id, book_id, created_at)
select ('7e57da7a-0000-4000-9000-00000000000' || r.n)::uuid, b.id, now() - (r.n || ' days')::interval
from (values
  (1, 'Never Let Me Go'), (2, 'Never Let Me Go'), (3, 'Never Let Me Go'), (4, 'Never Let Me Go'),
  (1, 'The Midnight Library'), (2, 'The Midnight Library'), (3, 'The Midnight Library'), (5, 'The Midnight Library'), (6, 'The Midnight Library'),
  (1, 'Educated'), (2, 'Educated'), (4, 'Educated'), (5, 'Educated'),
  (2, 'Circe'), (5, 'Circe'), (6, 'Circe'),
  (3, 'Station Eleven'), (4, 'Station Eleven'),
  (1, 'Klara and the Sun'),
  (4, 'Project Hail Mary'), (6, 'Project Hail Mary'),
  (5, 'The Remains of the Day')
) r(n, title)
join public.books b on b.title = r.title and b.deleted_at is null;

commit;
