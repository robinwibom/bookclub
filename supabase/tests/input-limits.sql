-- Run on the local database from docs/screenshots. Every statement below must fail with a check violation.
\set ON_ERROR_STOP off
begin; update public.sessions set to_n = 999999999999999 where id = (select id from public.sessions limit 1); rollback;
begin; update public.sessions set unit = 'chapters', to_n = 1000 where id = (select id from public.sessions limit 1); rollback;
begin; update public.sessions set meets_at = '2300-01-01' where id = (select id from public.sessions limit 1); rollback;
begin; update public.books set pages = 999999999999999 where id = (select id from public.books limit 1); rollback;
