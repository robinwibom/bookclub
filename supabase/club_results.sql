-- Top candidates for everyone with a name: each suggestion's points, never who
-- gave them. Same counting as admin_results (only finished lists count, hidden
-- members never count), but no voters and no people list. Applied as the
-- migration club_results.
create or replace function public.club_results()
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  result json;
begin
  if public.current_member() is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  with live as (
    select r.member_id, r.position, r.book_id
    from public.ranks r
    join public.books b on b.id = r.book_id
    join public.members m on m.id = r.member_id
    where b.status = 'suggested' and b.deleted_at is null and not m.hidden
  ), complete as (
    select member_id from live group by member_id
    having count(*) >= least(3, (select count(*) from public.books where status = 'suggested' and deleted_at is null))
  )
  select json_build_object(
    'books', coalesce((
      select json_agg(json_build_object('id', x.id, 'title', x.title, 'author', x.author, 'cover_url', x.cover_url, 'points', x.points)
                      order by x.points desc, x.firsts desc, x.title) from (
        select b.id, b.title, b.author, b.cover_url,
               coalesce(sum(4 - l.position) filter (where l.member_id in (select member_id from complete)), 0) as points,
               count(*) filter (where l.position = 1 and l.member_id in (select member_id from complete)) as firsts
        from public.books b left join live l on l.book_id = b.id
        where b.status = 'suggested' and b.deleted_at is null
        group by b.id, b.title, b.author, b.cover_url
      ) x), '[]'::json)
  ) into result;
  return result;
end;
$$;

revoke execute on function public.club_results() from public, anon;
grant execute on function public.club_results() to authenticated;
