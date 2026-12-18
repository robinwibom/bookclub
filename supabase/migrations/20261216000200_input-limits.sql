-- Sensible limits on the numbers and dates a person can type (feedback: a 999999999999999 page book).
-- Books, TBR, Read list and club page targets were already 1 to 20,000. This closes the meeting side:
-- how far a meeting reads, a quote's page, and the day it meets. Safe to run again.

alter table public.sessions drop constraint if exists sessions_to_n_check;
alter table public.sessions add constraint sessions_to_n_check
  check (to_n >= 1 and to_n <= case when unit = 'chapters' then 999 else 20000 end);

alter table public.sessions drop constraint if exists sessions_from_n_check;
alter table public.sessions add constraint sessions_from_n_check
  check (from_n is null or (from_n >= 1 and from_n <= case when unit = 'chapters' then 999 else 20000 end));

alter table public.session_quotes drop constraint if exists session_quotes_page_check;
alter table public.session_quotes add constraint session_quotes_page_check
  check (page is null or (page >= 1 and page <= 20000));

alter table public.sessions drop constraint if exists sessions_meets_at_range;
alter table public.sessions add constraint sessions_meets_at_range
  check (meets_at >= '2020-01-01' and meets_at < '2100-01-01');
