-- Meeting items: a meeting can have several tasks, each for one member or for everyone, next to
-- the optional "everyone brings a quote". And finishing a book can cancel the meetings still ahead.
--
-- Until now a meeting had one ask: nothing, a quote, or one task for one member (sessions.ask,
-- ask_member, ask_text). Tasks move to their own table. sessions.ask is now 'none' or 'quote', and
-- ask_member and ask_text stay empty (the columns are left in place).
--
-- Run this before the app update goes live: the update reads `tasks` from book_sessions and calls
-- save_session and finish_reading with the new arguments.

-- ---------- the tasks ----------

create table public.session_tasks (
  id uuid default gen_random_uuid() not null,
  session_id uuid not null,
  member_id uuid,                     -- null: the task is for everyone
  text text,
  position integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint session_tasks_pkey primary key (id),
  constraint session_tasks_session_id_fkey foreign key (session_id) references public.sessions(id) on delete cascade,
  constraint session_tasks_member_id_fkey foreign key (member_id) references public.members(id) on delete cascade,
  constraint session_tasks_text_check check (text is null or char_length(btrim(text)) between 1 and 80),
  -- A task for one person can be left without words ("you have a task"); one for everyone cannot.
  constraint session_tasks_everyone_check check (member_id is not null or text is not null)
);
create index session_tasks_session_idx on public.session_tasks (session_id, position);

-- Read through book_sessions only, like the quotes and the answers.
alter table public.session_tasks enable row level security;
revoke all on table public.session_tasks from public, anon, authenticated, service_role;
grant references, trigger, truncate on table public.session_tasks to service_role;

-- The one task each meeting could have becomes a row here.
insert into public.session_tasks (session_id, member_id, text)
select id, ask_member, ask_text from public.sessions where ask = 'task' and ask_member is not null;

alter table public.sessions drop constraint sessions_ask_check;
alter table public.sessions drop constraint sessions_check1;
update public.sessions set ask = 'none', ask_member = null, ask_text = null where ask = 'task';
alter table public.sessions add constraint sessions_ask_check check (ask = any (array['none'::text, 'quote'::text]));
alter table public.sessions add constraint sessions_check1 check (ask_member is null and ask_text is null);

-- Someone who leaves a club, or is removed from it, takes their tasks there with them. Tasks for
-- everyone stay. (Deleting the account is covered by the foreign key.)
create or replace function private.drop_tasks_of_leaver()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.session_tasks t using public.sessions s, public.books b
   where t.session_id = s.id and b.id = s.book_id and b.club_id = old.club_id and t.member_id = old.member_id;
  return old;
end;
$$;
revoke all on function private.drop_tasks_of_leaver() from public, anon, authenticated, service_role;

create trigger club_members_drop_tasks after delete on public.club_members
  for each row execute function private.drop_tasks_of_leaver();

-- ---------- reading ----------

-- Same as before (including `updated_at`, which the calendar file uses), with `tasks` in place of ask_member,
-- ask_name and ask_text.
create or replace function public.book_sessions(p_book uuid)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.is_club_member(public.book_club(p_book)) then json_build_object(
    'members', (select count(*) from public.club_members m where m.club_id = public.book_club(p_book) and not m.hidden),
    'sessions', coalesce((select json_agg(json_build_object(
        'id', s.id, 'meets_at', s.meets_at, 'unit', s.unit, 'from_n', s.from_n, 'to_n', s.to_n,
        'updated_at', s.updated_at,
        'ask', s.ask,
        'tasks', coalesce((select json_agg(json_build_object(
            'id', t.id, 'member_id', t.member_id, 'name', public.name_in(b.club_id, t.member_id), 'text', t.text)
            order by t.position, t.created_at)
          from public.session_tasks t where t.session_id = s.id), '[]'::json),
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
$$;

-- ---------- planning ----------

-- p_quote: everyone brings a quote. p_tasks: up to 8 of {"member": <id or null for everyone>, "text": "..."},
-- in the order they should be shown. The tasks sent replace the ones the meeting had.
drop function public.save_session(uuid, uuid, timestamp with time zone, text, integer, integer, text, uuid, text);

create function public.save_session(
  p_session uuid, p_book uuid, p_meets_at timestamp with time zone, p_unit text, p_from integer, p_to integer,
  p_quote boolean default false, p_tasks jsonb default '[]'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  sid uuid;
  club uuid := public.book_club(p_book);
  t record;
  who uuid;
  words text;
begin
  if not public.is_moderator(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'reading' and deleted_at is null) then
    raise exception 'NOT_READING' using errcode = 'P0001';
  end if;
  p_tasks := coalesce(p_tasks, '[]'::jsonb);
  if jsonb_typeof(p_tasks) <> 'array' or jsonb_array_length(p_tasks) > 8 then
    raise exception 'BAD_TASKS' using errcode = 'P0001';
  end if;
  for t in select value from jsonb_array_elements(p_tasks) loop
    who := nullif(t.value->>'member', '')::uuid;
    words := nullif(btrim(t.value->>'text'), '');
    if who is null and words is null then raise exception 'BAD_TASKS' using errcode = 'P0001'; end if;
    if who is not null and not exists (select 1 from public.club_members where club_id = club and member_id = who) then
      raise exception 'NO_MEMBER' using errcode = 'P0001';
    end if;
  end loop;

  if p_session is null then
    insert into public.sessions (book_id, meets_at, unit, from_n, to_n, ask, created_by)
    values (p_book, p_meets_at, p_unit, p_from, p_to, case when p_quote then 'quote' else 'none' end, public.current_member())
    returning id into sid;
    perform public.log_history('session_planned', p_book, jsonb_build_object('meets_at', p_meets_at, 'unit', p_unit, 'to', p_to));
  else
    update public.sessions set meets_at = p_meets_at, unit = p_unit, from_n = p_from, to_n = p_to,
      ask = case when p_quote then 'quote' else 'none' end
     where id = p_session and book_id = p_book
    returning id into sid;
    if sid is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
    if not p_quote then delete from public.session_quotes where session_id = sid; end if;
    perform public.log_history('session_changed', p_book, jsonb_build_object('meets_at', p_meets_at, 'unit', p_unit, 'to', p_to));
  end if;

  delete from public.session_tasks where session_id = sid;
  insert into public.session_tasks (session_id, member_id, text, position)
  select sid, nullif(e.value->>'member', '')::uuid, nullif(btrim(e.value->>'text'), ''), (e.ord - 1)::integer
    from jsonb_array_elements(p_tasks) with ordinality as e(value, ord);
  return sid;
end;
$$;

revoke all on function public.save_session(uuid, uuid, timestamp with time zone, text, integer, integer, boolean, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_session(uuid, uuid, timestamp with time zone, text, integer, integer, boolean, jsonb) to authenticated;

-- ---------- finishing ----------

-- p_cancel_meetings: also remove the book's meetings that haven't started yet (with their quotes and
-- answers). The app asks first. Meetings that already began, today's included, stay as the record.
drop function public.finish_reading(uuid);

create function public.finish_reading(p_book uuid, p_cancel_meetings boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  gone record;
begin
  if not public.is_moderator(public.book_club(p_book)) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.books set status = 'read', finished_at = now()
   where id = p_book and status = 'reading' and deleted_at is null;
  if found and p_cancel_meetings then
    for gone in delete from public.sessions where book_id = p_book and meets_at > now() returning meets_at loop
      perform public.log_history('session_removed', p_book, jsonb_build_object('meets_at', gone.meets_at));
    end loop;
  end if;
end;
$$;

revoke all on function public.finish_reading(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.finish_reading(uuid, boolean) to authenticated;
