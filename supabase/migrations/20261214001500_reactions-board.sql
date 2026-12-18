-- Reactions board: a light place for short, spoiler-free reactions to what the club is reading, one
-- board for each session (the stretch of the book that leads up to a meeting).
--
-- A session is a row in `sessions`; its board is the reactions with that session's id. The board of the
-- next meeting is open for posting until the end of that meeting's day (Stockholm time, the same day
-- rule as quotes_open). After that it stays readable, and the next meeting's board takes over.
--
-- The table can't be read or written directly: everything goes through the three functions below.
-- Leaving a club, being removed from it or deleting the account takes a person's reactions in that
-- club with them.

create table public.session_reactions (
  id uuid default gen_random_uuid() not null,
  session_id uuid not null,
  member_id uuid not null,
  text text not null,
  created_at timestamp with time zone default now() not null,
  constraint session_reactions_pkey primary key (id),
  constraint session_reactions_session_id_fkey foreign key (session_id) references public.sessions(id) on delete cascade,
  constraint session_reactions_member_id_fkey foreign key (member_id) references public.members(id) on delete cascade,
  constraint session_reactions_text_check check (char_length(btrim(text)) between 1 and 140)
);
create index session_reactions_session_idx on public.session_reactions (session_id, created_at desc);

alter table public.session_reactions enable row level security;
revoke all on table public.session_reactions from public, anon, authenticated, service_role;
grant references, trigger, truncate on table public.session_reactions to service_role;

-- Is this session's board open for posting? The book is being read, and no earlier meeting of it is
-- still to come (this one is the next), and its day is not over.
create or replace function public.reactions_open(p_session uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.sessions s
      join public.books b on b.id = s.book_id
     where s.id = p_session
       and b.status = 'reading' and b.deleted_at is null
       and (s.meets_at at time zone 'Europe/Stockholm')::date >= (now() at time zone 'Europe/Stockholm')::date
       and not exists (
         select 1 from public.sessions e
          where e.book_id = s.book_id and e.id <> s.id
            and (e.meets_at at time zone 'Europe/Stockholm')::date >= (now() at time zone 'Europe/Stockholm')::date
            and (e.meets_at, e.id) < (s.meets_at, s.id)));
$$;

revoke all on function public.reactions_open(uuid) from public, anon, authenticated, service_role;

-- A session's board, newest first, for the club's members. 'open' says whether posting is allowed.
create or replace function public.session_reactions(p_session uuid)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.is_club_member(b.club_id) then json_build_object(
    'open', public.reactions_open(s.id),
    'reactions', coalesce((select json_agg(json_build_object(
          'id', r.id, 'name', cm.display_name, 'text', r.text, 'at', r.created_at,
          'mine', r.member_id = public.current_member())
        order by r.created_at desc)
      from public.session_reactions r
      join public.club_members cm on cm.club_id = b.club_id and cm.member_id = r.member_id
      where r.session_id = s.id), '[]'::json)) end
  from public.sessions s
  join public.books b on b.id = s.book_id
  where s.id = p_session;
$$;

revoke all on function public.session_reactions(uuid) from public, anon, authenticated, service_role;
grant execute on function public.session_reactions(uuid) to authenticated;

-- Post a reaction: up to 140 characters, 10 per person for each session.
create or replace function public.post_reaction(p_session uuid, p_text text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  club uuid;
  t text := btrim(coalesce(p_text, ''));
  made public.session_reactions;
begin
  select b.club_id into club from public.sessions s join public.books b on b.id = s.book_id where s.id = p_session;
  if me is null or club is null or not public.is_club_member(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if char_length(t) < 1 or char_length(t) > 140 then raise exception 'BAD_TEXT' using errcode = 'P0001'; end if;
  if not public.reactions_open(p_session) then raise exception 'CLOSED' using errcode = 'P0001'; end if;
  if (select count(*) from public.session_reactions where session_id = p_session and member_id = me) >= 10 then
    raise exception 'TOO_MANY' using errcode = 'P0001';
  end if;
  insert into public.session_reactions (session_id, member_id, text) values (p_session, me, t) returning * into made;
  return json_build_object('id', made.id, 'name', public.name_in(club, me), 'text', made.text, 'at', made.created_at, 'mine', true);
end;
$$;

revoke all on function public.post_reaction(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.post_reaction(uuid, text) to authenticated;

-- Take a reaction down: your own, or any in the club for a moderator or organiser.
create or replace function public.remove_reaction(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.session_reactions;
  club uuid;
begin
  select * into r from public.session_reactions where id = p_id;
  if r.id is null then return; end if;
  select b.club_id into club from public.sessions s join public.books b on b.id = s.book_id where s.id = r.session_id;
  if not public.is_club_member(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if r.member_id <> public.current_member() and not public.is_moderator(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  delete from public.session_reactions where id = p_id;
end;
$$;

revoke all on function public.remove_reaction(uuid) from public, anon, authenticated, service_role;
grant execute on function public.remove_reaction(uuid) to authenticated;

-- A person's reactions go when their membership does (leaving, being removed, deleting the account).
create or replace function private.erase_reactions_in_club()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.session_reactions r using public.sessions s, public.books b
   where s.id = r.session_id and b.id = s.book_id and b.club_id = old.club_id and r.member_id = old.member_id;
  return old;
end;
$$;

revoke all on function private.erase_reactions_in_club() from public, anon, authenticated, service_role;

create trigger club_members_erase_reactions after delete on public.club_members
  for each row execute function private.erase_reactions_in_club();
