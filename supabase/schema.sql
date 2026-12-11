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

-- ---------- Reading now and the Read shelf ----------

alter table public.books
  add column status text not null default 'suggested' check (status in ('suggested', 'reading', 'read')),
  add column started_at timestamptz,
  add column finished_at timestamptz;

-- Only one book can be the current read.
create unique index books_one_reading on public.books ((true)) where status = 'reading' and deleted_at is null;

grant update (status, started_at, finished_at) on public.books to authenticated;

-- Stars only count, and can only be given, on suggestions.
create or replace function public.enforce_star_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  current_count int;
begin
  perform pg_advisory_xact_lock(hashtextextended(new.device_id::text, 0));

  if not exists (
    select 1 from public.books b
    where b.id = new.book_id and b.deleted_at is null and b.status = 'suggested'
  ) then
    raise exception 'NOT_SUGGESTION' using errcode = 'P0001';
  end if;

  select count(*) into current_count
  from public.stars s
  join public.books b on b.id = s.book_id
  where s.device_id = new.device_id
    and b.deleted_at is null
    and b.status = 'suggested';

  if current_count >= 3 then
    raise exception 'STAR_LIMIT' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

-- Start reading a book. Whatever was being read moves to the Read shelf, in one step.
create or replace function public.start_reading(p_book uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.books
     set status = 'read', finished_at = now()
   where status = 'reading' and id <> p_book;

  update public.books
     set status = 'reading', started_at = now(), finished_at = null
   where id = p_book and deleted_at is null;
end;
$$;

revoke execute on function public.start_reading(uuid) from public, anon;
grant execute on function public.start_reading(uuid) to authenticated;

-- ---------- "I've read it" marks ----------

create table public.read_marks (
  device_id   uuid not null default auth.uid(),
  book_id     uuid not null references public.books(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (device_id, book_id)
);
create index read_marks_book_id_idx on public.read_marks (book_id);

alter table public.read_marks enable row level security;
revoke all on public.read_marks from anon, authenticated;
grant select on public.read_marks to anon, authenticated;
grant insert (book_id) on public.read_marks to authenticated;
grant delete on public.read_marks to authenticated;

create policy "Anyone can read read marks"
  on public.read_marks for select to anon, authenticated using (true);
create policy "Devices add their own read marks"
  on public.read_marks for insert to authenticated with check (device_id = (select auth.uid()));
create policy "Devices remove their own read marks"
  on public.read_marks for delete to authenticated using (device_id = (select auth.uid()));

alter publication supabase_realtime add table public.read_marks;

-- ---------- Fresh round when a book is chosen ----------

-- Stars cleared when a book is chosen are kept here, readable only from the dashboard.
create table public.cleared_stars (
  device_id   uuid not null,
  book_id     uuid not null,
  chosen_book uuid not null,
  cleared_at  timestamptz not null default now()
);
alter table public.cleared_stars enable row level security;
revoke all on public.cleared_stars from anon, authenticated;

-- Choosing a book: the current read moves to Read, the chosen book starts,
-- and every star is cleared so the next round starts fresh. One transaction.
create or replace function public.start_reading(p_book uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from public.books
    where id = p_book and deleted_at is null and status = 'suggested'
  ) then
    raise exception 'NOT_SUGGESTION' using errcode = 'P0001';
  end if;

  update public.books
     set status = 'read', finished_at = now()
   where status = 'reading' and deleted_at is null;

  update public.books
     set status = 'reading', started_at = now(), finished_at = null
   where id = p_book;

  insert into public.cleared_stars (device_id, book_id, chosen_book)
  select device_id, book_id, p_book from public.stars;

  delete from public.stars where true;
end;
$$;

revoke execute on function public.start_reading(uuid) from public, anon;
grant execute on function public.start_reading(uuid) to authenticated;

-- ---------- Start only when nothing is being read ----------

create or replace function public.start_reading(p_book uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.books where status = 'reading' and deleted_at is null) then
    raise exception 'ALREADY_READING' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from public.books
    where id = p_book and deleted_at is null and status = 'suggested'
  ) then
    raise exception 'NOT_SUGGESTION' using errcode = 'P0001';
  end if;

  update public.books
     set status = 'reading', started_at = now(), finished_at = null
   where id = p_book;

  insert into public.cleared_stars (device_id, book_id, chosen_book)
  select device_id, book_id, p_book from public.stars;

  delete from public.stars where true;
end;
$$;

revoke execute on function public.start_reading(uuid) from public, anon;
grant execute on function public.start_reading(uuid) to authenticated;
