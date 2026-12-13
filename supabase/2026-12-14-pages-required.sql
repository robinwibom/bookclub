-- A book needs a page count: the meeting screen shows how far into the book each meeting reads.
--
-- 13 books already saved have none. A plain "not null" would fail on them, and a "not valid"
-- check would still block any later change to those rows (starting the book, a rating lookup).
-- So the rule is a trigger: a new book must have pages, and a book that has pages can't lose
-- them. An older book without pages stays as it is until someone edits it and adds the count
-- (the edit form asks for it). Once every book has pages, this can become "alter column pages set not null".

create or replace function public.books_require_pages()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.pages is null and (tg_op = 'INSERT' or old.pages is not null) then
    raise exception 'A book needs a page count' using errcode = '23502', column = 'pages';
  end if;
  return new;
end;
$$;

drop trigger if exists books_require_pages on public.books;
create trigger books_require_pages
  before insert or update of pages on public.books
  for each row execute function public.books_require_pages();
