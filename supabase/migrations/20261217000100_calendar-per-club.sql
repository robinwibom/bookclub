-- Calendar subscription for one club. Inside a club, "Subscribe" gives a link for that club's meetings
-- only; there is no all-clubs link any more (an old one keeps working). It is the same private token with the club's slug on
-- the end (.../calendar/<token>/<slug>.ics), so nobody gets a second secret to look after, and a new
-- link (reset_calendar_link) stops both kinds at once.
--
-- calendar_feed(p_token, p_club) narrows to that club (a club the owner is not in gives an empty
-- calendar). A visit to a club's link is noted per club in private.calendar_club_fetches, so the meeting
-- screen can say "Subscribed" for that club; a visit to the all-clubs link is noted as before.
-- club_calendar_subscribed(p_club) answers true when that club's link was asked for in the last 3 days.
--
-- Run after 20261215000500_meeting-place.sql. The calendar function must be deployed again
-- (supabase functions deploy calendar --no-verify-jwt); until then the old function keeps serving the
-- all-clubs link, because calendar_feed still answers a call with only the token.

create table if not exists private.calendar_club_fetches (
  member_id uuid not null references public.members(id) on delete cascade,
  club_id uuid not null references public.clubs(id) on delete cascade,
  last_fetched_at timestamp with time zone not null default now(),
  primary key (member_id, club_id)
);
alter table private.calendar_club_fetches enable row level security;

drop function if exists public.calendar_feed(text);
create or replace function public.calendar_feed(p_token text, p_club text default null)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me uuid;
  cid uuid;
begin
  if p_token is null or char_length(p_token) <> 48 then return null; end if;
  select member_id into me from private.calendar_links where token = p_token;
  if me is null then return null; end if;
  if p_club is null then
    update private.calendar_links set last_fetched_at = now()
      where member_id = me and (last_fetched_at is null or last_fetched_at < now() - interval '1 minute');
  else
    select c.id into cid from public.clubs c join public.club_members cm on cm.club_id = c.id and cm.member_id = me
      where c.slug = p_club and c.suspended_at is null;
    if cid is not null then
      insert into private.calendar_club_fetches (member_id, club_id) values (me, cid)
        on conflict (member_id, club_id) do update set last_fetched_at = now()
        where private.calendar_club_fetches.last_fetched_at < now() - interval '1 minute';
    end if;
  end if;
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
    where cm.member_id = me and (p_club is null or c.slug = p_club)), '[]'::json);
end;
$$;

create or replace function public.club_calendar_subscribed(p_club text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select f.last_fetched_at > now() - interval '3 days'
    from private.calendar_club_fetches f join public.clubs c on c.id = f.club_id
    where f.member_id = public.current_member() and c.slug = p_club), false)
    -- an all-clubs link made before this file (still working) covers every club too
    or coalesce((select l.last_fetched_at > now() - interval '3 days'
      from private.calendar_links l where l.member_id = public.current_member()), false);
$$;

-- A new link starts over for the club links too: the old calendars no longer follow.
create or replace function public.reset_calendar_link()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  t text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  if me is null then return null; end if;
  insert into private.calendar_links (member_id, token) values (me, t)
    on conflict (member_id) do update set token = excluded.token, created_at = now(), last_fetched_at = null;
  delete from private.calendar_club_fetches where member_id = me;
  return t;
end;
$$;

revoke all on function public.calendar_feed(text, text) from public, anon, authenticated, service_role;
grant execute on function public.calendar_feed(text, text) to anon, authenticated;
revoke all on function public.club_calendar_subscribed(text) from public, anon, authenticated, service_role;
grant execute on function public.club_calendar_subscribed(text) to authenticated;
revoke all on function public.reset_calendar_link() from public, anon, authenticated, service_role;
grant execute on function public.reset_calendar_link() to authenticated;
