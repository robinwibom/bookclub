-- ---------- Page count ----------
-- How many pages the book has, shown next to the author on cards. Filled in
-- from Hardcover by a pasted link (book-from-link) or the rating lookup at
-- Read (hardcover-rating, only when empty), and editable in the book form.
-- Applied as the migration book_pages.
alter table public.books
  add column pages int check (pages is null or pages between 1 and 20000);
grant insert (pages), update (pages) on public.books to authenticated;
