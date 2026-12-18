-- What a book is part of and what it is about, and where its chapters start.
--
--   series_name, series_position, series_books  "Book 2 of 10 in The Stormlight Archive", from Hardcover.
--   genres                                       the two most-tagged genres on Hardcover, for the card.
--   chapters                                     [{"page": 1, "title": "Prologue"}, ...] in order: the page each
--                                                chapter starts on, typed in by a member (Hardcover has no
--                                                chapter data). With it, a meeting that reads "to chapter 5"
--                                                knows how far into the book that is.
--   cover_style                                  1 to 5: which of the five drawn covers a book with no cover picture
--                                                uses (the card draws it from the title and author).
--   facts_at                                     when Hardcover was last asked for the series and genres; only
--                                                the book-extras Edge Function sets it (so a book is looked up
--                                                once, not every time it opens).
--
-- Safe to run before or after the app update goes live: the app leaves these out of what it reads until
-- they exist, and a book without them just shows no series or genres.

alter table public.books
  add column if not exists series_name text,
  add column if not exists series_position numeric(6,2),
  add column if not exists series_books integer,
  add column if not exists genres text[] not null default '{}',
  add column if not exists chapters jsonb,
  add column if not exists cover_style smallint,
  add column if not exists facts_at timestamptz;

-- Chapters: an array of at most 300 objects, each with a page from 1 to 20,000 that is higher than the
-- one before, and an optional title of up to 120 characters.
create or replace function public.valid_chapters(c jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select c is null or (
    jsonb_typeof(c) = 'array'
    and jsonb_array_length(c) between 1 and 300
    and not exists (
      select 1
        from (
          select e.item, lag(e.item ->> 'page') over (order by e.n) as prev
            from jsonb_array_elements(c) with ordinality as e(item, n)
        ) s
       where case
         when jsonb_typeof(s.item) <> 'object' then true
         when jsonb_typeof(s.item -> 'page') <> 'number' then true
         when (s.item ->> 'page') !~ '^[0-9]{1,5}$' then true
         when (s.item ->> 'page')::int not between 1 and 20000 then true
         when s.item ? 'title' and (jsonb_typeof(s.item -> 'title') <> 'string' or length(s.item ->> 'title') > 120) then true
         when s.prev ~ '^[0-9]{1,5}$' and (s.item ->> 'page')::int <= s.prev::int then true
         else false
       end
    )
  );
$$;

alter table public.books
  drop constraint if exists books_series_name_len,
  drop constraint if exists books_series_position_range,
  drop constraint if exists books_series_books_range,
  drop constraint if exists books_genres_shape,
  drop constraint if exists books_chapters_shape,
  drop constraint if exists books_cover_style_range;
alter table public.books
  add constraint books_series_name_len check (series_name is null or length(series_name) between 1 and 200),
  add constraint books_series_position_range check (series_position is null or series_position between 0.01 and 9999),
  add constraint books_series_books_range check (series_books is null or series_books between 1 and 999),
  add constraint books_genres_shape check (cardinality(genres) <= 2 and array_position(genres, null) is null and length(array_to_string(genres, ',')) <= 80),
  add constraint books_chapters_shape check (public.valid_chapters(chapters)),
  add constraint books_cover_style_range check (cover_style is null or cover_style between 1 and 5);

-- People who can edit a book (its suggester, or a moderator) set these through the edit form.
-- facts_at is not among them.
grant insert (series_name, series_position, series_books, genres, chapters, cover_style) on table public.books to authenticated;
grant update (series_name, series_position, series_books, genres, chapters, cover_style) on table public.books to authenticated;
