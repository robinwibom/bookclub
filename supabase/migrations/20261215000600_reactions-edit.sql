-- Reactions board, part three: an author can edit their own note.
--
-- Run after 20261214001600_reactions-spoilers.sql.

-- Change the words of your own note (140 characters at most). Moderators can mark a note as a spoiler
-- or remove it, but not rewrite it.
create function public.edit_reaction(p_id uuid, p_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t text := btrim(coalesce(p_text, ''));
  r public.session_reactions;
  club uuid;
begin
  select * into r from public.session_reactions where id = p_id;
  if r.id is null then return; end if;
  select b.club_id into club from public.sessions s join public.books b on b.id = s.book_id where s.id = r.session_id;
  if not public.is_club_member(club) or r.member_id <> public.current_member() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if char_length(t) < 1 or char_length(t) > 140 then raise exception 'BAD_TEXT' using errcode = 'P0001'; end if;
  update public.session_reactions set text = t where id = p_id;
end;
$$;

revoke all on function public.edit_reaction(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.edit_reaction(uuid, text) to authenticated;
