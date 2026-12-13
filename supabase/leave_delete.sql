-- Leave a club, delete an account, and the nightly clean-up (ADR 0002, build step 6).
-- Run once in the Supabase SQL editor. Needs pin_security.sql first.
--
--  * leave_club: you leave one club. Your top 3, ratings and quotes there are deleted, your name
--    in its History becomes "Former member", books you suggested stay, with no owner. If you
--    are the only member the club is deleted too. The only organiser of a club that still has
--    other members has to make someone else an organiser first (LAST_ORGANISER).
--  * delete_account: the same for every club, then the account itself (members row, device
--    links, pin requests, and every anonymous sign-in linked to it). Asks for the PIN again.
--  * leave_info / delete_check: what would happen, so the app can say so, and remove the club's
--    photos from Storage first (Storage files can only be removed through the Storage API, and
--    only while the person is still allowed to).
--  * admin_delete_account: the Admin screen can delete an account (no PIN needed). If they are
--    the only organiser of a club that has other members, the longest-standing member
--    (a moderator first) becomes organiser, with a History line. Their profile photo has to be
--    removed in Storage by hand.
--  * Nightly at 03:00 UTC (pg_cron): History and old ranking archives older than 12 months,
--    pin requests older than 30 days, old rate-limit rows, and anonymous sign-ins older than
--    7 days that no account is linked to (linked ones are never touched).

begin;

create extension if not exists pg_cron with schema pg_catalog;

-- 1. Erasing a person -----------------------------------------------------------------------
-- Everything of theirs in one club. Their club_members row goes last.
create or replace function private.erase_in_club(p_club uuid, p_member uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  dn text := public.name_in(p_club, p_member);
begin
  delete from public.ranks where club_id = p_club and member_id = p_member;
  delete from public.cleared_ranks where club_id = p_club and member_id = p_member;
  delete from public.ratings r using public.books b
   where b.id = r.book_id and b.club_id = p_club and r.member_id = p_member;
  delete from public.session_quotes q using public.sessions s, public.books b
   where s.id = q.session_id and b.id = s.book_id and b.club_id = p_club and q.member_id = p_member;
  -- books.added_by holds the sign-in (device) id, not the member id, and cannot be null:
  -- the books stay, with an owner nobody can be.
  update public.books set added_by = '00000000-0000-0000-0000-000000000000'
   where club_id = p_club and added_by in (select user_id from public.member_devices where member_id = p_member);
  update public.sessions s set
         created_by = case when s.created_by = p_member then null else s.created_by end,
         -- A task aimed at them is dropped (a task needs a person: sessions_check1).
         ask = case when s.ask_member = p_member then 'none' else s.ask end,
         ask_text = case when s.ask_member = p_member then null else s.ask_text end,
         ask_member = case when s.ask_member = p_member then null else s.ask_member end
    from public.books b
   where b.id = s.book_id and b.club_id = p_club and (s.created_by = p_member or s.ask_member = p_member);
  -- Other people's History lines that name them (a role change, a removal) lose the name too.
  if dn is not null then
    update public.history set detail = jsonb_set(detail, '{member}', '"Former member"')
     where club_id = p_club and detail ? 'member' and detail->>'member' = dn;
  end if;
  update public.history set who = 'Former member', member_id = null, detail = detail - 'from'
   where club_id = p_club and member_id = p_member;
  delete from public.club_members where club_id = p_club and member_id = p_member;
end;
$$;

-- The whole person: every club, then the account and its anonymous sign-ins.
create or replace function private.erase_member(p_member uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  uids uuid[];
begin
  select coalesce(array_agg(user_id), '{}') into uids from public.member_devices where member_id = p_member;
  for c in select club_id from public.club_members where member_id = p_member loop
    perform private.erase_in_club(c.club_id, p_member);
    if not exists (select 1 from public.club_members where club_id = c.club_id) then
      delete from public.clubs where id = c.club_id;
    end if;
  end loop;
  update public.history set who = 'Former member', member_id = null where member_id = p_member;
  delete from public.cleared_stars where device_id = any (uids);
  delete from public.members where id = p_member;
  delete from auth.users where id = any (uids);
end;
$$;

-- 2. What would happen ---------------------------------------------------------------------------
-- blocking: clubs where you are the only organiser and others are members.
-- solo: clubs where you are the only member (leaving deletes them).
create or replace function public.leave_info(p_club uuid default null)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
begin
  if me is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  return json_build_object('ok', true,
    'blocking', coalesce((
      select json_agg(c.name order by c.name)
        from public.clubs c join public.club_members cm on cm.club_id = c.id and cm.member_id = me
       where (p_club is null or c.id = p_club) and cm.role = 'organiser'
         and exists (select 1 from public.club_members o where o.club_id = c.id and o.member_id <> me)
         and not exists (select 1 from public.club_members o where o.club_id = c.id and o.member_id <> me and o.role = 'organiser')
    ), '[]'::json),
    'solo', coalesce((
      select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.name)
        from public.clubs c join public.club_members cm on cm.club_id = c.id and cm.member_id = me
       where (p_club is null or c.id = p_club)
         and not exists (select 1 from public.club_members o where o.club_id = c.id and o.member_id <> me)
    ), '[]'::json));
end;
$$;

-- The same, after checking the PIN (counts toward the lockout), for the delete screen.
create or replace function public.delete_check(p_pin text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.members;
begin
  select * into m from public.members where id = public.current_member() for update;
  if not found then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if m.locked_until is not null and m.locked_until > now() then
    return json_build_object('ok', false, 'error', 'LOCKED', 'minutes', private.lock_minutes(m.locked_until));
  end if;
  if not private.pin_ok(m.id, p_pin) then
    perform private.pin_failed(m.id);
    return json_build_object('ok', false, 'error', 'WRONG_PIN');
  end if;
  if exists (select 1 from public.service_admins where member_id = m.id) then
    return json_build_object('ok', false, 'error', 'IS_ADMIN');
  end if;
  return public.leave_info(null);
end;
$$;

-- 3. Leave and delete ---------------------------------------------------------------------------------
create or replace function public.leave_club(p_club uuid)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  r text;
begin
  if me is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  select role into r from public.club_members where club_id = p_club and member_id = me for update;
  if not found then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  if r = 'organiser'
     and exists (select 1 from public.club_members where club_id = p_club and member_id <> me)
     and not exists (select 1 from public.club_members where club_id = p_club and member_id <> me and role = 'organiser') then
    return json_build_object('ok', false, 'error', 'LAST_ORGANISER');
  end if;
  perform private.erase_in_club(p_club, me);
  if not exists (select 1 from public.club_members where club_id = p_club) then
    delete from public.clubs where id = p_club;
    return json_build_object('ok', true, 'club_deleted', true);
  end if;
  insert into public.history (club_id, member_id, who, action) values (p_club, null, 'Former member', 'left');
  return json_build_object('ok', true, 'club_deleted', false);
end;
$$;

create or replace function public.delete_account(p_pin text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  chk json := public.delete_check(p_pin);
begin
  if not (chk->>'ok')::boolean then return chk; end if;
  if json_array_length(chk->'blocking') > 0 then
    return json_build_object('ok', false, 'error', 'LAST_ORGANISER', 'clubs', chk->'blocking');
  end if;
  perform private.erase_member(public.current_member());
  return json_build_object('ok', true);
end;
$$;

create or replace function public.admin_delete_account(p_username text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.members;
  c record;
  heir uuid;
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  select * into m from public.members where username = lower(btrim(coalesce(p_username, ''))) for update;
  if not found then return json_build_object('ok', false, 'error', 'NO_ACCOUNT'); end if;
  if exists (select 1 from public.service_admins where member_id = m.id) then
    return json_build_object('ok', false, 'error', 'IS_ADMIN');
  end if;
  -- A club must not end up without an organiser: the longest-standing member (a moderator first) takes over.
  for c in
    select cm.club_id, cm.display_name from public.club_members cm
     where cm.member_id = m.id and cm.role = 'organiser'
       and exists (select 1 from public.club_members o where o.club_id = cm.club_id and o.member_id <> m.id)
       and not exists (select 1 from public.club_members o where o.club_id = cm.club_id and o.member_id <> m.id and o.role = 'organiser')
  loop
    select o.member_id into heir from public.club_members o
     where o.club_id = c.club_id and o.member_id <> m.id
     order by (o.role = 'moderator') desc, o.joined_at asc limit 1;
    update public.club_members set role = 'organiser' where club_id = c.club_id and member_id = heir;
    insert into public.history (club_id, member_id, who, action, detail)
    values (c.club_id, null, 'Admin', 'role', jsonb_build_object('member', public.name_in(c.club_id, heir), 'to', 'organiser'));
  end loop;
  perform private.erase_member(m.id);
  return json_build_object('ok', true);
end;
$$;

-- 4. Nightly clean-up -------------------------------------------------------------------------------------
create or replace function private.nightly_cleanup()
returns void language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.history where at < now() - interval '12 months';
  delete from public.cleared_ranks where cleared_at < now() - interval '12 months';
  delete from public.cleared_stars where cleared_at < now() - interval '12 months';
  delete from public.pin_requests where created_at < now() - interval '30 days';
  delete from private.rate_events where at < now() - interval '1 day';
  -- Anonymous sign-ins nobody linked an account to. Linked ones are never touched.
  delete from auth.users u
   where u.is_anonymous and u.created_at < now() - interval '7 days'
     and not exists (select 1 from public.member_devices d where d.user_id = u.id);
end;
$$;

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'nightly-cleanup';
  perform cron.schedule('nightly-cleanup', '0 3 * * *', 'select private.nightly_cleanup()');
end $$;

-- 5. Who may call what -----------------------------------------------------------------------------------------
revoke all on all functions in schema private from public, anon, authenticated;
do $$
declare
  f text;
begin
  foreach f in array array[
    'leave_info(uuid)', 'delete_check(text)', 'leave_club(uuid)', 'delete_account(text)', 'admin_delete_account(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

commit;
