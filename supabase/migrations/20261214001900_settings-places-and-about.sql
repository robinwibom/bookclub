-- Club settings, second round (builds on 20261214001800_settings-and-search.sql).
--
--   * Suggestions each is 1 to 3, not 1 to 5.
--   * Top 5 can always be chosen. A club whose members times suggestions each is not above 5 simply uses
--     3 places until it grows, and says nothing about it: the choice (clubs.top_n) is kept, and the places
--     in use come from private.club_places(). Nothing is deleted when the places in use go down; the
--     fourth and fifth picks just stop counting until there is room for them again.
--   * Organisers and moderators always see who picked what (club_results), as well as everyone when the
--     club shows people's lists.
--   * A club can have a short "About the club" text (clubs.description, up to 300 characters), shown to
--     people who find it in search and on its invite page.

-- ---------- suggestions each: 1 to 3 ----------

alter table public.clubs drop constraint clubs_max_suggestions_check;
update public.clubs set max_suggestions = 3 where max_suggestions > 3;
alter table public.clubs add constraint clubs_max_suggestions_check check (max_suggestions between 1 and 3);

-- ---------- the club's description ----------

alter table public.clubs add column description text;
alter table public.clubs add constraint clubs_description_check check (description is null or char_length(description) between 1 and 300);

-- Places in a list right now: 5 when the club chose Top 5 and can hold more than 5 open suggestions
-- (members times suggestions each), otherwise 3.
create or replace function private.club_places(p_club uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when c.top_n = 5
               and c.max_suggestions * (select count(*) from public.club_members m where m.club_id = c.id and not m.hidden) > 5
              then 5 else 3 end
  from public.clubs c where c.id = p_club;
$$;

revoke all on function private.club_places(uuid) from public, anon, authenticated, service_role;

-- The club as anyone with its invite code, or its search result, sees it: now with its description.
create or replace function public.club_json(c public.clubs)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object('id', c.id, 'slug', c.slug, 'name', c.name, 'colour', c.colour,
    'badge', c.badge, 'symbol', c.symbol, 'badge_url', c.badge_url, 'banner', c.banner, 'banner_url', c.banner_url,
    'description', c.description,
    'members', (select count(*) from public.club_members m where m.club_id = c.id and not m.hidden),
    'reading', (select json_build_object('title', b.title, 'cover_url', b.cover_url) from public.books b
                where b.club_id = c.id and b.status = 'reading' and b.deleted_at is null),
    'covers', public.banner_covers(c.id));
$$;

-- Members' clubs carry the places in use (`places`) next to the choice (`top_n`).
create or replace function public.my_clubs()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object('account', public.current_member(),
    'profile', (select json_build_object('colour', m.avatar_colour, 'photo', m.avatar_url)
                from public.members m where m.id = public.current_member()),
    'clubs', coalesce((select json_agg(
        (public.club_json(c)::jsonb || jsonb_build_object('name_here', m.display_name, 'role', m.role,
                                                          'suspended', c.suspended_at is not null,
                                                          'max_suggestions', c.max_suggestions,
                                                          'show_suggester', c.show_suggester,
                                                          'show_top3', c.show_top3,
                                                          'top_n', c.top_n,
                                                          'places', private.club_places(c.id),
                                                          'is_public', c.is_public))::json
        order by m.joined_at)
      from public.club_members m join public.clubs c on c.id = m.club_id
      where m.member_id = public.current_member()), '[]'::json));
$$;

-- ---------- saving the settings ----------

-- update_club with the description as well (null leaves it, an empty text clears it). Top 5 is never
-- refused any more; see the top of this file.
drop function public.update_club(uuid, text, text, text, text, text, text, text, integer, boolean, boolean, integer, boolean);

create function public.update_club(
  p_club uuid, p_name text, p_colour text, p_badge text, p_symbol text, p_badge_url text, p_banner text, p_banner_url text,
  p_max_suggestions integer default null, p_show_suggester boolean default null, p_show_top3 boolean default null,
  p_top_n integer default null, p_public boolean default null, p_description text default null)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.clubs;
  k integer;
  t integer;
begin
  if not public.is_organiser(p_club) then return json_build_object('ok', false, 'error', 'NOT_ALLOWED'); end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 40 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  if char_length(btrim(coalesce(p_description, ''))) > 300 then return json_build_object('ok', false, 'error', 'BAD_DESCRIPTION'); end if;
  select * into c from public.clubs where id = p_club;
  k := coalesce(p_max_suggestions, c.max_suggestions);
  t := coalesce(p_top_n, c.top_n);
  if k not between 1 and 3 then return json_build_object('ok', false, 'error', 'BAD_SUGGESTIONS'); end if;
  if t not in (3, 5) then return json_build_object('ok', false, 'error', 'BAD_TOP'); end if;
  update public.clubs
     set name = btrim(p_name), colour = p_colour, badge = p_badge, symbol = p_symbol,
         badge_url = p_badge_url, banner = p_banner, banner_url = p_banner_url,
         max_suggestions = k, top_n = t,
         show_suggester = coalesce(p_show_suggester, show_suggester),
         show_top3 = coalesce(p_show_top3, show_top3),
         is_public = coalesce(p_public, is_public),
         description = case when p_description is null then description else nullif(btrim(p_description), '') end
   where id = p_club;
  perform public.log_history('club_changed', null, '{}'::jsonb, p_club);
  return json_build_object('ok', true);
exception when check_violation then
  return json_build_object('ok', false, 'error', 'BAD_LOOK');
end;
$$;

revoke all on function public.update_club(uuid, text, text, text, text, text, text, text, integer, boolean, boolean, integer, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.update_club(uuid, text, text, text, text, text, text, text, integer, boolean, boolean, integer, boolean, text)
  to authenticated;

-- ---------- the places in use ----------

create or replace function public.set_ranking(p_books uuid[], p_club uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  n int := coalesce(array_length(p_books, 1), 0);
  club uuid := coalesce(p_club, public.book_club(p_books[1]));
  was uuid[];
begin
  if me is null or club is null or not public.is_club_member(club) then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if n > private.club_places(club) then raise exception 'TOO_MANY' using errcode = 'P0001'; end if;
  if n <> (select count(distinct b) from unnest(p_books) b) then raise exception 'DUPLICATE' using errcode = 'P0001'; end if;
  if exists (
    select 1 from unnest(p_books) b
    where not exists (select 1 from public.books k
                      where k.id = b and k.club_id = club and k.status = 'suggested' and k.deleted_at is null)
  ) then raise exception 'NOT_SUGGESTION' using errcode = 'P0001'; end if;
  if exists (
    select 1 from unnest(p_books) b join public.books k on k.id = b where public.owns_book(me, k.added_by)
  ) then raise exception 'OWN_BOOK' using errcode = 'P0001'; end if;
  select coalesce(array_agg(book_id order by position), '{}') into was from public.ranks where member_id = me and club_id = club;
  delete from public.ranks where member_id = me and club_id = club;
  insert into public.ranks (member_id, club_id, position, book_id)
  select me, club, ord, b from unnest(p_books) with ordinality as t(b, ord);
  if was is distinct from coalesce(p_books, '{}') then
    perform public.log_history('top3', null, jsonb_build_object('books',
      coalesce((select jsonb_agg(k.title order by t.ord) from unnest(p_books) with ordinality as t(b, ord)
                join public.books k on k.id = t.b), '[]'::jsonb)), club);
  end if;
end;
$$;

-- Only the places in use count, so the fourth and fifth picks of a club that fell back to 3 are ignored.
create or replace function public.top_candidates_books(p_club uuid, with_voters boolean)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  with cfg as (
    select private.club_places(p_club) as top_n
  ), live as (
    select r.member_id, r.position, r.book_id, cm.display_name as name
    from public.ranks r
    join public.books b on b.id = r.book_id
    join public.club_members cm on cm.club_id = p_club and cm.member_id = r.member_id
    where r.club_id = p_club and b.status = 'suggested' and b.deleted_at is null and not cm.hidden
      and not public.owns_book(r.member_id, b.added_by)
      and r.position <= (select top_n from cfg)
  ), complete as (
    select l.member_id from live l group by l.member_id
    having count(*) >= least((select top_n from cfg), (select count(*) from public.books k
      where k.club_id = p_club and k.status = 'suggested' and k.deleted_at is null and not public.owns_book(l.member_id, k.added_by)))
  ), counted as (
    select l.*, (case l.position when 1 then 10 when 2 then 8 else 5 end) as pts
    from live l where l.member_id in (select member_id from complete)
  ), tally as (
    select b.id, b.title, b.author, b.cover_url,
           coalesce(sum(c.pts), 0) as points,
           count(c.member_id) filter (where c.position = 1) as firsts
    from public.books b left join counted c on c.book_id = b.id
    where b.club_id = p_club and b.status = 'suggested' and b.deleted_at is null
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

create or replace function private.results_full(p_club uuid)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  top int := private.club_places(p_club);
  result json;
begin
  with live as (
    select r.member_id, r.position, r.book_id
    from public.ranks r
    join public.books b on b.id = r.book_id
    join public.club_members cm on cm.club_id = p_club and cm.member_id = r.member_id
    where r.club_id = p_club and b.status = 'suggested' and b.deleted_at is null and not cm.hidden
      and not public.owns_book(r.member_id, b.added_by)
      and r.position <= top
  ), complete as (
    select l.member_id from live l group by l.member_id
    having count(*) >= least(top, (select count(*) from public.books k
      where k.club_id = p_club and k.status = 'suggested' and k.deleted_at is null and not public.owns_book(l.member_id, k.added_by)))
  )
  select json_build_object(
    'books', public.top_candidates_books(p_club, true),
    'people', coalesce((
      select json_agg(p order by p.name) from (
        select cm.member_id as id, cm.display_name as name, m.avatar_colour as colour, m.avatar_url as photo,
               cm.member_id in (select member_id from complete) as complete,
               coalesce((select json_agg(json_build_object('id', b.id, 'title', b.title, 'cover_url', b.cover_url) order by l.position)
                         from live l join public.books b on b.id = l.book_id where l.member_id = cm.member_id), '[]'::json) as ranking
        from public.club_members cm join public.members m on m.id = cm.member_id
        where cm.club_id = p_club and not cm.hidden
      ) p), '[]'::json),
    'needed', least(top, (select count(*) from public.books where club_id = p_club and status = 'suggested' and deleted_at is null)),
    'top', top
  ) into result;
  return result;
end;
$$;

-- Organisers and moderators always get the full result; everyone else only when the club shows people's lists.
create or replace function public.club_results(p_club uuid)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_club_member(p_club) then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if public.is_moderator(p_club) or (select c.show_top3 from public.clubs c where c.id = p_club) then
    return private.results_full(p_club);
  end if;
  return json_build_object('books', public.top_candidates_books(p_club, false), 'top', private.club_places(p_club));
end;
$$;
