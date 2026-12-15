-- Suggestions each, in the suggestion lifecycle.
--
-- bring_back and move_back (past suggestions) assumed one open suggestion per person. They now follow the
-- club's "suggestions each" (clubs.max_suggestions, 1 to 3):
--   * bring_back: ALREADY_SUGGESTED when the member already has that many open suggestions in the club.
--   * move_back (the book being read goes back to the suggestions): the suggestions its start moved to Past
--     suggestions come back for each suggester while they have room, oldest first. Whoever has no room
--     keeps theirs in Past suggestions, as before.
--
-- Run before the app update goes live. Nothing else changes.

create or replace function public.move_back(p_book uuid, p_to text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  club uuid := public.book_club(p_book);
  was text;
  most integer;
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
    if was = 'reading' then
      -- Undo what the start did to the other suggestions, up to each person's limit. Someone who has put
      -- other books forward since keeps those, and only as many of their earlier ones come back as fit.
      select c.max_suggestions into most from public.clubs c where c.id = club;
      update public.books b set status = 'suggested', cleared_for = null
        from (
          select p.id, p.member_id,
                 row_number() over (partition by p.added_by order by p.created_at, p.id) as nth
            from (
              select b2.id, b2.added_by, b2.created_at, d.member_id
                from public.books b2
                left join public.member_devices d on d.user_id = b2.added_by
               where b2.club_id = club and b2.status = 'past' and b2.cleared_for = p_book and b2.deleted_at is null
            ) p
        ) c
       where b.id = c.id
         and c.nth + case when c.member_id is null then 0 else (
               select count(*) from public.books o
                where o.club_id = club and o.status = 'suggested' and o.deleted_at is null
                  and public.owns_book(c.member_id, o.added_by)) end
             <= coalesce(most, 1);
    end if;
  else
    raise exception 'BAD_TARGET' using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public.bring_back(p_book uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  club uuid := public.book_club(p_book);
  me uuid := public.current_member();
  most integer;
begin
  if me is null or club is null or not public.is_club_member(club) then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'past' and deleted_at is null) then
    raise exception 'NOT_PAST' using errcode = 'P0001';
  end if;
  select c.max_suggestions into most from public.clubs c where c.id = club;
  if (select count(*) from public.books b
       where b.club_id = club and b.status = 'suggested' and b.deleted_at is null and public.owns_book(me, b.added_by))
     >= coalesce(most, 1) then
    raise exception 'ALREADY_SUGGESTED' using errcode = 'P0001';
  end if;
  update public.books
     set status = 'suggested', cleared_for = null, created_at = now(),
         pitch = case when public.owns_book(me, added_by) then pitch else null end,
         added_by = case when public.owns_book(me, added_by) then added_by else auth.uid() end
   where id = p_book;
  perform public.log_history('brought_back', p_book);
end;
$$;

revoke all on function public.bring_back(uuid) from public, anon, authenticated, service_role;
grant execute on function public.bring_back(uuid) to authenticated;
