-- ---------- Ratings for read books ----------
-- Members rate books on the Read shelf from 0 to 5 in half steps. Everyone
-- sees each book's average and how many rated; who gave what is readable only
-- by the member and the admin, like rankings. "I didn't read it" is stored as
-- a skipped row so the rating prompt stops on every device.
-- Applied as the migration book_ratings. Builds on ranking.sql (members).

create table public.ratings (
  member_id  uuid not null references public.members(id) on delete cascade,
  book_id    uuid not null references public.books(id) on delete cascade,
  score      numeric(2,1) check (score between 0 and 5 and score * 2 = trunc(score * 2)),
  skipped    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (member_id, book_id),
  check ((score is null) = skipped)
);
create index ratings_book_id_idx on public.ratings (book_id);

alter table public.ratings enable row level security;
revoke all on public.ratings from anon, authenticated;
grant select on public.ratings to authenticated;
create policy "Members read their own ratings, the admin reads all"
  on public.ratings for select to authenticated
  using (member_id = (select public.current_member()) or (select public.is_admin()));

-- The outside rating, from Hardcover. Filled in by the hardcover-rating Edge
-- Function when a book moves to Read; anyone can correct it in the book form.
alter table public.books
  add column hc_rating numeric(3,2) check (hc_rating is null or hc_rating between 0 and 5),
  add column hc_ratings_count int check (hc_ratings_count is null or hc_ratings_count >= 0),
  add column hc_url text check (hc_url is null or (hc_url ~ '^https://hardcover\.app/' and char_length(hc_url) <= 500));
grant update (hc_rating, hc_ratings_count, hc_url) on public.books to authenticated;

-- Rate a read book, or take a rating back with null.
create or replace function public.set_rating(p_book uuid, p_score numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'read' and deleted_at is null) then
    raise exception 'NOT_READ' using errcode = 'P0001';
  end if;
  if p_score is null then
    delete from public.ratings where member_id = me and book_id = p_book;
    return;
  end if;
  if p_score < 0 or p_score > 5 or p_score * 2 <> trunc(p_score * 2) then
    raise exception 'BAD_SCORE' using errcode = 'P0001';
  end if;
  insert into public.ratings (member_id, book_id, score, skipped)
  values (me, p_book, p_score, false)
  on conflict (member_id, book_id) do update set score = excluded.score, skipped = false, updated_at = now();
end;
$$;

-- "I didn't read it": no score, and no more prompts for this book.
create or replace function public.skip_rating(p_book uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'read' and deleted_at is null) then
    raise exception 'NOT_READ' using errcode = 'P0001';
  end if;
  insert into public.ratings (member_id, book_id, score, skipped)
  values (me, p_book, null, true)
  on conflict (member_id, book_id) do update set score = null, skipped = true, updated_at = now();
end;
$$;

-- Each book's club average and how many rated, for everyone. Hidden members
-- (the helper admin account) don't count.
create or replace function public.book_scores()
returns table (book_id uuid, average numeric, ratings int)
language sql stable security definer set search_path = '' as $$
  select r.book_id, round(avg(r.score), 2), count(*)::int
  from public.ratings r
  join public.members m on m.id = r.member_id
  where r.score is not null and not m.hidden
  group by r.book_id;
$$;

revoke execute on function public.set_rating(uuid, numeric), public.skip_rating(uuid) from public, anon;
grant execute on function public.set_rating(uuid, numeric), public.skip_rating(uuid) to authenticated;
revoke execute on function public.book_scores() from public;
grant execute on function public.book_scores() to anon, authenticated;

alter publication supabase_realtime add table public.ratings;
