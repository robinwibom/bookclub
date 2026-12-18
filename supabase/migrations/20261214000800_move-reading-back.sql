-- A moderator can move the book being read back to the suggestions (picked by mistake, or the
-- club changed its mind). move_back used to take read books only.
--
-- The book's meetings (sessions, with their quotes and answers) stay where they are, so starting
-- the book again finds them. The top 3 lists cleared when it started are not restored; they are
-- kept in cleared_ranks. The history logs it as "moved back to the suggestions" (log_book_change).

create or replace function public.move_back(p_book uuid, p_to text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  club uuid := public.book_club(p_book);
  was text;
begin
  if not public.is_moderator(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  select status into was from public.books where id = p_book and deleted_at is null;
  -- A read book can go back to Reading now or to the suggestions; the book being read only to the suggestions.
  if was is null or was not in ('read', 'reading') then
    raise exception 'NOT_READ' using errcode = 'P0001';
  end if;
  if p_to = 'reading' and was = 'read' then
    if exists (select 1 from public.books where club_id = club and status = 'reading' and deleted_at is null) then
      raise exception 'ALREADY_READING' using errcode = 'P0001';
    end if;
    update public.books
       set status = 'reading', started_at = coalesce(started_at, now()), finished_at = null
     where id = p_book;
  elsif p_to = 'suggested' then
    update public.books set status = 'suggested', started_at = null, finished_at = null where id = p_book;
  else
    raise exception 'BAD_TARGET' using errcode = 'P0001';
  end if;
end;
$$;
