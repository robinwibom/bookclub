-- A personal Read list: books a person has already read, kept on the account, so it follows them
-- into every club. It does two things:
--
--   1. Books in a person's clubs that are on their Read list show as read for them: an "I've read it"
--      mark is put on the book, the same one a tap on the button makes (so it counts in "Read by N").
--      That happens when a book is suggested, when a book is put on the list, when someone joins a
--      club, and when a book's title or author is edited. A book is matched by title and author,
--      ignoring capitals, accents, punctuation, a leading "The" and a subtitle. The mark goes on the
--      account's most recently signed-in phone or computer, like any mark it can be taken off with
--      "You've read it", and taking a book off the list later does not remove it.
--   2. Club-mates can see the list when they open that person from Members (member_read_list).
--
-- Like the TBR (20261214002100_tbr.sql) the list holds the same details a suggestion does. Writes go
-- through the functions below; the table itself can only be read, and only your own rows.

create table public.read_list_books (
  id uuid default gen_random_uuid() not null,
  member_id uuid not null,
  title text not null,
  author text,
  pages integer,
  description text,
  cover_url text,
  link text,
  hc_url text,
  created_at timestamp with time zone default now() not null,
  constraint read_list_books_pkey primary key (id),
  constraint read_list_books_member_id_fkey foreign key (member_id) references public.members(id) on delete cascade,
  constraint read_list_books_title_check check (char_length(btrim(title)) between 1 and 200),
  constraint read_list_books_author_check check (author is null or char_length(author) <= 200),
  constraint read_list_books_pages_check check (pages is null or (pages >= 1 and pages <= 20000)),
  constraint read_list_books_description_check check (description is null or char_length(description) <= 5000),
  constraint read_list_books_cover_url_check check (cover_url is null or (char_length(cover_url) <= 500 and cover_url ~ '^https://(covers\.openlibrary\.org|assets\.hardcover\.app)/')),
  constraint read_list_books_link_check check (link is null or (link ~ '^https://' and char_length(link) <= 500)),
  constraint read_list_books_hc_url_check check (hc_url is null or (hc_url ~ '^https://hardcover\.app/' and char_length(hc_url) <= 500))
);

-- The same book once per person, ignoring capitals and spaces at the ends.
create unique index read_list_books_one_each on public.read_list_books (member_id, lower(btrim(title)), lower(btrim(coalesce(author, ''))));
create index read_list_books_member_idx on public.read_list_books (member_id, created_at desc);

alter table public.read_list_books enable row level security;
create policy "Members read their own Read list" on public.read_list_books as permissive for select to authenticated
  using (member_id = (select public.current_member()));

revoke all on table public.read_list_books from public, anon, authenticated, service_role;
grant select on table public.read_list_books to authenticated;
grant references, trigger, truncate on table public.read_list_books to service_role;

-- What makes two entries the same book: the title without a subtitle, a leading "The", "A" or "An",
-- accents, capitals and anything that isn't a letter or digit.
create or replace function public.book_title_key(p_title text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(
    regexp_replace(
      translate(lower(split_part(split_part(split_part(coalesce(p_title, ''), ':', 1), ';', 1), '(', 1)),
                'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'),
      '^\s*(the|a|an)\s+', ''),
    '[^[:alnum:]]+', '', 'g');
$$;

-- Authors match when they are the same ignoring punctuation, when either is missing, or when the last
-- word agrees ("J.R.R. Tolkien" and "John Ronald Reuel Tolkien").
create or replace function public.book_author_matches(p_a text, p_b text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when coalesce(btrim(p_a), '') = '' or coalesce(btrim(p_b), '') = '' then true
    else regexp_replace(lower(p_a), '[^[:alnum:]]+', '', 'g') = regexp_replace(lower(p_b), '[^[:alnum:]]+', '', 'g')
      or regexp_replace(lower((regexp_split_to_array(btrim(p_a), '\s+'))[array_length(regexp_split_to_array(btrim(p_a), '\s+'), 1)]), '[^[:alnum:]]+', '', 'g')
       = regexp_replace(lower((regexp_split_to_array(btrim(p_b), '\s+'))[array_length(regexp_split_to_array(btrim(p_b), '\s+'), 1)]), '[^[:alnum:]]+', '', 'g')
  end;
$$;

-- Put the "I've read it" mark on the books in clubs that are on a person's Read list. Any of the three
-- can be left null to mean all: one person, one book, one club. A book someone already marked (on any
-- of their devices) is left alone. Not callable from the app; the triggers and add_to_read_list use it.
create or replace function public.fill_read_marks(p_member uuid, p_book uuid, p_club uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.read_marks (device_id, book_id)
  select (select d.user_id from public.member_devices d where d.member_id = cm.member_id order by d.linked_at desc limit 1), b.id
    from public.books b
    join public.clubs c on c.id = b.club_id and c.suspended_at is null
    join public.club_members cm on cm.club_id = b.club_id and not cm.hidden
   where b.status in ('suggested', 'reading') and b.deleted_at is null
     and (p_book is null or b.id = p_book)
     and (p_club is null or b.club_id = p_club)
     and (p_member is null or cm.member_id = p_member)
     and exists (select 1 from public.member_devices d where d.member_id = cm.member_id)
     and exists (select 1 from public.read_list_books r
                  where r.member_id = cm.member_id
                    and public.book_title_key(r.title) = public.book_title_key(b.title)
                    and public.book_title_key(b.title) <> ''
                    and public.book_author_matches(r.author, b.author))
     and not exists (select 1 from public.read_marks m join public.member_devices d on d.user_id = m.device_id
                      where m.book_id = b.id and d.member_id = cm.member_id)
  on conflict do nothing;
$$;

revoke all on function public.fill_read_marks(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- A suggested book, or an edit to its title or author: whoever has read it gets the mark.
create or replace function public.books_fill_read_marks()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.fill_read_marks(null, new.id, new.club_id);
  return null;
end;
$$;

revoke all on function public.books_fill_read_marks() from public, anon, authenticated, service_role;

drop trigger if exists books_fill_read_marks on public.books;
create trigger books_fill_read_marks
  after insert or update of title, author on public.books
  for each row execute function public.books_fill_read_marks();

-- Joining a club: its open books that you have read are marked for you.
create or replace function public.club_members_fill_read_marks()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.fill_read_marks(new.member_id, null, new.club_id);
  return null;
end;
$$;

revoke all on function public.club_members_fill_read_marks() from public, anon, authenticated, service_role;

drop trigger if exists club_members_fill_read_marks on public.club_members;
create trigger club_members_fill_read_marks
  after insert on public.club_members
  for each row execute function public.club_members_fill_read_marks();

-- Put a book on your Read list. Asking again for a book that is already there changes nothing and
-- answers with the one that is. A list holds at most 1000 books.
create or replace function public.add_to_read_list(
  p_title text, p_author text, p_pages integer, p_description text,
  p_cover_url text, p_link text, p_hc_url text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  found uuid;
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  select id into found from public.read_list_books
   where member_id = me and lower(btrim(title)) = lower(btrim(p_title))
     and lower(btrim(coalesce(author, ''))) = lower(btrim(coalesce(p_author, '')));
  if found is not null then return found; end if;
  if (select count(*) from public.read_list_books where member_id = me) >= 1000 then
    raise exception 'TOO_MANY' using errcode = 'P0001';
  end if;
  insert into public.read_list_books (member_id, title, author, pages, description, cover_url, link, hc_url)
  values (me, btrim(p_title), nullif(btrim(p_author), ''), p_pages, nullif(btrim(p_description), ''),
          p_cover_url, p_link, p_hc_url)
  returning id into found;
  perform public.fill_read_marks(me, null, null);
  return found;
end;
$$;

revoke all on function public.add_to_read_list(text, text, integer, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.add_to_read_list(text, text, integer, text, text, text, text) to authenticated;

-- Take a book off your Read list. Someone else's book, or one that is already gone, changes nothing.
create or replace function public.remove_from_read_list(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.read_list_books where id = p_id and member_id = public.current_member();
end;
$$;

revoke all on function public.remove_from_read_list(uuid) from public, anon, authenticated, service_role;
grant execute on function public.remove_from_read_list(uuid) to authenticated;

-- A club-mate's Read list, newest first. You have to be in the club (not suspended) and so does the
-- person; anyone else gets nothing. Only titles and covers leave: no description or link.
create or replace function public.member_read_list(p_club uuid, p_member uuid)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_club_member(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.club_members cm where cm.club_id = p_club and cm.member_id = p_member and not cm.hidden) then
    raise exception 'NOT_ALLOWED' using errcode = 'P0001';
  end if;
  return coalesce((select json_agg(json_build_object('id', r.id, 'title', r.title, 'author', r.author, 'pages', r.pages,
      'cover_url', r.cover_url) order by r.created_at desc, r.id)
    from public.read_list_books r where r.member_id = p_member), '[]'::json);
end;
$$;

revoke all on function public.member_read_list(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.member_read_list(uuid, uuid) to authenticated;
