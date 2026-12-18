-- Calendar subscription: tell the app whether the person's calendar is actually following the feed.
-- A calendar app checks the link on its own, so the feed notes when it was last asked for
-- (private.calendar_links.last_fetched_at). calendar_subscribed() answers true when that was in the
-- last 3 days (Apple asks every hour, Google about once a day), so the meeting screen can say
-- "Subscribed" instead of offering the one-off Add to calendar file. A new link starts over: the
-- old calendar no longer follows, so the answer is false until the new link is asked for.
--
-- Run after 20261215000500_meeting-place.sql: calendar_feed here carries each meeting's place too, so running this
-- file never takes the place out of the feed.

alter table private.calendar_links add column if not exists last_fetched_at timestamp with time zone;

-- Same as before, plus the note of the visit. No longer stable, as it now writes (at most once a minute per link).
create or replace function public.calendar_feed(p_token text)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me uuid;
begin
  if p_token is null or char_length(p_token) <> 48 then return null; end if;
  select member_id into me from private.calendar_links where token = p_token;
  if me is null then return null; end if;
  update private.calendar_links set last_fetched_at = now()
    where member_id = me and (last_fetched_at is null or last_fetched_at < now() - interval '1 minute');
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

create or replace function public.calendar_subscribed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select last_fetched_at > now() - interval '3 days'
    from private.calendar_links where member_id = public.current_member()), false);
$$;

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
  return t;
end;
$$;

revoke all on function public.calendar_feed(text) from public, anon, authenticated, service_role;
grant execute on function public.calendar_feed(text) to anon, authenticated;
revoke all on function public.calendar_subscribed() from public, anon, authenticated, service_role;
grant execute on function public.calendar_subscribed() to authenticated;
revoke all on function public.reset_calendar_link() from public, anon, authenticated, service_role;
grant execute on function public.reset_calendar_link() to authenticated;
