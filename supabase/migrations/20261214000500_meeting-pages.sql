-- The pages a "chapters" meeting reads, typed in by the moderator when planning the meeting.
--
-- Hardcover has no chapter data, so a meeting that reads "chapters 7–8" can't know how far into the book
-- that is. The moderator can say "pages 173 to 229" when planning it; the meeting then shows those pages and
-- the share of the book it reaches. They belong to the meeting, not to the book.
--
-- save_session and book_sessions are left as they are: the pages are written by set_session_pages and read
-- straight from the table (members can already read their club's meetings). Safe to run before or after the
-- app update: without the columns the page just doesn't show or ask for pages.
--
-- Also takes out book-level chapters from supabase/migrations/20261214000200_book-facts.sql, which was dropped in favour
-- of this before it was ever used.

alter table public.books drop constraint if exists books_chapters_shape;
alter table public.books drop column if exists chapters;
drop function if exists public.valid_chapters(jsonb);

alter table public.sessions
  add column if not exists from_page integer,
  add column if not exists to_page integer;
alter table public.sessions drop constraint if exists sessions_pages_range;
alter table public.sessions add constraint sessions_pages_range check (
  (from_page is null and to_page is null)
  or (from_page between 1 and 20000 and to_page between from_page and 20000));

-- A moderator of the club sets, or with nulls clears, the pages of one meeting.
create or replace function public.set_session_pages(p_session uuid, p_from integer, p_to integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.sessions;
begin
  select * into s from public.sessions where id = p_session;
  if s.id is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if not public.is_moderator(public.book_club(s.book_id)) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if (p_from is null) <> (p_to is null) then raise exception 'BOTH_PAGES' using errcode = 'P0001'; end if;
  update public.sessions set from_page = p_from, to_page = p_to where id = p_session;
end;
$$;

revoke all on function public.set_session_pages(uuid, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.set_session_pages(uuid, integer, integer) to authenticated;
grant select (from_page, to_page) on table public.sessions to authenticated;
