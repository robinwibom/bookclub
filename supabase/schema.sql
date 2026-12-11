-- Next Read: book club board
-- Anyone with the link signs in anonymously (one invisible ID per browser).
-- Everyone can read everything; anyone can add and edit books; each device
-- owns its own stars and can hold at most 3 on visible books.

create table public.books (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (char_length(btrim(title)) between 1 and 200),
  author      text check (author is null or char_length(author) <= 200),
  pitch       text check (pitch is null or char_length(pitch) <= 1000),
  link        text check (link is null or (link ~ '^https://' and char_length(link) <= 500)),
  cover_url   text check (cover_url is null or cover_url ~ '^https://covers\.openlibrary\.org/'),
  added_by    uuid not null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

create table public.stars (
  device_id   uuid not null default auth.uid(),
  book_id     uuid not null references public.books(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (device_id, book_id)
);
create index stars_book_id_idx on public.stars (book_id);

-- Keep updated_at fresh on edits.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger books_touch_updated_at
before update on public.books
for each row execute function public.touch_updated_at();

-- At most 3 stars per device on books that are not deleted.
create or replace function public.enforce_star_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  current_count int;
begin
  -- Serialize star inserts per device so two fast taps can't both slip under the limit.
  perform pg_advisory_xact_lock(hashtextextended(new.device_id::text, 0));

  if exists (select 1 from public.books b where b.id = new.book_id and b.deleted_at is not null) then
    raise exception 'That book has been removed' using errcode = 'P0001';
  end if;

  select count(*) into current_count
  from public.stars s
  join public.books b on b.id = s.book_id
  where s.device_id = new.device_id
    and b.deleted_at is null;

  if current_count >= 3 then
    raise exception 'STAR_LIMIT' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

create trigger stars_enforce_limit
before insert on public.stars
for each row execute function public.enforce_star_limit();

-- Row-level security
alter table public.books enable row level security;
alter table public.stars enable row level security;

revoke all on public.books from anon, authenticated;
revoke all on public.stars from anon, authenticated;

grant select on public.books to anon, authenticated;
grant insert (title, author, pitch, link, cover_url) on public.books to authenticated;
grant update (title, author, pitch, link, cover_url, deleted_at) on public.books to authenticated;

grant select on public.stars to anon, authenticated;
grant insert (book_id) on public.stars to authenticated;
grant delete on public.stars to authenticated;

create policy "Anyone can read books"
  on public.books for select
  to anon, authenticated
  using (true);

create policy "Signed-in devices can add books as themselves"
  on public.books for insert
  to authenticated
  with check (added_by = (select auth.uid()));

create policy "Signed-in devices can edit or remove any book"
  on public.books for update
  to authenticated
  using (true)
  with check (true);

create policy "Anyone can read stars"
  on public.stars for select
  to anon, authenticated
  using (true);

create policy "Devices add their own stars"
  on public.stars for insert
  to authenticated
  with check (device_id = (select auth.uid()));

create policy "Devices remove their own stars"
  on public.stars for delete
  to authenticated
  using (device_id = (select auth.uid()));

-- Live updates
alter publication supabase_realtime add table public.books, public.stars;
