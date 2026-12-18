-- Calendar subscription: a private link per person that serves every meeting of every club they are
-- in as a calendar feed. Their calendar app checks it on its own, so a changed time or a cancelled
-- meeting reaches it without the person doing anything.
--
-- The link holds a random token. It is kept in the private schema (which the API cannot reach) and
-- handed out only to its owner by my_calendar_link(). reset_calendar_link() makes a new one and the
-- old link stops working. calendar_feed() is what the `calendar` Edge Function calls: whoever
-- holds the token sees what its owner sees in the meeting list, and nothing else.

create table if not exists private.calendar_links (
  member_id uuid not null,
  token text not null,
  created_at timestamp with time zone default now() not null,
  constraint calendar_links_pkey primary key (member_id),
  constraint calendar_links_token_key unique (token),
  constraint calendar_links_member_id_fkey foreign key (member_id) references public.members(id) on delete cascade
);
alter table private.calendar_links enable row level security;

-- Your own link. Made the first time it is asked for.
create or replace function public.my_calendar_link()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  t text;
begin
  if me is null then return null; end if;
  select token into t from private.calendar_links where member_id = me;
  if t is null then
    insert into private.calendar_links (member_id, token)
      values (me, encode(extensions.gen_random_bytes(24), 'hex'))
      on conflict (member_id) do nothing;
    select token into t from private.calendar_links where member_id = me;
  end if;
  return t;
end;
$$;

-- A new link. The old one stops working at once.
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
    on conflict (member_id) do update set token = excluded.token, created_at = now();
  return t;
end;
$$;

-- The meetings behind a link: every meeting of the books being read or read, in the clubs the link's
-- owner is in now (a suspended club's are left out). null when the token is not known. The caller is
-- the Edge Function and has no sign-in, so this takes the place of the usual membership checks.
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
        'ask', s.ask, 'ask_text', s.ask_text, 'updated_at', s.updated_at)
      order by b.id, s.meets_at, s.id)
    from public.club_members cm
    join public.clubs c on c.id = cm.club_id and c.suspended_at is null
    join public.books b on b.club_id = c.id and b.deleted_at is null and b.status in ('reading', 'read')
    join public.sessions s on s.book_id = b.id
    where cm.member_id = me), '[]'::json);
end;
$$;

revoke all on function public.my_calendar_link() from public, anon, authenticated, service_role;
grant execute on function public.my_calendar_link() to authenticated;
revoke all on function public.reset_calendar_link() from public, anon, authenticated, service_role;
grant execute on function public.reset_calendar_link() to authenticated;
revoke all on function public.calendar_feed(text) from public, anon, authenticated, service_role;
grant execute on function public.calendar_feed(text) to anon, authenticated;

-- The meeting list also tells the app when each meeting last changed. The downloaded calendar file
-- uses it, so a calendar sees a changed meeting as newer than the one it already holds.
create or replace function public.book_sessions(p_book uuid)
returns json
language sql
stable
security definer
set search_path = ''
as $function$
  select case when public.is_club_member(public.book_club(p_book)) then json_build_object(
    'members', (select count(*) from public.club_members m where m.club_id = public.book_club(p_book) and not m.hidden),
    'sessions', coalesce((select json_agg(json_build_object(
        'id', s.id, 'meets_at', s.meets_at, 'unit', s.unit, 'from_n', s.from_n, 'to_n', s.to_n,
        'updated_at', s.updated_at,
        'ask', s.ask, 'ask_member', s.ask_member, 'ask_name', public.name_in(b.club_id, s.ask_member), 'ask_text', s.ask_text,
        'quotes', (select count(*) from public.session_quotes q where q.session_id = s.id),
        'quoted_by', coalesce((select json_agg(public.name_in(b.club_id, q.member_id) order by q.created_at)
            from public.session_quotes q where q.session_id = s.id), '[]'::json),
        'mine', exists (select 1 from public.session_quotes q
            where q.session_id = s.id and q.member_id = public.current_member()),
        'shown', public.quotes_open(s),
        'going', (select count(*) from public.session_rsvps r where r.session_id = s.id and r.going),
        'cant', (select count(*) from public.session_rsvps r where r.session_id = s.id and not r.going),
        'rsvp', (select r.going from public.session_rsvps r
            where r.session_id = s.id and r.member_id = public.current_member()))
      order by s.meets_at)
      from public.sessions s join public.books b on b.id = s.book_id
      where s.book_id = p_book), '[]'::json)) end;
$function$;
