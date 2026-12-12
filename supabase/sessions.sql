-- ---------- Next meeting ----------
-- Applied as the migration sessions. Builds on roles.sql (is_moderator,
-- log_history) and ranking.sql (members, current_member).
--
-- A session is one meeting of the book being read: when it is, how far to read
-- (pages or chapters), and an optional ask. The ask is either a quote everyone
-- brings, or a task for one named member.
--   readers      see the meetings, add or change their own quote
--   moderators   also plan, change and remove meetings
-- Quotes are for talking about at the meeting, so the coming meeting's quotes
-- stay hidden (you always see your own) until a moderator shows them there.
-- Once the meeting day is over they're open to everyone. Everything goes
-- through the functions below; the tables take no writes from the app.

create table public.sessions (
  id          uuid primary key default gen_random_uuid(),
  book_id     uuid not null references public.books(id) on delete cascade,
  meets_at    timestamptz not null,
  unit        text not null default 'pages' check (unit in ('pages', 'chapters')),
  from_n      int check (from_n is null or from_n >= 1),
  to_n        int not null check (to_n >= 1 and to_n <= 100000),
  ask         text not null default 'none' check (ask in ('none', 'quote', 'task')),
  ask_member  uuid references public.members(id) on delete set null,
  ask_text    text check (ask_text is null or char_length(btrim(ask_text)) between 1 and 80),
  created_by  uuid references public.members(id) on delete set null,
  quotes_shown_at timestamptz,  -- when a moderator showed the quotes
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (from_n is null or from_n <= to_n),
  check (ask = 'task' or (ask_member is null and ask_text is null))
);
create index sessions_book_idx on public.sessions (book_id, meets_at);

create trigger sessions_touch_updated_at
before update on public.sessions
for each row execute function public.touch_updated_at();

create table public.session_quotes (
  session_id  uuid not null references public.sessions(id) on delete cascade,
  member_id   uuid not null references public.members(id) on delete cascade,
  text        text not null check (char_length(btrim(text)) between 1 and 500),
  page        int check (page is null or (page >= 1 and page <= 100000)),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (session_id, member_id)
);

create trigger session_quotes_touch_updated_at
before update on public.session_quotes
for each row execute function public.touch_updated_at();

-- Meetings are readable by everyone (and so reach the app live); quotes only
-- through session_quotes() below.
alter table public.sessions enable row level security;
alter table public.session_quotes enable row level security;
revoke all on public.sessions from anon, authenticated;
revoke all on public.session_quotes from anon, authenticated;
grant select on public.sessions to anon, authenticated;
create policy "Anyone can read meetings" on public.sessions for select to anon, authenticated using (true);

-- ---------- reading ----------

-- A meeting's quotes are open once a moderator has shown them, or once its
-- day is over (the club meets in Sweden, so days end on Stockholm time).
create or replace function public.quotes_open(s public.sessions)
returns boolean language sql stable set search_path = '' as $$
  select s.quotes_shown_at is not null
      or (s.meets_at at time zone 'Europe/Stockholm')::date < (now() at time zone 'Europe/Stockholm')::date;
$$;

-- The meetings of a book, oldest first, with the asked member's name, how many
-- quotes are in and whether one of them is yours. members: everyone with a name.
create or replace function public.book_sessions(p_book uuid)
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'members', (select count(*) from public.members m where not m.hidden),
    'sessions', coalesce((select json_agg(json_build_object(
        'id', s.id, 'meets_at', s.meets_at, 'unit', s.unit, 'from_n', s.from_n, 'to_n', s.to_n,
        'ask', s.ask, 'ask_member', s.ask_member, 'ask_name', am.name, 'ask_text', s.ask_text,
        'quotes', (select count(*) from public.session_quotes q where q.session_id = s.id),
        'quoted_by', coalesce((select json_agg(qm.name order by q.created_at)
            from public.session_quotes q join public.members qm on qm.id = q.member_id
            where q.session_id = s.id), '[]'::json),
        'mine', exists (select 1 from public.session_quotes q
            where q.session_id = s.id and q.member_id = public.current_member()),
        'shown', public.quotes_open(s))
      order by s.meets_at)
      from public.sessions s left join public.members am on am.id = s.ask_member
      where s.book_id = p_book), '[]'::json));
$$;

-- A meeting's quotes, yours first. Until they're open, only your own.
create or replace function public.session_quotes(p_session uuid)
returns json language sql stable security definer set search_path = '' as $$
  select coalesce((select json_agg(json_build_object('name', m.name, 'text', q.text, 'page', q.page,
          'mine', q.member_id = public.current_member())
        order by (q.member_id = public.current_member()) desc, q.created_at)
      from public.session_quotes q
      join public.members m on m.id = q.member_id
      join public.sessions s on s.id = q.session_id
      where q.session_id = p_session
        and (public.quotes_open(s) or q.member_id = public.current_member())), '[]'::json);
$$;

-- Names to give a task to, for the planning form.
create or replace function public.session_members()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_moderator() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  return coalesce((select json_agg(json_build_object('id', m.id, 'name', m.name) order by m.name)
    from public.members m where not m.hidden), '[]'::json);
end;
$$;

-- ---------- planning (moderators) ----------

-- Plan a meeting (p_session null) or change one. Only for the book being read.
create or replace function public.save_session(
  p_session uuid, p_book uuid, p_meets_at timestamptz, p_unit text, p_from int, p_to int,
  p_ask text default 'none', p_ask_member uuid default null, p_ask_text text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  sid uuid;
begin
  if not public.is_moderator() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'reading' and deleted_at is null) then
    raise exception 'NOT_READING' using errcode = 'P0001';
  end if;
  if p_ask = 'task' and (p_ask_member is null or not exists (select 1 from public.members where id = p_ask_member)) then
    raise exception 'NO_MEMBER' using errcode = 'P0001';
  end if;
  if p_ask <> 'task' then p_ask_member := null; p_ask_text := null; end if;
  p_ask_text := nullif(btrim(p_ask_text), '');

  if p_session is null then
    insert into public.sessions (book_id, meets_at, unit, from_n, to_n, ask, ask_member, ask_text, created_by)
    values (p_book, p_meets_at, p_unit, p_from, p_to, p_ask, p_ask_member, p_ask_text, public.current_member())
    returning id into sid;
    perform public.log_history('session_planned', p_book, jsonb_build_object('meets_at', p_meets_at, 'unit', p_unit, 'to', p_to));
  else
    update public.sessions set meets_at = p_meets_at, unit = p_unit, from_n = p_from, to_n = p_to,
      ask = p_ask, ask_member = p_ask_member, ask_text = p_ask_text
     where id = p_session and book_id = p_book
    returning id into sid;
    if sid is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
    -- Quotes only make sense while the ask is a quote.
    if p_ask <> 'quote' then delete from public.session_quotes where session_id = sid; end if;
    perform public.log_history('session_changed', p_book, jsonb_build_object('meets_at', p_meets_at, 'unit', p_unit, 'to', p_to));
  end if;
  return sid;
end;
$$;

create or replace function public.remove_session(p_session uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  s public.sessions;
begin
  if not public.is_moderator() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  delete from public.sessions where id = p_session returning * into s;
  if s.id is not null then
    perform public.log_history('session_removed', s.book_id, jsonb_build_object('meets_at', s.meets_at));
  end if;
end;
$$;

-- ---------- quotes (everyone with a name) ----------

create or replace function public.set_quote(p_session uuid, p_text text, p_page int default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.sessions s join public.books b on b.id = s.book_id
                 where s.id = p_session and s.ask = 'quote' and b.status = 'reading' and b.deleted_at is null) then
    raise exception 'NOT_ASKED' using errcode = 'P0001';
  end if;
  -- Once the quotes are out, they stay as they were read.
  if (select public.quotes_open(s) from public.sessions s where s.id = p_session) then
    raise exception 'QUOTES_SHOWN' using errcode = 'P0001';
  end if;
  insert into public.session_quotes (session_id, member_id, text, page)
  values (p_session, me, btrim(p_text), p_page)
  on conflict (session_id, member_id) do update set text = excluded.text, page = excluded.page;
end;
$$;

-- At the meeting: show everyone's quotes.
create or replace function public.show_quotes(p_session uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  s public.sessions;
begin
  if not public.is_moderator() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.sessions set quotes_shown_at = coalesce(quotes_shown_at, now())
   where id = p_session and ask = 'quote' returning * into s;
  if s.id is not null then
    perform public.log_history('quotes_shown', s.book_id, jsonb_build_object('meets_at', s.meets_at));
  end if;
end;
$$;

create or replace function public.remove_quote(p_session uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.session_quotes where session_id = p_session and member_id = public.current_member();
end;
$$;

revoke execute on function public.book_sessions(uuid), public.session_quotes(uuid), public.session_members(),
  public.save_session(uuid, uuid, timestamptz, text, int, int, text, uuid, text), public.remove_session(uuid),
  public.set_quote(uuid, text, int), public.remove_quote(uuid), public.show_quotes(uuid),
  public.quotes_open(public.sessions) from public, anon;
grant execute on function public.book_sessions(uuid) to anon, authenticated;
grant execute on function public.session_quotes(uuid), public.session_members(),
  public.save_session(uuid, uuid, timestamptz, text, int, int, text, uuid, text), public.remove_session(uuid),
  public.set_quote(uuid, text, int), public.remove_quote(uuid), public.show_quotes(uuid) to authenticated;

-- Meetings reach open pages live, like books.
alter publication supabase_realtime add table public.sessions;
