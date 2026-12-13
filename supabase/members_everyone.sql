-- Everyone in a club can see its Members list, not only organisers.
-- Run once in the Supabase SQL editor, after profile.sql (it replaces profile.sql's list_members).
--
--  * Any member of the club gets names, photos, colours and roles.
--  * "locked" (a person who got their PIN wrong too often) is only shown to organisers.
--  * Changing roles, removing people and PIN requests stay organiser-only: set_member_role,
--    remove_member and list_pin_requests each check is_organiser themselves.

begin;

create or replace function public.list_members(p_club uuid)
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  organiser boolean := public.is_organiser(p_club);
begin
  if not public.is_club_member(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  return coalesce((select json_agg(json_build_object('id', cm.member_id, 'name', cm.display_name, 'role', cm.role,
      'me', cm.member_id = public.current_member(),
      'locked', organiser and m.locked_until is not null and m.locked_until > now(),
      'colour', m.avatar_colour, 'photo', m.avatar_url)
      order by cm.display_name)
    from public.club_members cm join public.members m on m.id = cm.member_id
    where cm.club_id = p_club and not cm.hidden), '[]'::json);
end;
$$;

commit;
