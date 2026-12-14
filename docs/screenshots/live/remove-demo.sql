-- Removes everything add-demo.sql made, and only that: accounts whose username starts with "demo." and clubs
-- whose slug starts with "demo-". Their memberships, books, picks, ratings, meetings, quotes, answers, TBR lists
-- and history go with them (the foreign keys cascade). Real accounts and clubs are not matched.
begin;
delete from public.clubs where slug like 'demo-%';
delete from public.members where username like 'demo.%';
commit;
