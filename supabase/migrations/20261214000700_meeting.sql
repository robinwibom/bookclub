-- Tonight's meeting: a moderator can put the quotes away again, and everyone in the club can see
-- who said they're coming.
--
-- Past meetings' quotes need nothing here: quotes_open() is already true once the day has passed.

-- Hide the quotes again on the day. Only clears the "shown" mark, so the quotes stay saved and
-- Show quotes brings them back. After the day it changes nothing: quotes_open() opens past meetings anyway.
create or replace function public.hide_quotes(p_session uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.sessions;
begin
  select * into s from public.sessions where id = p_session;
  if s.id is null then return; end if;
  if not public.is_moderator(public.book_club(s.book_id)) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.sessions set quotes_shown_at = null
   where id = p_session and quotes_shown_at is not null;
end;
$$;

revoke all on function public.hide_quotes(uuid) from public, anon, authenticated, service_role;
grant execute on function public.hide_quotes(uuid) to authenticated;

-- Who answered for a meeting, by name, for the "Here tonight" list. book_sessions still carries
-- only counts; this is read when someone opens Tonight's meeting. Club members only.
create or replace function public.session_rsvp_names(p_session uuid)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select json_agg(json_build_object(
          'name', cm.display_name, 'going', r.going, 'mine', r.member_id = public.current_member())
        order by (r.member_id = public.current_member()) desc, r.updated_at)
      from public.session_rsvps r
      join public.sessions s on s.id = r.session_id
      join public.books b on b.id = s.book_id
      join public.club_members cm on cm.club_id = b.club_id and cm.member_id = r.member_id
      where r.session_id = p_session and public.is_club_member(b.club_id)), '[]'::json);
$$;

revoke all on function public.session_rsvp_names(uuid) from public, anon, authenticated, service_role;
grant execute on function public.session_rsvp_names(uuid) to authenticated;
