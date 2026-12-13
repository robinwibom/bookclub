-- ---------- Can you come? ----------
-- Applied as the migration rsvp. Builds on sessions.sql (sessions,
-- book_sessions) and ranking.sql (members, current_member).
--
-- Each coming meeting asks every member with a name: going, or can't make it.
-- Everyone sees how many said each, never who. The app gets counts and your
-- own answer from book_sessions(); nobody reads this table directly, so no
-- name can leak from it. Answering again changes the answer; clearing it
-- (null) takes it back.

create table public.session_rsvps (
  session_id  uuid not null references public.sessions(id) on delete cascade,
  member_id   uuid not null references public.members(id) on delete cascade,
  going       boolean not null,
  updated_at  timestamptz not null default now(),
  primary key (session_id, member_id)
);

create trigger session_rsvps_touch_updated_at
before update on public.session_rsvps
for each row execute function public.touch_updated_at();

alter table public.session_rsvps enable row level security;
revoke all on public.session_rsvps from anon, authenticated;

-- Answer for one meeting of the book being read, until its day is over (the
-- club meets in Sweden, so days end on Stockholm time, as in quotes_open).
create or replace function public.set_rsvp(p_session uuid, p_going boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.sessions s join public.books b on b.id = s.book_id
                 where s.id = p_session and b.status = 'reading' and b.deleted_at is null
                   and (s.meets_at at time zone 'Europe/Stockholm')::date >= (now() at time zone 'Europe/Stockholm')::date) then
    raise exception 'NOT_OPEN' using errcode = 'P0001';
  end if;
  if p_going is null then
    delete from public.session_rsvps where session_id = p_session and member_id = me;
  else
    insert into public.session_rsvps (session_id, member_id, going)
    values (p_session, me, p_going)
    on conflict (session_id, member_id) do update set going = excluded.going;
  end if;
  -- Touch the meeting so the live subscription on sessions refreshes everyone's counts.
  update public.sessions set updated_at = now() where id = p_session;
end;
$$;

revoke execute on function public.set_rsvp(uuid, boolean) from public, anon;
grant execute on function public.set_rsvp(uuid, boolean) to authenticated;

-- book_sessions as in sessions.sql, plus per meeting: how many are going, how
-- many can't make it, and your own answer (true, false or null). Counts only.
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
        'shown', public.quotes_open(s),
        'going', (select count(*) from public.session_rsvps r where r.session_id = s.id and r.going),
        'cant', (select count(*) from public.session_rsvps r where r.session_id = s.id and not r.going),
        'rsvp', (select r.going from public.session_rsvps r
            where r.session_id = s.id and r.member_id = public.current_member()))
      order by s.meets_at)
      from public.sessions s left join public.members am on am.id = s.ask_member
      where s.book_id = p_book), '[]'::json));
$$;

revoke execute on function public.book_sessions(uuid) from public, anon;
grant execute on function public.book_sessions(uuid) to anon, authenticated;
