-- Club settings, and finding a club.
--
-- Each club gets five settings that its organisers change under Club settings:
--   max_suggestions  how many open suggestions one person can have (1 to 5, default 1). Replaces the
--                    fixed one-each rule of 20261214000900_one-suggestion-each.sql, with the same error.
--   show_suggester   whether a suggestion shows the name of who suggested it (default: no, as before).
--   show_top3        whether everyone sees who put what in their top list (default: no, as before; the
--                    organisers always do).
--   top_n            3 or 5 places in each person's list (default 3). Places 1 and 2 score 10 and 8, and
--                    every place from the third on scores 5. Top 5 is only allowed when the club can hold
--                    more than 5 open suggestions: members times max_suggestions.
--   is_public        whether the club shows up in search (default: no, so every club that exists is
--                    private, and so is every new one). Private clubs open only with their invite link.
--
-- Run it before the app update goes live: the app reads the five settings from my_clubs().

-- ---------- the settings ----------

alter table public.clubs
  add column max_suggestions smallint not null default 1,
  add column show_suggester boolean not null default false,
  add column show_top3 boolean not null default false,
  add column top_n smallint not null default 3,
  add column is_public boolean not null default false;

alter table public.clubs
  add constraint clubs_max_suggestions_check check (max_suggestions between 1 and 5),
  add constraint clubs_top_n_check check (top_n in (3, 5));

-- A list can now hold five places.
alter table public.ranks drop constraint ranks_position_check;
alter table public.ranks add constraint ranks_position_check check ("position" >= 1 and "position" <= 5);

-- ---------- what the app reads ----------

-- Your clubs now carry their settings. Only members get them (club_preview, which anyone with an
-- invite code can call, does not).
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
                                                          'is_public', c.is_public))::json
        order by m.joined_at)
      from public.club_members m join public.clubs c on c.id = m.club_id
      where m.member_id = public.current_member()), '[]'::json));
$$;

-- Who suggested what, for the clubs that show it. A club that doesn't gets nothing back.
create or replace function public.suggesters(p_club uuid)
returns table (book_id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select b.id, cm.display_name
  from public.books b
  join public.clubs c on c.id = b.club_id
  join public.member_devices d on d.user_id = b.added_by
  join public.club_members cm on cm.club_id = b.club_id and cm.member_id = d.member_id and not cm.hidden
  where b.club_id = p_club and b.status = 'suggested' and b.deleted_at is null
    and c.show_suggester and public.is_club_member(p_club);
$$;

revoke all on function public.suggesters(uuid) from public, anon, authenticated, service_role;
grant execute on function public.suggesters(uuid) to authenticated;

-- ---------- saving them ----------

-- update_club takes the five settings too. A null leaves one as it is, so the app from before this file,
-- which sends the first eight, still works. Only organisers can call it.
drop function public.update_club(uuid, text, text, text, text, text, text, text);

create function public.update_club(
  p_club uuid, p_name text, p_colour text, p_badge text, p_symbol text, p_badge_url text, p_banner text, p_banner_url text,
  p_max_suggestions integer default null, p_show_suggester boolean default null, p_show_top3 boolean default null,
  p_top_n integer default null, p_public boolean default null)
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
  select * into c from public.clubs where id = p_club;
  k := coalesce(p_max_suggestions, c.max_suggestions);
  t := coalesce(p_top_n, c.top_n);
  if k not between 1 and 5 then return json_build_object('ok', false, 'error', 'BAD_SUGGESTIONS'); end if;
  if t not in (3, 5) then return json_build_object('ok', false, 'error', 'BAD_TOP'); end if;
  -- Top 5 only where there can be more than 5 open suggestions. A club that already has it keeps it
  -- when people leave; it is checked when it is turned on or the suggestions per person go down.
  if t = 5 and (t <> c.top_n or k < c.max_suggestions)
     and k * (select count(*) from public.club_members m where m.club_id = p_club and not m.hidden) <= 5 then
    return json_build_object('ok', false, 'error', 'TOP5_NEEDS_ROOM');
  end if;
  update public.clubs
     set name = btrim(p_name), colour = p_colour, badge = p_badge, symbol = p_symbol,
         badge_url = p_badge_url, banner = p_banner, banner_url = p_banner_url,
         max_suggestions = k, top_n = t,
         show_suggester = coalesce(p_show_suggester, show_suggester),
         show_top3 = coalesce(p_show_top3, show_top3),
         is_public = coalesce(p_public, is_public)
   where id = p_club;
  -- Going from five places to three drops the fourth and fifth of every list.
  if t < c.top_n then delete from public.ranks where club_id = p_club and position > t; end if;
  perform public.log_history('club_changed', null, '{}'::jsonb, p_club);
  return json_build_object('ok', true);
exception when check_violation then
  return json_build_object('ok', false, 'error', 'BAD_LOOK');
end;
$$;

revoke all on function public.update_club(uuid, text, text, text, text, text, text, text, integer, boolean, boolean, integer, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.update_club(uuid, text, text, text, text, text, text, text, integer, boolean, boolean, integer, boolean)
  to authenticated;

-- ---------- suggestions each ----------

-- The one-each rule, with the club's own number. Still a rule on adding only: a book moved back to the
-- suggestions is not blocked, and people who already have more than the number keep them. The error is
-- still ALREADY_SUGGESTED, which the app turns into a short message.
create or replace function public.books_suggestion_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid;
  most integer;
begin
  if new.status is distinct from 'suggested' or new.deleted_at is not null then return new; end if;
  select d.member_id into me from public.member_devices d where d.user_id = new.added_by;
  if me is null then return new; end if;
  select c.max_suggestions into most from public.clubs c where c.id = new.club_id;
  if (select count(*) from public.books b
       where b.club_id = new.club_id and b.status = 'suggested' and b.deleted_at is null
         and public.owns_book(me, b.added_by)) >= coalesce(most, 1) then
    raise exception 'ALREADY_SUGGESTED' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.books_suggestion_limit() from public, anon, authenticated, service_role;

drop trigger if exists books_one_suggestion_each on public.books;
drop function if exists public.books_one_suggestion_each();
drop trigger if exists books_suggestion_limit on public.books;
create trigger books_suggestion_limit
  before insert on public.books
  for each row execute function public.books_suggestion_limit();

-- ---------- top 3 or top 5 ----------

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
  if n > (select c.top_n from public.clubs c where c.id = club) then raise exception 'TOO_MANY' using errcode = 'P0001'; end if;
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

-- The tally. A list counts once it is full: top_n books, or every suggestion that isn't the person's own
-- when there are fewer. Places 1 and 2 are worth 10 and 8; places 3, 4 and 5 are worth 5 each.
create or replace function public.top_candidates_books(p_club uuid, with_voters boolean)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  with cfg as (
    select c.top_n from public.clubs c where c.id = p_club
  ), live as (
    select r.member_id, r.position, r.book_id, cm.display_name as name
    from public.ranks r
    join public.books b on b.id = r.book_id
    join public.club_members cm on cm.club_id = p_club and cm.member_id = r.member_id
    where r.club_id = p_club and b.status = 'suggested' and b.deleted_at is null and not cm.hidden
      and not public.owns_book(r.member_id, b.added_by)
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

-- ---------- who sees who put what where ----------

-- The full result: the books with who picked each, and the people with their lists. What the
-- organisers always get, and what everyone gets when the club shows people's lists.
create or replace function private.results_full(p_club uuid)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  top int := (select c.top_n from public.clubs c where c.id = p_club);
  result json;
begin
  with live as (
    select r.member_id, r.position, r.book_id
    from public.ranks r
    join public.books b on b.id = r.book_id
    join public.club_members cm on cm.club_id = p_club and cm.member_id = r.member_id
    where r.club_id = p_club and b.status = 'suggested' and b.deleted_at is null and not cm.hidden
      and not public.owns_book(r.member_id, b.added_by)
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

revoke all on function private.results_full(uuid) from public, anon, authenticated, service_role;

create or replace function public.organiser_results(p_club uuid)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ADMIN' using errcode = 'P0001'; end if;
  return private.results_full(p_club);
end;
$$;

-- Members get the scores; when the club shows people's lists they get the full result, too.
create or replace function public.club_results(p_club uuid)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_club_member(p_club) then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if (select c.show_top3 from public.clubs c where c.id = p_club) then
    return private.results_full(p_club);
  end if;
  return json_build_object('books', public.top_candidates_books(p_club, false),
                           'top', (select c.top_n from public.clubs c where c.id = p_club));
end;
$$;

-- ---------- finding a club ----------

-- Public clubs, newest and biggest first when nothing is typed, otherwise the ones whose name has the
-- typed words in it. Each comes with its invite code, which opens the same invite page as a link would:
-- a public club is one anyone may join. Private and suspended clubs never show up. Twenty at most, and
-- 60 searches per 10 minutes per phone.
create or replace function public.search_clubs(p_query text default '')
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  q text := left(btrim(coalesce(p_query, '')), 40);
  pattern text := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  if auth.uid() is null then return '[]'::json; end if;
  if private.rate_blocked('club_search', 60, interval '10 minutes') then
    raise exception 'RATE_LIMITED' using errcode = 'P0001';
  end if;
  perform private.rate_hit('club_search');
  return coalesce((
    select json_agg((public.club_json(f.c)::jsonb || jsonb_build_object('code', (f.c).invite_code, 'member', f.mine))::json
                    order by f.n desc, (f.c).name)
    from (
      select c, (select count(*) from public.club_members m where m.club_id = c.id and not m.hidden) as n,
             public.is_club_member(c.id) as mine
      from public.clubs c
      where c.is_public and c.suspended_at is null
        and (q = '' or c.name ilike pattern)
      order by 2 desc, c.name
      limit 20
    ) f), '[]'::json);
end;
$$;

revoke all on function public.search_clubs(text) from public, anon, authenticated, service_role;
grant execute on function public.search_clubs(text) to authenticated;
