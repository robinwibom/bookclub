-- "I've read it" in a club and your Read list now follow each other, one way each:
--
--   * Tapping "I've read it" puts the book on your Read list (your profile's Read books) if it is not
--     there yet. Such an entry is remembered as made by a mark (from_mark = true).
--   * Taking the mark off removes the entry again, but only when ALL of these hold:
--       - the entry was made by a mark, so one you added yourself (search, link, "from a club") stays;
--       - no other mark of yours, on any phone or computer, still points at the same book (title and
--         author, as in 20261215000700_read-list.sql), so a book you also marked in another club stays;
--       - the club book still exists. Deleting a book from a club clears its marks as a side effect,
--         and that is not you saying you haven't read it.
--   * Adding a book to the list yourself later takes it over: from then on a mark coming off leaves it.
--   * Marks the database puts on books from your list (fill_read_marks) already match an entry, so they
--     add nothing, and taking such a mark off leaves the entry you made.
--
-- Nothing is backfilled: marks made before this file ran do not appear on the list.

alter table public.read_list_books add column if not exists from_mark boolean not null default false;

-- A mark was put on a book: add the book to that person's list if no entry matches it.
create or replace function public.read_marks_add_to_list()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  who uuid;
  b public.books%rowtype;
begin
  select d.member_id into who from public.member_devices d where d.user_id = new.device_id limit 1;
  select * into b from public.books where id = new.book_id;
  if who is null or b.id is null or public.book_title_key(b.title) = '' then return null; end if;
  if exists (select 1 from public.read_list_books r
              where r.member_id = who
                and public.book_title_key(r.title) = public.book_title_key(b.title)
                and public.book_author_matches(r.author, b.author)) then
    return null;
  end if;
  if (select count(*) from public.read_list_books where member_id = who) >= 1000 then return null; end if;
  insert into public.read_list_books (member_id, title, author, pages, description, cover_url, link, hc_url, from_mark)
  values (who, left(btrim(b.title), 200), left(nullif(btrim(b.author), ''), 200),
          case when b.pages between 1 and 20000 then b.pages end,
          left(nullif(btrim(b.description), ''), 5000),
          case when b.cover_url ~ '^https://(covers\.openlibrary\.org|assets\.hardcover\.app)/' and char_length(b.cover_url) <= 500 then b.cover_url end,
          case when b.link ~ '^https://' and char_length(b.link) <= 500 then b.link end,
          case when b.hc_url ~ '^https://hardcover\.app/' and char_length(b.hc_url) <= 500 then b.hc_url end,
          true)
  on conflict do nothing;
  return null;
end;
$$;

revoke all on function public.read_marks_add_to_list() from public, anon, authenticated, service_role;

drop trigger if exists read_marks_add_to_list on public.read_marks;
create trigger read_marks_add_to_list
  after insert on public.read_marks
  for each row execute function public.read_marks_add_to_list();

-- A mark was taken off: drop the entry it made, unless another mark still stands for the same book.
create or replace function public.read_marks_remove_from_list()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  who uuid;
  b public.books%rowtype;
begin
  select * into b from public.books where id = old.book_id;
  if b.id is null then return null; end if;   -- the book itself was deleted
  select d.member_id into who from public.member_devices d where d.user_id = old.device_id limit 1;
  if who is null then return null; end if;
  delete from public.read_list_books r
   where r.member_id = who and r.from_mark
     and public.book_title_key(r.title) = public.book_title_key(b.title)
     and public.book_author_matches(r.author, b.author)
     and not exists (select 1
                       from public.read_marks m
                       join public.member_devices d on d.user_id = m.device_id and d.member_id = who
                       join public.books b2 on b2.id = m.book_id and b2.deleted_at is null
                      where public.book_title_key(b2.title) = public.book_title_key(r.title)
                        and public.book_author_matches(r.author, b2.author));
  return null;
end;
$$;

revoke all on function public.read_marks_remove_from_list() from public, anon, authenticated, service_role;

drop trigger if exists read_marks_remove_from_list on public.read_marks;
create trigger read_marks_remove_from_list
  after delete on public.read_marks
  for each row execute function public.read_marks_remove_from_list();

-- Adding a book yourself takes over an entry a mark made.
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
  if found is not null then
    update public.read_list_books set from_mark = false where id = found and from_mark;
    return found;
  end if;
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
