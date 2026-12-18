-- Removing someone from a club only removes their place in that club.
--
-- remove_member used to delete the person's whole account (members row, which cascades to their devices,
-- profile, favourites and read list) when the club was their only one. That is not what "Remove from club"
-- says, and it is not what Leave club does: leave_club keeps the account. Now both keep it, so the person
-- can still sign in, then join or start another club.
--
-- Only the last "delete the account" step is dropped; everything else is as in 20261214001400_protect-founder.sql.

create or replace function public.remove_member(p_club uuid, p_member uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  gone text;
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if p_member = public.current_member() then raise exception 'NOT_YOURSELF' using errcode = 'P0001'; end if;
  if private.is_founder(p_club, p_member) then raise exception 'FOUNDER_PROTECTED' using errcode = 'P0001'; end if;
  delete from public.club_members where club_id = p_club and member_id = p_member returning display_name into gone;
  if gone is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  delete from public.ranks where club_id = p_club and member_id = p_member;
  delete from public.ratings r using public.books b where b.id = r.book_id and b.club_id = p_club and r.member_id = p_member;
  delete from public.session_quotes q using public.sessions s, public.books b
   where s.id = q.session_id and b.id = s.book_id and b.club_id = p_club and q.member_id = p_member;
  perform public.log_history('member_removed', null, jsonb_build_object('member', gone), p_club);
end;
$function$;
