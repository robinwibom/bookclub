-- Retire what the app no longer uses. Run once in the Supabase SQL editor, after every other file here.
-- Applied to the live database on 2026-12-13.
--
--  * The old one-star-per-book picks are gone since Top 3 (ranks, cleared_ranks): drop the stars
--    and cleared_stars tables, their limit trigger and function, and the lines in start_reading,
--    private.erase_member and private.nightly_cleanup that still touched them.
--    (Running the older files first and this one last leaves the same end state.)

begin;

CREATE OR REPLACE FUNCTION public.start_reading(p_book uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  club uuid := public.book_club(p_book);
begin
  if not public.is_moderator(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if exists (select 1 from public.books where club_id = club and status = 'reading' and deleted_at is null) then
    raise exception 'ALREADY_READING' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.books where id = p_book and deleted_at is null and status = 'suggested') then
    raise exception 'NOT_SUGGESTION' using errcode = 'P0001';
  end if;
  update public.books set status = 'reading', started_at = now(), finished_at = null where id = p_book;
  insert into public.cleared_ranks (member_id, position, book_id, chosen_book, club_id)
  select member_id, position, book_id, p_book, club from public.ranks where club_id = club;
  delete from public.ranks where club_id = club;
end;
$function$;

CREATE OR REPLACE FUNCTION private.erase_member(p_member uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c record;
  uids uuid[];
begin
  select coalesce(array_agg(user_id), '{}') into uids from public.member_devices where member_id = p_member;
  for c in select club_id from public.club_members where member_id = p_member loop
    perform private.erase_in_club(c.club_id, p_member);
    if not exists (select 1 from public.club_members where club_id = c.club_id) then
      delete from public.clubs where id = c.club_id;
    end if;
  end loop;
  update public.history set who = 'Former member', member_id = null where member_id = p_member;
  delete from public.members where id = p_member;
  delete from auth.users where id = any (uids);
end;
$function$;

CREATE OR REPLACE FUNCTION private.nightly_cleanup()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  delete from public.history where at < now() - interval '12 months';
  delete from public.cleared_ranks where cleared_at < now() - interval '12 months';
  delete from public.pin_requests where created_at < now() - interval '30 days';
  delete from public.reports where status = 'handled' and created_at < now() - interval '90 days';
  delete from private.rate_events where at < now() - interval '1 day';
  delete from auth.users u
   where u.is_anonymous and u.created_at < now() - interval '7 days'
     and not exists (select 1 from public.member_devices d where d.user_id = u.id);
end;
$function$;

drop table if exists public.stars;
drop table if exists public.cleared_stars;
drop function if exists public.enforce_star_limit();

commit;
