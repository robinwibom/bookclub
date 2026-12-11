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
