-- Past suggestions.
--
-- When a book is started, the other open suggestions are not left hanging for the next round: they
-- move to "Past suggestions" (books.status = 'past'), where any member can bring one back. Bringing
-- one back makes it that member's one open suggestion again (the same one-each rule as a new
-- suggestion; ALREADY_SUGGESTED if they have one), so the book is theirs from then on.
--
-- Moving the book being read back to the suggestions undoes that: the suggestions its start moved
-- away (books.cleared_for = that book) come back too, except those whose suggester has since put
-- another book forward, which stay in Past suggestions. Everyone's top 3 lists are still not
-- restored (they stay in cleared_ranks).
--
-- The pitch note (books.pitch, up to 1000 characters, already granted for insert and update) needs
-- nothing here: the app shows it only while the book is a suggestion.
--
-- Run before the app update goes live. Until then the app has no Past suggestions section and
-- "Bring back" has nothing to call.

alter table public.books drop constraint if exists books_status_check;
alter table public.books add constraint books_status_check
  check (status = any (array['suggested', 'reading', 'read', 'past']));

-- The book whose start moved this one into Past suggestions.
alter table public.books add column if not exists cleared_for uuid references public.books (id) on delete set null;

-- Starting a book moves the other open suggestions to Past suggestions.
create or replace function public.start_reading(p_book uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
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
  update public.books set status = 'reading', started_at = now(), finished_at = null, cleared_for = null where id = p_book;
  update public.books set status = 'past', cleared_for = p_book
   where club_id = club and status = 'suggested' and deleted_at is null and id <> p_book;
  insert into public.cleared_ranks (member_id, position, book_id, chosen_book, club_id)
  select member_id, position, book_id, p_book, club from public.ranks where club_id = club;
  delete from public.ranks where club_id = club;
end;
$$;

-- move_back as before, and the book being read going back to the suggestions brings its start's
-- Past suggestions back with it.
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
    if was = 'reading' then
      -- Undo what the start did to the other suggestions. Someone who has put another book forward
      -- since keeps it as their one suggestion, and their earlier one stays in Past suggestions.
      update public.books b set status = 'suggested', cleared_for = null
       where b.club_id = club and b.status = 'past' and b.cleared_for = p_book and b.deleted_at is null
         and not exists (
           select 1
           from public.member_devices d
           join public.books o on o.club_id = club and o.status = 'suggested' and o.deleted_at is null
                              and o.id <> b.id and public.owns_book(d.member_id, o.added_by)
           where d.user_id = b.added_by);
    end if;
  else
    raise exception 'BAD_TARGET' using errcode = 'P0001';
  end if;
end;
$$;

-- Any member can bring a past suggestion back. It becomes their suggestion (their one open one), so
-- someone who already has a suggestion gets ALREADY_SUGGESTED. The old pitch note stays only when
-- the book was theirs to begin with; a new suggester writes their own.
create or replace function public.bring_back(p_book uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  club uuid := public.book_club(p_book);
  me uuid := public.current_member();
begin
  if me is null or club is null or not public.is_club_member(club) then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'past' and deleted_at is null) then
    raise exception 'NOT_PAST' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.books b
    where b.club_id = club and b.status = 'suggested' and b.deleted_at is null and public.owns_book(me, b.added_by)
  ) then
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

-- The history leaves out the moves to and from Past suggestions: a start would otherwise write one
-- line per book. Bringing one back is logged by bring_back itself.
create or replace function public.log_book_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  fields text[] := '{}';
begin
  if tg_op = 'INSERT' then
    perform public.log_history('suggested', new.id);
    return new;
  end if;
  if old.deleted_at is null and new.deleted_at is not null then
    perform public.log_history('removed', new.id);
  elsif old.deleted_at is not null and new.deleted_at is null then
    perform public.log_history('restored', new.id);
  end if;
  if old.status is distinct from new.status and 'past' not in (old.status, new.status) then
    if new.status = 'reading' and old.status = 'suggested' then
      perform public.log_history('started', new.id);
    elsif new.status = 'read' then
      perform public.log_history('finished', new.id);
    else
      perform public.log_history('moved_back', new.id, jsonb_build_object('to', new.status));
    end if;
  end if;
  if old.title       is distinct from new.title       then fields := fields || 'title'::text; end if;
  if old.author      is distinct from new.author      then fields := fields || 'author'::text; end if;
  if old.pages       is distinct from new.pages       then fields := fields || 'pages'::text; end if;
  if old.description is distinct from new.description then fields := fields || 'about'::text; end if;
  if old.link        is distinct from new.link        then fields := fields || 'link'::text; end if;
  if old.cover_url   is distinct from new.cover_url   then fields := fields || 'cover'::text; end if;
  if old.pitch       is distinct from new.pitch       then fields := fields || 'pitch'::text; end if;
  if old.hc_rating   is distinct from new.hc_rating
     or old.hc_url   is distinct from new.hc_url      then fields := fields || 'other rating'::text; end if;
  if cardinality(fields) > 0 then
    perform public.log_history('edited', new.id,
      jsonb_build_object('fields', to_jsonb(fields))
      || case when old.title is distinct from new.title then jsonb_build_object('was', old.title) else '{}'::jsonb end);
  end if;
  return new;
end;
$$;

-- The club's banner tints itself with covers (read, then reading, then suggested): past suggestions are none of those.
create or replace function public.banner_covers(p_club uuid)
returns json
language sql
stable security definer
set search_path = ''
as $$
  select coalesce(json_agg(c.cover_url order by c.rank, c.at desc), '[]'::json)
  from (
    select b.cover_url, case b.status when 'read' then 1 when 'reading' then 2 else 3 end as rank,
           coalesce(b.finished_at, b.created_at) as at
    from public.books b
    where b.club_id = p_club and b.deleted_at is null and b.cover_url is not null and b.status <> 'past'
    order by 2, 3 desc
    limit 8
  ) c;
$$;
