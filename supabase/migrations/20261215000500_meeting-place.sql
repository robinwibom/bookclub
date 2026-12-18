-- Where a meeting is: an optional place, typed in by the moderator when planning the meeting ("Sara's flat",
-- "Café Rosa, Storgatan 4"). The meeting screen shows it with a link that opens it in a map, and it goes into
-- the calendar event's location (Add to calendar and the subscription).
--
-- save_session and book_sessions are left as they are, like the meeting pages (20261214000500_meeting-pages.sql):
-- the place is written by set_session_place and read straight from the table. Safe to run before or after the
-- app update: without the column the page just doesn't show or ask for a place.
-- calendar_feed is replaced to carry it; the only change is the `place` line.

alter table public.sessions add column if not exists place text;
alter table public.sessions drop constraint if exists sessions_place_length;
alter table public.sessions add constraint sessions_place_length check (place is null or char_length(place) between 1 and 120);

-- A moderator of the club sets, or with null clears, the place of one meeting.
create or replace function public.set_session_place(p_session uuid, p_place text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.sessions;
  v text := nullif(btrim(coalesce(p_place, '')), '');
begin
  select * into s from public.sessions where id = p_session;
  if s.id is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if not public.is_moderator(public.book_club(s.book_id)) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if v is not null and char_length(v) > 120 then raise exception 'TOO_LONG' using errcode = 'P0001'; end if;
  -- Only a real change touches updated_at, so calendars don't see a new version of a meeting that is the same.
  update public.sessions set place = v, updated_at = now()
   where id = p_session and place is distinct from v;
end;
$$;

revoke all on function public.set_session_place(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.set_session_place(uuid, text) to authenticated;
grant select (place) on table public.sessions to authenticated;

-- The subscribed calendar, with each meeting's place. Same as 20261215000100_calendar-feed-tasks.sql otherwise.
create or replace function public.calendar_feed(p_token text)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid;
begin
  if p_token is null or char_length(p_token) <> 48 then return null; end if;
  select member_id into me from private.calendar_links where token = p_token;
  if me is null then return null; end if;
  return coalesce((
    select json_agg(json_build_object(
        'id', s.id, 'book_id', b.id, 'book', b.title, 'club', c.name, 'slug', c.slug,
        'meets_at', s.meets_at, 'unit', s.unit, 'from_n', s.from_n, 'to_n', s.to_n,
        'ask', s.ask, 'place', s.place,
        'tasks', coalesce((select json_agg(json_build_object('text', t.text) order by t.position, t.created_at)
                             from public.session_tasks t where t.session_id = s.id and t.text is not null), '[]'::json),
        'updated_at', s.updated_at)
      order by b.id, s.meets_at, s.id)
    from public.club_members cm
    join public.clubs c on c.id = cm.club_id and c.suspended_at is null
    join public.books b on b.club_id = c.id and b.deleted_at is null and b.status in ('reading', 'read')
    join public.sessions s on s.book_id = b.id
    where cm.member_id = me), '[]'::json);
end;
$$;
