-- ---------- Covers from Hardcover ----------
-- A book suggested from a Goodreads or Hardcover link takes its cover from
-- Hardcover (the book-from-link Edge Function). Open Library covers still
-- work as before. Applied as the migration covers_from_hardcover.

alter table public.books drop constraint books_cover_url_check;
alter table public.books add constraint books_cover_url_check check (
  cover_url is null
  or (char_length(cover_url) <= 500
      and cover_url ~ '^https://(covers\.openlibrary\.org|assets\.hardcover\.app)/')
);

-- A suggestion made from a link is saved with its Hardcover page, so the
-- rating lookup at Read finds that exact book. Applied as insert_hc_url.
grant insert (hc_url) on public.books to authenticated;

-- ---------- Description ----------
-- Hardcover's description of the book, filled in from a pasted link and
-- shown in the book's sheet. The pitch ("Why read it?") stays the member's own.
-- Applied as the migration book_description.
alter table public.books
  add column description text check (description is null or char_length(description) <= 5000);
grant insert (description), update (description) on public.books to authenticated;

-- ---------- Edge Functions can read and update books ----------
-- hardcover-rating and book lookups use the service role, which had no
-- table rights here, so every Read lookup answered "no such book".
-- Applied as the migration service_role_books.
grant select, update on public.books to service_role;
