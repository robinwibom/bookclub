-- PIN pepper, growing lockouts and rate limits (ADR 0002, build step 5).
-- Run once in the Supabase SQL editor. Needs forgot_pin.sql first.
--
--  * Pepper: a random secret kept in Supabase Vault (name pin_pepper) is mixed into every PIN
--    (HMAC-SHA256) before bcrypt. A leaked copy of the members table alone can't be used to
--    guess PINs. Existing hashes keep working and are upgraded the next time their owner signs
--    in (members.pin_peppered says which kind a hash is). New PINs are always peppered.
--    KEEP A COPY of the pepper (Dashboard, Vault): a restore into another project can't read it.
--  * Lockouts: 5 wrong PINs lock the account 15 minutes, the next time 1 hour, then 24 hours.
--    A correct PIN starts over. The answer says how long (minutes).
--  * Rate limits per device: wrong invite codes, failed sign-ins, taken usernames and Forgot PIN
--    requests are counted in private.rate_events; past the limit the answer is RATE_LIMITED
--    (Forgot PIN stays silent so it still reveals nothing).
--
-- The private schema is not exposed through the API; the helpers there are only reachable
-- from the functions below.

begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

alter table public.members add column if not exists pin_peppered boolean not null default false;
alter table public.members add column if not exists lock_level int not null default 0;

-- 1. Pepper and helpers ---------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'pin_pepper') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'pin_pepper', 'Mixed into every PIN before it is hashed. Never change or delete.');
  end if;
end $$;

create or replace function private.pin_pepper()
returns text language sql stable security definer set search_path = ''
as $$ select decrypted_secret from vault.decrypted_secrets where name = 'pin_pepper'; $$;

create or replace function private.hash_pin(p_pin text)
returns text language sql security definer set search_path = ''
as $$ select extensions.crypt(encode(extensions.hmac(p_pin, private.pin_pepper(), 'sha256'), 'hex'), extensions.gen_salt('bf')); $$;

-- Does this PIN belong to this account? An old hash that matches is upgraded on the spot.
create or replace function private.pin_ok(p_member uuid, p_pin text)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
  m public.members;
  ok boolean;
begin
  select * into m from public.members where id = p_member;
  if not found or coalesce(p_pin, '') !~ '^[0-9]{4}$' then return false; end if;
  if m.pin_peppered then
    ok := extensions.crypt(encode(extensions.hmac(p_pin, private.pin_pepper(), 'sha256'), 'hex'), m.pin_hash) = m.pin_hash;
  else
    ok := extensions.crypt(p_pin, m.pin_hash) = m.pin_hash;
    if ok then
      update public.members set pin_hash = private.hash_pin(p_pin), pin_peppered = true where id = p_member;
    end if;
  end if;
  return ok;
end;
$$;

-- 2. Lockouts -----------------------------------------------------------------------------------
create or replace function private.pin_failed(p_member uuid)
returns void language sql security definer set search_path = ''
as $$
  update public.members
     set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
         locked_until = case when failed_attempts + 1 >= 5
           then now() + case lock_level when 0 then interval '15 minutes' when 1 then interval '1 hour' else interval '24 hours' end
           else locked_until end,
         lock_level = case when failed_attempts + 1 >= 5 then least(lock_level + 1, 2) else lock_level end
   where id = p_member;
$$;

create or replace function private.pin_good(p_member uuid)
returns void language sql security definer set search_path = ''
as $$ update public.members set failed_attempts = 0, locked_until = null, lock_level = 0 where id = p_member; $$;

-- Whole minutes left on a lock, at least 1.
create or replace function private.lock_minutes(p_until timestamptz)
returns int language sql stable set search_path = ''
as $$ select greatest(1, ceil(extract(epoch from (p_until - now())) / 60))::int; $$;

-- 3. Rate limits per device ---------------------------------------------------------------------
create table if not exists private.rate_events (
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  at timestamptz not null default now()
);
create index if not exists rate_events_lookup on private.rate_events (user_id, kind, at);
alter table private.rate_events enable row level security;

create or replace function private.rate_blocked(p_kind text, p_max int, p_window interval)
returns boolean language sql stable security definer set search_path = ''
as $$
  select count(*) >= p_max from private.rate_events
   where user_id = auth.uid() and kind = p_kind and at > now() - p_window;
$$;

create or replace function private.rate_hit(p_kind text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null then return; end if;
  insert into private.rate_events (user_id, kind) values (auth.uid(), p_kind);
  delete from private.rate_events where user_id = auth.uid() and at < now() - interval '1 day';
end;
$$;

revoke all on all functions in schema private from public, anon, authenticated;

-- 4. Sign-in ---------------------------------------------------------------------------------------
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
  if private.rate_blocked('bad_login', 20, interval '15 minutes') then
    return json_build_object('ok', false, 'error', 'RATE_LIMITED');
  end if;
  select * into acc from public.members where username = clean for update;
  if not found then
    -- Spend the same time as a real check so the answer doesn't give away which usernames exist.
    perform private.hash_pin(coalesce(p_pin, ''));
    perform private.rate_hit('bad_login');
    return json_build_object('ok', false, 'error', 'WRONG_USERNAME_OR_PIN');
  end if;
  if acc.locked_until is not null and acc.locked_until > now() then
    return json_build_object('ok', false, 'error', 'LOCKED', 'minutes', private.lock_minutes(acc.locked_until));
  end if;
  if not private.pin_ok(acc.id, p_pin) then
    perform private.pin_failed(acc.id);
    perform private.rate_hit('bad_login');
    return json_build_object('ok', false, 'error', 'WRONG_USERNAME_OR_PIN');
  end if;
  perform private.pin_good(acc.id);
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
    return json_build_object('ok', false, 'error', 'LOCKED', 'minutes', private.lock_minutes(m.locked_until));
  end if;
  if not private.pin_ok(m.id, p_old) then
    perform private.pin_failed(m.id);
    return json_build_object('ok', false, 'error', 'WRONG_PIN');
  end if;
  -- A temporary PIN has to be replaced by a different one.
  if m.must_change_pin and p_new = p_old then return json_build_object('ok', false, 'error', 'SAME_PIN'); end if;
  update public.members
     set pin_hash = private.hash_pin(p_new), pin_peppered = true, must_change_pin = false,
         failed_attempts = 0, locked_until = null, lock_level = 0
   where id = m.id;
  for c in select club_id from public.club_members where member_id = m.id loop
    perform public.log_history('pin_changed', null, '{}'::jsonb, c);
  end loop;
  return json_build_object('ok', true);
end;
$$;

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
    return json_build_object('ok', false, 'error', 'LOCKED', 'minutes', private.lock_minutes(m.locked_until));
  end if;
  if not private.pin_ok(m.id, p_pin) then
    perform private.pin_failed(m.id);
    return json_build_object('ok', false, 'error', 'WRONG_PIN');
  end if;
  perform private.pin_good(m.id);
  update public.service_admins set unlocked_until = now() + interval '15 minutes' where member_id = m.id;
  return json_build_object('ok', true);
end;
$$;

-- 5. Invite codes, new accounts, Forgot PIN ------------------------------------------------------------
create or replace function public.club_preview(p_code text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.clubs;
begin
  if private.rate_blocked('bad_code', 10, interval '10 minutes') then
    raise exception 'RATE_LIMITED' using errcode = 'P0001';
  end if;
  select * into c from public.clubs where invite_code = lower(btrim(coalesce(p_code, '')));
  if not found then
    perform private.rate_hit('bad_code');
    return null;
  end if;
  return (public.club_json(c)::jsonb || jsonb_build_object('member', public.is_club_member(c.id),
    'my_name', (select m.display_name from public.club_members m
                where m.member_id = public.current_member() order by m.joined_at desc limit 1)))::json;
end;
$$;

create or replace function public.join_club(p_code text, p_name text default null, p_pin text default null, p_username text default null)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.clubs;
  me uuid := public.current_member();
  clean text := btrim(coalesce(p_name, ''));
  uname text := lower(btrim(coalesce(p_username, '')));
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if private.rate_blocked('bad_code', 10, interval '10 minutes') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  select * into c from public.clubs where invite_code = lower(btrim(coalesce(p_code, '')));
  if not found then
    perform private.rate_hit('bad_code');
    return json_build_object('ok', false, 'error', 'BAD_CODE');
  end if;

  if me is not null then
    if public.is_club_member(c.id) then return json_build_object('ok', true, 'slug', c.slug); end if;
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
returns json
language plpgsql
security definer
set search_path = ''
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
  return json_build_object('ok', true, 'slug', v_slug, 'id', cid);
exception when check_violation then
  return json_build_object('ok', false, 'error', 'BAD_LOOK');
end;
$$;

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
     set pin_hash = private.hash_pin(temp), pin_peppered = true, must_change_pin = true,
         failed_attempts = 0, locked_until = null, lock_level = 0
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
  -- A device that keeps asking is quietly ignored; the answer stays the same.
  if private.rate_blocked('pin_request', 5, interval '1 hour') then return json_build_object('ok', true); end if;
  perform private.rate_hit('pin_request');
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

-- 6. Who may call what ---------------------------------------------------------------------------------------
do $$
declare
  f text;
begin
  foreach f in array array[
    'claim_member(text, text)', 'change_pin(text, text)', 'admin_unlock(text)', 'club_preview(text)',
    'join_club(text, text, text, text)', 'create_club(text, text, text, text, text, text)',
    'admin_reset_pin(text)', 'request_pin_reset(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

commit;
