-- Reactions board, part two: a note can be marked as a spoiler (the app blurs it until someone taps it),
-- by its author or by a moderator or organiser, and the ten-notes-each limit is gone.
--
-- Run after 20261214001500_reactions-board.sql.

alter table public.session_reactions add column spoiler boolean default false not null;

-- Post a reaction: up to 140 characters, optionally marked as a spoiler. No limit on how many.
drop function public.post_reaction(uuid, text);
create function public.post_reaction(p_session uuid, p_text text, p_spoiler boolean default false)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  club uuid;
  t text := btrim(coalesce(p_text, ''));
  made public.session_reactions;
begin
  select b.club_id into club from public.sessions s join public.books b on b.id = s.book_id where s.id = p_session;
  if me is null or club is null or not public.is_club_member(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if char_length(t) < 1 or char_length(t) > 140 then raise exception 'BAD_TEXT' using errcode = 'P0001'; end if;
  if not public.reactions_open(p_session) then raise exception 'CLOSED' using errcode = 'P0001'; end if;
  insert into public.session_reactions (session_id, member_id, text, spoiler)
  values (p_session, me, t, coalesce(p_spoiler, false)) returning * into made;
  return json_build_object('id', made.id, 'name', public.name_in(club, me), 'text', made.text, 'at', made.created_at,
                           'mine', true, 'spoiler', made.spoiler);
end;
$$;

revoke all on function public.post_reaction(uuid, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.post_reaction(uuid, text, boolean) to authenticated;

-- Mark a note as a spoiler, or take the mark off: your own note, or any note for a moderator or organiser.
create function public.set_reaction_spoiler(p_id uuid, p_spoiler boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.session_reactions;
  club uuid;
begin
  select * into r from public.session_reactions where id = p_id;
  if r.id is null then return; end if;
  select b.club_id into club from public.sessions s join public.books b on b.id = s.book_id where s.id = r.session_id;
  if not public.is_club_member(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if r.member_id <> public.current_member() and not public.is_moderator(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.session_reactions set spoiler = coalesce(p_spoiler, false) where id = p_id;
end;
$$;

revoke all on function public.set_reaction_spoiler(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_reaction_spoiler(uuid, boolean) to authenticated;

-- A session's board, now with the spoiler mark on each note.
create or replace function public.session_reactions(p_session uuid)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.is_club_member(b.club_id) then json_build_object(
    'open', public.reactions_open(s.id),
    'reactions', coalesce((select json_agg(json_build_object(
          'id', r.id, 'name', cm.display_name, 'text', r.text, 'at', r.created_at,
          'mine', r.member_id = public.current_member(), 'spoiler', r.spoiler)
        order by r.created_at desc)
      from public.session_reactions r
      join public.club_members cm on cm.club_id = b.club_id and cm.member_id = r.member_id
      where r.session_id = s.id), '[]'::json)) end
  from public.sessions s
  join public.books b on b.id = s.book_id
  where s.id = p_session;
$$;
