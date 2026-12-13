-- Club limits, a Report button and suspending a club (ADR 0002, build step 7).
-- Run once in the Supabase SQL editor. Needs leave_delete.sql first.
--
--  * At most 3 clubs per account (the admin account is exempt). Joining or creating a fourth
--    answers TOO_MANY_CLUBS. Creating clubs is limited to 3 a day per sign-in (RATE_LIMITED).
--    Invite-code guesses were already limited in pin_security.sql.
--  * Photos: the club-photos bucket already refuses files over 1 MB; now a club can hold at most
--    6 files there (a badge and a banner, plus a few not yet cleaned up), so 6 MB at most.
--    Profile photos are one 256 KB file per account (profile.sql).
--  * Report: a member of a club can report it (a photo, its name or content, spam, something
--    else) with a note of up to 300 characters. One open report per person per club; sending
--    again replaces it. Reporters are never shown to anyone, the Admin screen only counts them.
--  * Admin: reports and suspended clubs on the Admin screen; suspend or restore a club; dismiss
--    reports; remove a club's photos (the file through the Storage API, then
--    admin_clear_club_photos).
--  * A suspended club: its members still see it on Your clubs, marked Suspended, and can leave
--    it, but can't open it, read or write anything in it. Its invite code stops working. The
--    database rule is one place: is_club_member and member_role answer no for a suspended club.
--  * Nightly: handled reports are deleted after 90 days (open ones stay until someone acts).

begin;

alter table public.clubs add column if not exists suspended_at timestamptz;

-- 1. Suspended means: not a member, no role -------------------------------------------------------
create or replace function public.is_club_member(p_club uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.club_members cm join public.clubs c on c.id = cm.club_id
                 where cm.club_id = p_club and cm.member_id = public.current_member() and c.suspended_at is null);
$$;

create or replace function public.member_role(p_club uuid)
returns text language sql stable security definer set search_path = ''
as $$
  select cm.role from public.club_members cm join public.clubs c on c.id = cm.club_id
   where cm.club_id = p_club and cm.member_id = public.current_member() and c.suspended_at is null;
$$;

-- Your clubs still lists a suspended club, flagged, so the person can see why and leave it.
create or replace function public.my_clubs()
returns json language sql stable security definer set search_path = ''
as $$
  select json_build_object('account', public.current_member(),
    'clubs', coalesce((select json_agg(
        (public.club_json(c)::jsonb || jsonb_build_object('name_here', m.display_name, 'role', m.role,
                                                          'suspended', c.suspended_at is not null))::json
        order by m.joined_at)
      from public.club_members m join public.clubs c on c.id = m.club_id
      where m.member_id = public.current_member()), '[]'::json));
$$;

-- A suspended club's invite code is as good as unknown.
create or replace function public.club_preview(p_code text)
returns json language plpgsql security definer set search_path = ''
as $$
declare
  c public.clubs;
begin
  if private.rate_blocked('bad_code', 10, interval '10 minutes') then
    raise exception 'RATE_LIMITED' using errcode = 'P0001';
  end if;
  select * into c from public.clubs where invite_code = lower(btrim(coalesce(p_code, ''))) and suspended_at is null;
  if not found then
    perform private.rate_hit('bad_code');
    return null;
  end if;
  return (public.club_json(c)::jsonb || jsonb_build_object('member', public.is_club_member(c.id),
    'my_name', (select m.display_name from public.club_members m
                where m.member_id = public.current_member() order by m.joined_at desc limit 1)))::json;
end;
$$;

-- 2. Three clubs at most ----------------------------------------------------------------------------
create or replace function public.join_club(p_code text, p_name text default null, p_pin text default null, p_username text default null)
returns json language plpgsql security definer set search_path = ''
as $$
declare
  c public.clubs;
  me uuid := public.current_member();
  clean text := btrim(coalesce(p_name, ''));
  uname text := lower(btrim(coalesce(p_username, '')));
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if private.rate_blocked('bad_code', 10, interval '10 minutes') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  select * into c from public.clubs where invite_code = lower(btrim(coalesce(p_code, ''))) and suspended_at is null;
  if not found then
    perform private.rate_hit('bad_code');
    return json_build_object('ok', false, 'error', 'BAD_CODE');
  end if;

  if me is not null then
    if public.is_club_member(c.id) then return json_build_object('ok', true, 'slug', c.slug); end if;
    if (select count(*) from public.club_members where member_id = me) >= 3
       and not exists (select 1 from public.service_admins where member_id = me) then
      return json_build_object('ok', false, 'error', 'TOO_MANY_CLUBS');
    end if;
    if clean = '' then
      select display_name into clean from public.club_members where member_id = me order by joined_at desc limit 1;
      clean := coalesce(clean, (select username from public.members where id = me));
    end if;
    if char_length(clean) < 1 or char_length(clean) > 30 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
    if exists (select 1 from public.club_members where club_id = c.id and lower(btrim(display_name)) = lower(clean)) then
      return json_build_object('ok', false, 'error', 'NAME_TAKEN');
    end if;
    insert into public.club_members (club_id, member_id, display_name) values (c.id, me, clean);
    perform public.log_history('joined', null, '{}'::jsonb, c.id);
    return json_build_object('ok', true, 'slug', c.slug);
  end if;

  if private.rate_blocked('username_taken', 20, interval '1 hour') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  if uname !~ '^[a-z0-9._-]{3,20}$' then return json_build_object('ok', false, 'error', 'BAD_USERNAME'); end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
  if clean = '' then clean := uname; end if;
  if char_length(clean) > 30 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  if exists (select 1 from public.members where username = uname) then
    perform private.rate_hit('username_taken');
    return json_build_object('ok', false, 'error', 'USERNAME_TAKEN');
  end if;
  if exists (select 1 from public.club_members where club_id = c.id and lower(btrim(display_name)) = lower(clean)) then
    return json_build_object('ok', false, 'error', 'NAME_TAKEN');
  end if;

  begin
    insert into public.members (username, pin_hash, pin_peppered) values (uname, private.hash_pin(p_pin), true)
    returning id into me;
  exception when unique_violation then
    perform private.rate_hit('username_taken');
    return json_build_object('ok', false, 'error', 'USERNAME_TAKEN');
  end;
  insert into public.club_members (club_id, member_id, display_name) values (c.id, me, clean);
  perform public.link_device(me);
  perform public.log_history('joined', null, '{}'::jsonb, c.id);
  return json_build_object('ok', true, 'slug', c.slug);
end;
$$;

create or replace function public.create_club(p_name text, p_colour text, p_symbol text, p_display_name text default null, p_pin text default null, p_username text default null)
returns json language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.current_member();
  clean text := btrim(coalesce(p_name, ''));
  base text;
  v_slug text;
  n int := 1;
  you text := btrim(coalesce(p_display_name, ''));
  uname text := lower(btrim(coalesce(p_username, '')));
  cid uuid;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if char_length(clean) < 1 or char_length(clean) > 40 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  if private.rate_blocked('club_created', 3, interval '1 day') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  if me is not null
     and (select count(*) from public.club_members where member_id = me) >= 3
     and not exists (select 1 from public.service_admins where member_id = me) then
    return json_build_object('ok', false, 'error', 'TOO_MANY_CLUBS');
  end if;
  if me is null then
    if private.rate_blocked('username_taken', 20, interval '1 hour') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
    if uname !~ '^[a-z0-9._-]{3,20}$' then return json_build_object('ok', false, 'error', 'BAD_USERNAME'); end if;
    if coalesce(p_pin, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
    if you = '' then you := uname; end if;
    if char_length(you) > 30 then return json_build_object('ok', false, 'error', 'BAD_YOUR_NAME'); end if;
    if exists (select 1 from public.members where username = uname) then
      perform private.rate_hit('username_taken');
      return json_build_object('ok', false, 'error', 'USERNAME_TAKEN');
    end if;
    begin
      insert into public.members (username, pin_hash, pin_peppered) values (uname, private.hash_pin(p_pin), true)
      returning id into me;
    exception when unique_violation then
      perform private.rate_hit('username_taken');
      return json_build_object('ok', false, 'error', 'USERNAME_TAKEN');
    end;
    perform public.link_device(me);
  end if;
  if you = '' then
    select display_name into you from public.club_members where member_id = me order by joined_at desc limit 1;
    you := coalesce(you, (select username from public.members where id = me));
  end if;
  if char_length(you) < 1 or char_length(you) > 30 then return json_build_object('ok', false, 'error', 'BAD_YOUR_NAME'); end if;
  base := trim(both '-' from regexp_replace(lower(clean), '[^a-z0-9]+', '-', 'g'));
  if char_length(base) < 2 then base := 'club'; end if;
  base := left(base, 40);
  v_slug := base;
  while exists (select 1 from public.clubs c where c.slug = v_slug) loop
    n := n + 1;
    v_slug := base || '-' || n;
  end loop;
  insert into public.clubs (slug, name, colour, symbol, created_by)
  values (v_slug, clean, coalesce(p_colour, '#7a3e22'), coalesce(p_symbol, 'book'), me)
  returning id into cid;
  insert into public.club_members (club_id, member_id, display_name, role) values (cid, me, you, 'organiser');
  perform public.log_history('club_created', null, '{}'::jsonb, cid);
  perform private.rate_hit('club_created');
  return json_build_object('ok', true, 'slug', v_slug, 'id', cid);
exception when check_violation then
  return json_build_object('ok', false, 'error', 'BAD_LOOK');
end;
$$;

-- 3. Photo room and who can see the files -------------------------------------------------------------------------------------
-- At most 6 files in a club's folder, each under 1 MB (the bucket's own limit).
create or replace function public.club_photo_room(p_name text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select (select count(*) from storage.objects o
           where o.bucket_id = 'club-photos' and o.name like split_part(p_name, '/', 1) || '/%') < 6;
$$;

-- The admin can remove any club's photos, even one that is suspended.
create or replace function public.can_remove_photo(p_name text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select public.can_manage_photo(p_name) or public.admin_ok();
$$;

-- Removing or listing files through the Storage API only works for rows the person can see, and there
-- was no select rule, so a club's files could never be listed or removed (leaving a club, replacing
-- a photo). Organisers and the admin can now see a club's folder.
drop policy if exists "Club admins see club photos" on storage.objects;
create policy "Club admins see club photos" on storage.objects for select to authenticated
  using (bucket_id = 'club-photos' and (select public.can_remove_photo(name)));
drop policy if exists "Club admins add club photos" on storage.objects;
create policy "Club admins add club photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'club-photos' and (select public.can_manage_photo(name)) and (select public.club_photo_room(name)));
drop policy if exists "Club admins remove club photos" on storage.objects;
create policy "Club admins remove club photos" on storage.objects for delete to authenticated
  using (bucket_id = 'club-photos' and (select public.can_remove_photo(name)));

-- 4. Reports ------------------------------------------------------------------------------------------
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs (id) on delete cascade,
  reporter uuid references public.members (id) on delete set null,
  reason text not null check (reason in ('photo', 'content', 'spam', 'other')),
  note text check (note is null or char_length(note) <= 300),
  status text not null default 'open' check (status in ('open', 'handled')),
  created_at timestamptz not null default now()
);
create unique index if not exists reports_one_open on public.reports (club_id, reporter) where status = 'open';
alter table public.reports enable row level security;
revoke all on public.reports from public, anon, authenticated;

create or replace function public.report_club(p_club uuid, p_reason text, p_note text default null)
returns json language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := public.current_member();
  note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if me is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if p_reason is null or p_reason not in ('photo', 'content', 'spam', 'other') then
    return json_build_object('ok', false, 'error', 'BAD_REASON');
  end if;
  if note is not null and char_length(note) > 300 then return json_build_object('ok', false, 'error', 'BAD_NOTE'); end if;
  if not public.is_club_member(p_club) then return json_build_object('ok', false, 'error', 'NOT_MEMBER'); end if;
  if private.rate_blocked('report', 5, interval '1 hour') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  perform private.rate_hit('report');
  insert into public.reports (club_id, reporter, reason, note) values (p_club, me, p_reason, note)
  on conflict (club_id, reporter) where status = 'open'
  do update set reason = excluded.reason, note = excluded.note, created_at = now();
  return json_build_object('ok', true);
end;
$$;

-- Open reports by club (counts and notes, never who sent them) and every suspended club.
create or replace function public.admin_reports()
returns json language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  return json_build_object(
    'reports', coalesce((
      select json_agg(json_build_object(
        'id', c.id, 'name', c.name, 'suspended', c.suspended_at is not null,
        'count', g.n, 'latest', g.latest,
        'photos', c.badge_url is not null or c.banner_url is not null,
        'members', (select count(*) from public.club_members m where m.club_id = c.id),
        'reasons', g.reasons, 'notes', g.notes) order by g.latest desc)
      from (
        select r.club_id, count(*) as n, max(r.created_at) as latest,
               (select json_object_agg(q.reason, q.k) from (select reason, count(*) k from public.reports
                 where club_id = r.club_id and status = 'open' group by reason) q) as reasons,
               (select json_agg(q2.note order by q2.created_at desc) from (select note, created_at from public.reports
                 where club_id = r.club_id and status = 'open' and note is not null order by created_at desc limit 5) q2) as notes
          from public.reports r where r.status = 'open' group by r.club_id
      ) g join public.clubs c on c.id = g.club_id), '[]'::json),
    'suspended', coalesce((
      select json_agg(json_build_object('id', c.id, 'name', c.name, 'at', c.suspended_at) order by c.suspended_at desc)
        from public.clubs c where c.suspended_at is not null), '[]'::json));
end;
$$;

-- Suspending also settles the club's open reports; restoring leaves them as they are.
create or replace function public.admin_suspend_club(p_club uuid, p_suspend boolean)
returns json language plpgsql security definer set search_path = ''
as $$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  update public.clubs set suspended_at = case when p_suspend then coalesce(suspended_at, now()) else null end
   where id = p_club;
  if not found then return json_build_object('ok', false, 'error', 'NO_CLUB'); end if;
  if p_suspend then update public.reports set status = 'handled' where club_id = p_club and status = 'open'; end if;
  return json_build_object('ok', true);
end;
$$;

create or replace function public.admin_resolve_reports(p_club uuid)
returns json language plpgsql security definer set search_path = ''
as $$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  update public.reports set status = 'handled' where club_id = p_club and status = 'open';
  return json_build_object('ok', true);
end;
$$;

-- After the app has removed the files through the Storage API: back to the symbol and the covers.
create or replace function public.admin_clear_club_photos(p_club uuid)
returns json language plpgsql security definer set search_path = ''
as $$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  update public.clubs set badge = 'symbol', badge_url = null, banner = 'covers', banner_url = null where id = p_club;
  if not found then return json_build_object('ok', false, 'error', 'NO_CLUB'); end if;
  return json_build_object('ok', true);
end;
$$;

-- 5. Nightly clean-up gains the reports ---------------------------------------------------------------
create or replace function private.nightly_cleanup()
returns void language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.history where at < now() - interval '12 months';
  delete from public.cleared_ranks where cleared_at < now() - interval '12 months';
  delete from public.cleared_stars where cleared_at < now() - interval '12 months';
  delete from public.pin_requests where created_at < now() - interval '30 days';
  delete from public.reports where status = 'handled' and created_at < now() - interval '90 days';
  delete from private.rate_events where at < now() - interval '1 day';
  delete from auth.users u
   where u.is_anonymous and u.created_at < now() - interval '7 days'
     and not exists (select 1 from public.member_devices d where d.user_id = u.id);
end;
$$;

-- 6. Who may call what ----------------------------------------------------------------------------------
do $$
declare
  f text;
begin
  foreach f in array array[
    'report_club(uuid, text, text)', 'admin_reports()', 'admin_suspend_club(uuid, boolean)',
    'admin_resolve_reports(uuid)', 'admin_clear_club_photos(uuid)', 'club_photo_room(text)', 'can_remove_photo(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

commit;
