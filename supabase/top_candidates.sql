-- Top candidates scoring, applied as the migration top_candidates.
-- A finished list gives its 1st, 2nd and 3rd picks 10, 8 and 5 points, so two
-- people's 3rd picks still beat one person's favourite. Each book's score is its share of the most it could get,
-- 0 to 100 (points / (finished lists x 10) x 100, rounded); a book nobody
-- picked has no score (null). Ties go to the book with more first picks, and
-- books that still tie share a place. Picks of one's own book never count, and
-- a list is finished at three books the member didn't suggest (own_books.sql).
--   admin_results(): the admin account, with who picked what and who is done.
--   club_results():  every member with a name, scores only, never names.

create or replace function public.top_candidates_books(with_voters boolean)
returns json language sql stable security definer set search_path = '' as $$
  with live as (
    select r.member_id, r.position, r.book_id, m.name
    from public.ranks r
    join public.books b on b.id = r.book_id
    join public.members m on m.id = r.member_id
    where b.status = 'suggested' and b.deleted_at is null and not m.hidden
      and not public.owns_book(r.member_id, b.added_by)
  ), complete as (
    select l.member_id from live l group by l.member_id
    having count(*) >= least(3, (select count(*) from public.books k
      where k.status = 'suggested' and k.deleted_at is null and not public.owns_book(l.member_id, k.added_by)))
  ), counted as (
    select l.*, (case l.position when 1 then 10 when 2 then 8 else 5 end) as pts
    from live l where l.member_id in (select member_id from complete)
  ), tally as (
    select b.id, b.title, b.author, b.cover_url,
           coalesce(sum(c.pts), 0) as points,
           count(c.member_id) filter (where c.position = 1) as firsts
    from public.books b left join counted c on c.book_id = b.id
    where b.status = 'suggested' and b.deleted_at is null
    group by b.id, b.title, b.author, b.cover_url
  ), scored as (
    select t.*,
           case when t.points = 0 then null
                else round(t.points * 100.0 / ((select count(*) from complete) * 10))::int end as score,
           rank() over (order by t.points desc, t.firsts desc) as place
    from tally t
  )
  select coalesce(json_agg(
    case when with_voters then json_build_object(
      'id', s.id, 'title', s.title, 'author', s.author, 'cover_url', s.cover_url,
      'points', s.points, 'score', s.score, 'place', s.place, 'firsts', s.firsts,
      'voters', coalesce((select json_agg(json_build_object(
          'name', l.name, 'position', l.position,
          'counted', l.member_id in (select member_id from complete)) order by l.position, l.name)
        from live l where l.book_id = s.id), '[]'::json))
    else json_build_object(
      'id', s.id, 'title', s.title, 'author', s.author, 'cover_url', s.cover_url,
      'score', s.score, 'place', s.place) end
    order by s.place, s.title), '[]'::json)
  from scored s;
$$;
revoke execute on function public.top_candidates_books(boolean) from public, anon, authenticated;

create or replace function public.admin_results()
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  result json;
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN' using errcode = 'P0001'; end if;
  with live as (
    select r.member_id, r.position, r.book_id
    from public.ranks r
    join public.books b on b.id = r.book_id
    join public.members m on m.id = r.member_id
    where b.status = 'suggested' and b.deleted_at is null and not m.hidden
      and not public.owns_book(r.member_id, b.added_by)
  ), complete as (
    select l.member_id from live l group by l.member_id
    having count(*) >= least(3, (select count(*) from public.books k
      where k.status = 'suggested' and k.deleted_at is null and not public.owns_book(l.member_id, k.added_by)))
  )
  select json_build_object(
    'books', public.top_candidates_books(true),
    'people', coalesce((
      select json_agg(p order by p.name) from (
        select m.name,
               m.id in (select member_id from complete) as complete,
               coalesce((select json_agg(json_build_object('id', b.id, 'title', b.title, 'cover_url', b.cover_url) order by l.position)
                         from live l join public.books b on b.id = l.book_id where l.member_id = m.id), '[]'::json) as ranking
        from public.members m
        where not m.hidden
      ) p), '[]'::json),
    'needed', least(3, (select count(*) from public.books where status = 'suggested' and deleted_at is null))
  ) into result;
  return result;
end;
$$;

create or replace function public.club_results()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if public.current_member() is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  return json_build_object('books', public.top_candidates_books(false));
end;
$$;

revoke execute on function public.club_results() from public, anon;
grant execute on function public.club_results() to authenticated;
