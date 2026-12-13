-- Forgot PIN, the Admin screen and temporary PINs (ADR 0002, build step 4).
-- Run once in the Supabase SQL editor. Needs organiser.sql and usernames.sql first.
--
--  * Forgot PIN: the sign-in screen takes a username and files a request. It always
--    answers the same, so it never says whether the account exists. One open request per
--    account; it expires after 7 days. An organiser of any of the person's clubs sees it
--    under Members (by the person's display name only) and confirms or declines it.
--  * Admin: the signed-in admin re-enters their PIN (admin_unlock) to open the Admin screen
--    for 15 minutes. Every admin_* function checks that, so a stolen session on its own
--    gets nothing. Admin can see confirmed requests, look up an account by username, see its
--    clubs, reset its PIN to a random temporary one (shown once) and rename a username.
--    Admin cannot read PINs, hashes, picks or ratings.
--  * A temporary PIN sets members.must_change_pin; the app makes the person choose their own
--    right after they sign in. change_pin clears it.
--  * Organisers can no longer set PINs: reset_member_pin is removed.
--
-- Delete account, suspend club and reports come with steps 6 and 7.

begin;

-- 1. Tables and columns --------------------------------------------------------------
alter table public.members add column if not exists must_change_pin boolean not null default false;
alter table public.service_admins add column if not exists unlocked_until timestamptz;

create table if not exists public.pin_requests (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  status text not null default 'open' check (status in ('open', 'confirmed', 'declined', 'done', 'expired')),
  decided_by uuid references public.members(id) on delete set null,
  decided_at timestamptz
);
-- One request at a time per account.
create unique index if not exists pin_requests_one_open on public.pin_requests (member_id) where status in ('open', 'confirmed');
alter table public.pin_requests enable row level security;
revoke all on public.pin_requests from public, anon, authenticated;

-- 2. Admin gate -------------------------------------------------------------------------
-- True only for the admin, and only for 15 minutes after they re-entered their PIN.
create or replace function public.admin_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.service_admins a
     where a.member_id = public.current_member() and a.unlocked_until is not null and a.unlocked_until > now()
  );
$$;
revoke all on function public.admin_ok() from public, anon, authenticated;

create or replace function public.admin_unlock(p_pin text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.members;
begin
  if not public.is_admin() then return json_build_object('ok', false, 'error', 'NOT_ADMIN'); end if;
  select * into m from public.members where id = public.current_member() for update;
  if m.locked_until is not null and m.locked_until > now() then
    return json_build_object('ok', false, 'error', 'LOCKED');
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' or extensions.crypt(p_pin, m.pin_hash) <> m.pin_hash then
    update public.members
       set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
           locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else locked_until end
     where id = m.id;
    return json_build_object('ok', false, 'error', 'WRONG_PIN');
  end if;
  update public.members set failed_attempts = 0, locked_until = null where id = m.id;
  update public.service_admins set unlocked_until = now() + interval '15 minutes' where member_id = m.id;
  return json_build_object('ok', true);
end;
$$;

-- 3. Forgot PIN ---------------------------------------------------------------------------
-- Always answers ok, whether or not the username exists or already has a request.
create or replace function public.request_pin_reset(p_username text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  acc uuid;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  update public.pin_requests set status = 'expired'
   where status in ('open', 'confirmed') and expires_at <= now();
  select id into acc from public.members
   where username = lower(btrim(coalesce(p_username, ''))) and not hidden;
  if acc is not null then
    insert into public.pin_requests (member_id) values (acc) on conflict do nothing;
  end if;
  return json_build_object('ok', true);
end;
$$;

-- What an organiser sees under Members: open requests from people in this club, by their name here.
create or replace function public.list_pin_requests(p_club uuid)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  return coalesce((
    select json_agg(json_build_object('id', r.id, 'name', cm.display_name, 'at', r.created_at) order by r.created_at)
      from public.pin_requests r
      join public.club_members cm on cm.member_id = r.member_id and cm.club_id = p_club
     where r.status = 'open' and r.expires_at > now() and r.member_id <> public.current_member()
  ), '[]'::json);
end;
$$;

create or replace function public.decide_pin_request(p_club uuid, p_request uuid, p_confirm boolean)
returns json
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.pin_requests r
     set status = case when p_confirm then 'confirmed' else 'declined' end,
         decided_by = public.current_member(), decided_at = now()
   where r.id = p_request and r.status = 'open' and r.expires_at > now()
     and r.member_id <> public.current_member()
     and exists (select 1 from public.club_members cm where cm.club_id = p_club and cm.member_id = r.member_id);
  if not found then return json_build_object('ok', false, 'error', 'GONE'); end if;
  return json_build_object('ok', true);
end;
$$;

-- 4. Admin screen -----------------------------------------------------------------------------
-- Confirmed requests, plus open ones nobody else can confirm (the person is the only organiser they have).
create or replace function public.admin_requests()
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  return coalesce((
    select json_agg(json_build_object('username', m.username, 'status', r.status, 'at', r.created_at,
             'no_organiser', r.status = 'open') order by r.created_at)
      from public.pin_requests r
      join public.members m on m.id = r.member_id
     where r.expires_at > now()
       and (r.status = 'confirmed'
         or (r.status = 'open' and not exists (
              select 1 from public.club_members cm
                join public.club_members o on o.club_id = cm.club_id and o.role = 'organiser' and o.member_id <> cm.member_id
               where cm.member_id = r.member_id)))
  ), '[]'::json);
end;
$$;

create or replace function public.admin_find(p_username text)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  m public.members;
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  select * into m from public.members where username = lower(btrim(coalesce(p_username, '')));
  if not found then return json_build_object('ok', false, 'error', 'NO_ACCOUNT'); end if;
  return json_build_object('ok', true, 'username', m.username, 'created_at', m.created_at,
    'clubs', coalesce((
      select json_agg(json_build_object('club', c.name, 'name', cm.display_name, 'role', cm.role) order by cm.joined_at)
        from public.club_members cm join public.clubs c on c.id = cm.club_id
       where cm.member_id = m.id), '[]'::json));
end;
$$;

-- A random 4-digit PIN, returned once. The person must replace it at their next sign-in.
create or replace function public.admin_reset_pin(p_username text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.members;
  b bytea := extensions.gen_random_bytes(4);
  temp text;
  c record;
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  select * into m from public.members where username = lower(btrim(coalesce(p_username, ''))) for update;
  if not found then return json_build_object('ok', false, 'error', 'NO_ACCOUNT'); end if;
  temp := lpad((((get_byte(b, 0)::bigint * 16777216) + get_byte(b, 1) * 65536 + get_byte(b, 2) * 256 + get_byte(b, 3)) % 10000)::text, 4, '0');
  update public.members
     set pin_hash = extensions.crypt(temp, extensions.gen_salt('bf')), must_change_pin = true,
         failed_attempts = 0, locked_until = null
   where id = m.id;
  update public.pin_requests set status = 'done'
   where member_id = m.id and status in ('open', 'confirmed');
  for c in select club_id, display_name from public.club_members where member_id = m.id loop
    insert into public.history (club_id, member_id, who, action, detail)
    values (c.club_id, null, 'Admin', 'pin_reset', jsonb_build_object('member', c.display_name));
  end loop;
  return json_build_object('ok', true, 'pin', temp);
end;
$$;

create or replace function public.admin_rename_username(p_username text, p_new text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  nu text := lower(btrim(coalesce(p_new, '')));
  n int;
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  if nu !~ '^[a-z0-9._-]{3,20}$' then return json_build_object('ok', false, 'error', 'BAD_USERNAME'); end if;
  begin
    update public.members set username = nu where username = lower(btrim(coalesce(p_username, '')));
    get diagnostics n = row_count;
  exception when unique_violation then
    return json_build_object('ok', false, 'error', 'USERNAME_TAKEN');
  end;
  if n = 0 then return json_build_object('ok', false, 'error', 'NO_ACCOUNT'); end if;
  return json_build_object('ok', true, 'username', nu);
end;
$$;

-- 5. Sign-in and the forced PIN change ---------------------------------------------------------
create or replace function public.must_change_pin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select must_change_pin from public.members where id = public.current_member()), false);
$$;

create or replace function public.claim_member(p_username text, p_pin text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := lower(btrim(coalesce(p_username, '')));
  acc public.members;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  select * into acc from public.members where username = clean for update;
  if not found then
    perform extensions.crypt(coalesce(p_pin, ''), extensions.gen_salt('bf'));
    return json_build_object('ok', false, 'error', 'WRONG_USERNAME_OR_PIN');
  end if;
  if acc.locked_until is not null and acc.locked_until > now() then
    return json_build_object('ok', false, 'error', 'LOCKED');
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' or extensions.crypt(p_pin, acc.pin_hash) <> acc.pin_hash then
    update public.members
       set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
           locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else locked_until end
     where id = acc.id;
    return json_build_object('ok', false, 'error', 'WRONG_USERNAME_OR_PIN');
  end if;
  update public.members set failed_attempts = 0, locked_until = null where id = acc.id;
  perform public.link_device(acc.id);
  return json_build_object('ok', true, 'must_change_pin', acc.must_change_pin);
end;
$$;

create or replace function public.change_pin(p_old text, p_new text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.members;
  c uuid;
begin
  select * into m from public.members where id = public.current_member() for update;
  if not found then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  if coalesce(p_new, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
  if m.locked_until is not null and m.locked_until > now() then
    return json_build_object('ok', false, 'error', 'LOCKED');
  end if;
  if coalesce(p_old, '') !~ '^[0-9]{4}$' or extensions.crypt(p_old, m.pin_hash) <> m.pin_hash then
    update public.members
       set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
           locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else locked_until end
     where id = m.id;
    return json_build_object('ok', false, 'error', 'WRONG_PIN');
  end if;
  -- A temporary PIN has to be replaced by a different one.
  if m.must_change_pin and p_new = p_old then return json_build_object('ok', false, 'error', 'SAME_PIN'); end if;
  update public.members
     set pin_hash = extensions.crypt(p_new, extensions.gen_salt('bf')), must_change_pin = false,
         failed_attempts = 0, locked_until = null
   where id = m.id;
  for c in select club_id from public.club_members where member_id = m.id loop
    perform public.log_history('pin_changed', null, '{}'::jsonb, c);
  end loop;
  return json_build_object('ok', true);
end;
$$;

-- 6. Organisers no longer set PINs -------------------------------------------------------------
drop function if exists public.reset_member_pin(uuid, uuid, text);

-- 7. Who may call what -------------------------------------------------------------------------
do $$
declare
  f text;
begin
  foreach f in array array[
    'admin_unlock(text)', 'request_pin_reset(text)', 'list_pin_requests(uuid)', 'decide_pin_request(uuid, uuid, boolean)',
    'admin_requests()', 'admin_find(text)', 'admin_reset_pin(text)', 'admin_rename_username(text, text)',
    'must_change_pin()', 'claim_member(text, text)', 'change_pin(text, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

commit;
