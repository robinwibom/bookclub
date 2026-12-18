-- Your top rated book on Profile now opens its book card, so my_reading_stats() also says which book it is
-- ('favourite' gets an 'id'). The app reads the rest of the book (pages, description, links) from its club's
-- shelf with that id, as every club member may. Nothing else in the answer changes.
--
-- Read-only, like the original (20261214001700_reading-stats.sql). Safe to run before or after the app that calls it:
-- until it has run, the card still opens, with the cover, title and author only.

create or replace function public.my_reading_stats()
 returns json
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  with me as (select public.current_member() as id),
  mine as (   -- my clubs that are switched on
    select cm.club_id, cm.joined_at, c.name
      from public.club_members cm
      join public.clubs c on c.id = cm.club_id and c.suspended_at is null
     where cm.member_id = (select id from me)
  ),
  shelf as (  -- every finished book of those clubs, with my rating if I gave one
    select b.id, b.title, b.author, b.cover_url, b.cover_color, b.pages, b.finished_at, b.added_by,
           m.club_id, m.name as club_name, m.joined_at,
           r.score, coalesce(r.skipped, false) as skipped
      from mine m
      join public.books b on b.club_id = m.club_id and b.status = 'read' and b.deleted_at is null
      left join public.ratings r on r.book_id = b.id and r.member_id = (select id from me)
  ),
  read_by_me as (
    select * from shelf where not skipped and (finished_at is null or finished_at >= joined_at)
  ),
  stars as (select * from shelf where score is not null)
  select case when (select id from me) is null then null else json_build_object(
    'books_read', (select count(*) from read_by_me),
    'pages_read', (select coalesce(sum(pages), 0) from read_by_me),
    'rated', (select count(*) from stars),
    'average', (select round(avg(score), 2) from stars),
    'five_stars', (select count(*) from stars where score = 5),
    'suggestions_read', (select count(*) from shelf where public.owns_book((select id from me), added_by)),
    'favourite', (select json_build_object('id', id, 'title', title, 'author', author, 'cover_url', cover_url,
                                           'cover_color', cover_color, 'score', score, 'club', club_name)
                    from stars where score > 0 order by score desc, finished_at desc nulls last, title limit 1),
    'clubs', coalesce((select json_agg(json_build_object('name', name, 'books', n) order by n desc, name)
                         from (select club_name as name, count(*) as n from read_by_me group by club_id, club_name) t), '[]'::json)
  ) end;
$function$;

revoke all on function public.my_reading_stats() from public, anon, authenticated, service_role;
grant execute on function public.my_reading_stats() to authenticated;
