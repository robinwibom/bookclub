-- Nobody can take the club's founder out of it, or take their organiser role away, without their say-so.
--
-- The founder is the person who started the club (clubs.created_by) for as long as they are one of its
-- organisers. Other organisers can still run the club, but remove_member and set_member_role refuse to touch
-- the founder (FOUNDER_PROTECTED). The founder agrees to a change by making it themselves: they can leave
-- (leave_club, which still needs another organiser to hand over to) or delete their account. If they have
-- left and come back as an ordinary member, or their account is gone, they are not protected any more.
--
-- Only an organiser can change roles or remove people (a moderator is refused with NOT_ALLOWED); that was
-- already so, and is checked first, so a moderator can't change an organiser's role.
--
-- list_members also says who the founder is, so the app can show it and leave out the buttons that would fail.
-- Run this before the app update goes live; until then the app just shows the refusal as "couldn't change that".

create or replace function private.is_founder(p_club uuid, p_member uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
      from public.clubs c
      join public.club_members cm on cm.club_id = c.id and cm.member_id = c.created_by
     where c.id = p_club and c.created_by = p_member and cm.role = 'organiser'
  );
$function$;

revoke all on function private.is_founder(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.set_member_role(p_club uuid, p_member uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  was text;
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if p_role not in ('reader', 'moderator', 'organiser') then raise exception 'BAD_ROLE' using errcode = 'P0001'; end if;
  if p_member = public.current_member() then raise exception 'NOT_YOURSELF' using errcode = 'P0001'; end if;
  select role into was from public.club_members where club_id = p_club and member_id = p_member for update;
  if not found then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if was = p_role then return; end if;
  if private.is_founder(p_club, p_member) then raise exception 'FOUNDER_PROTECTED' using errcode = 'P0001'; end if;
  update public.club_members set role = p_role where club_id = p_club and member_id = p_member;
  perform public.log_history('role', null, jsonb_build_object('member', public.name_in(p_club, p_member),
    'from', was, 'to', p_role), p_club);
end;
$function$;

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
  if not exists (select 1 from public.club_members where member_id = p_member) then
    delete from public.members where id = p_member;
  end if;
  perform public.log_history('member_removed', null, jsonb_build_object('member', gone), p_club);
end;
$function$;

create or replace function public.list_members(p_club uuid)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  organiser boolean := public.is_organiser(p_club);
begin
  if not public.is_club_member(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  return coalesce((select json_agg(json_build_object('id', cm.member_id, 'name', cm.display_name, 'role', cm.role,
      'me', cm.member_id = public.current_member(), 'locked', organiser and m.locked_until is not null and m.locked_until > now(),
      'colour', m.avatar_colour, 'photo', m.avatar_url, 'founder', private.is_founder(p_club, cm.member_id))
      order by cm.display_name)
    from public.club_members cm join public.members m on m.id = cm.member_id
    where cm.club_id = p_club and not cm.hidden), '[]'::json);
end;
$function$;
