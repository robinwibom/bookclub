-- Reading stats for your own Profile: books read, pages read, the stars you gave, your favourite,
-- how many of your suggestions the club read, and the books per club.
--
-- What counts as "a book you read": a book in Read, in a club you are in now, that the club finished
-- after you joined (the same rule as the "What did you think?" prompt, which skips books finished
-- before you joined). Joining a club never adds the books it read earlier. A book you said you
-- didn't read is left out. A club the admin has suspended is left out until it is restored.
-- Leaving a club erases your ratings there and your membership, so its books leave your stats too.
--
-- Stars are your own ratings in those clubs, from 0 to 5 in half steps, and only you can ask for them
-- (ratings are private to the member and the club's organisers).
--
-- Read-only: nothing changes in any table. Safe to run before or after the app that calls it.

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
    'favourite', (select json_build_object('title', title, 'author', author, 'cover_url', cover_url,
                                           'cover_color', cover_color, 'score', score, 'club', club_name)
                    from stars where score > 0 order by score desc, finished_at desc nulls last, title limit 1),
    'clubs', coalesce((select json_agg(json_build_object('name', name, 'books', n) order by n desc, name)
                         from (select club_name as name, count(*) as n from read_by_me group by club_id, club_name) t), '[]'::json)
  ) end;
$function$;

revoke all on function public.my_reading_stats() from public, anon, authenticated, service_role;
grant execute on function public.my_reading_stats() to authenticated;
