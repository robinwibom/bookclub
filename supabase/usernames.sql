-- Usernames and the new sign-in (ADR 0002, build step 3).
-- Run once in the Supabase SQL editor. Needs organiser.sql first.
--
-- One username per account for the whole app: unique ignoring case, 3-20 characters
-- of a-z 0-9 . _ - , never changed and never shown to anyone else. The name you go
-- by inside a club is the display name on club_members; that part does not change.
--
--  * members.name becomes members.username. Existing names are turned into valid
--    usernames ("Maja (test)" -> "maja-test"); the person keeps their old name as the
--    display name in each club, because that already lives on club_members.
--  * claim_member signs in by username + PIN. It looks at exactly one account, so a
--    PIN that happens to match someone else with the same display name no longer works.
--  * join_club and create_club ask a new person for a username as well as a PIN.
--    The display name defaults to the username.
--  * my_username() lets you see your own username in Profile.
--
-- Lockout and rate limits stay as they are here; step 5 replaces them.

begin;

-- 1. members.name -> members.username -----------------------------------------------
alter table public.members rename column name to username;
alter table public.members drop constraint if exists members_name_check;

-- Turn every existing name into a valid, unique username. Oldest account keeps the
-- plain version, later ones with the same result get -2, -3, ...
with cleaned as (
  select id, created_at,
         case
           when b = '' then 'member'
           when char_length(b) < 3 then rpad(b, 3, '0')
           else left(b, 20)
         end as base
    from (
      select id, created_at,
             trim(both '-' from regexp_replace(lower(btrim(username)), '[^a-z0-9._-]+', '-', 'g')) as b
        from public.members
    ) s
), numbered as (
  select id, base,
         row_number() over (partition by base order by created_at, id) as n
    from cleaned
)
update public.members m
   set username = case when n.n = 1 then n.base
                       else left(n.base, 20 - char_length('-' || n.n)) || '-' || n.n end
  from numbered n
 where n.id = m.id;

alter table public.members add constraint members_username_check check (username ~ '^[a-z0-9._-]{3,20}$');
create unique index members_username_key on public.members (username);

-- 2. Sign in with username + PIN ---------------------------------------------------
drop function if exists public.claim_member(text, text);
create function public.claim_member(p_username text, p_pin text)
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
    -- Spend the same time as a real check so the answer doesn't give away which usernames exist.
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
  return json_build_object('ok', true);
end;
$$;

-- 3. Join a club ----------------------------------------------------------------------
-- Someone already signed in joins with a display name (or their last one).
-- Someone new gives a username and PIN and may give a display name; it defaults to the username.
drop function if exists public.join_club(text, text, text);
create function public.join_club(p_code text, p_name text default null, p_pin text default null, p_username text default null)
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
  select * into c from public.clubs where invite_code = lower(btrim(coalesce(p_code, '')));
  if not found then return json_build_object('ok', false, 'error', 'BAD_CODE'); end if;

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

  if uname !~ '^[a-z0-9._-]{3,20}$' then return json_build_object('ok', false, 'error', 'BAD_USERNAME'); end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
  if clean = '' then clean := uname; end if;
  if char_length(clean) > 30 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  if exists (select 1 from public.members where username = uname) then
    return json_build_object('ok', false, 'error', 'USERNAME_TAKEN');
  end if;
  if exists (select 1 from public.club_members where club_id = c.id and lower(btrim(display_name)) = lower(clean)) then
    return json_build_object('ok', false, 'error', 'NAME_TAKEN');
  end if;

  begin
    insert into public.members (username, pin_hash) values (uname, extensions.crypt(p_pin, extensions.gen_salt('bf')))
    returning id into me;
  exception when unique_violation then
    return json_build_object('ok', false, 'error', 'USERNAME_TAKEN');
  end;
  insert into public.club_members (club_id, member_id, display_name) values (c.id, me, clean);
  perform public.link_device(me);
  perform public.log_history('joined', null, '{}'::jsonb, c.id);
  return json_build_object('ok', true, 'slug', c.slug);
end;
$$;

-- 4. Create a club ----------------------------------------------------------------------
-- Same as before, except that a new person gives a username and PIN.
drop function if exists public.create_club(text, text, text, text, text);
create function public.create_club(p_name text, p_colour text, p_symbol text, p_display_name text default null, p_pin text default null, p_username text default null)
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
    if uname !~ '^[a-z0-9._-]{3,20}$' then return json_build_object('ok', false, 'error', 'BAD_USERNAME'); end if;
    if coalesce(p_pin, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
    if you = '' then you := uname; end if;
    if char_length(you) > 30 then return json_build_object('ok', false, 'error', 'BAD_YOUR_NAME'); end if;
    if exists (select 1 from public.members where username = uname) then
      return json_build_object('ok', false, 'error', 'USERNAME_TAKEN');
    end if;
    begin
      insert into public.members (username, pin_hash) values (uname, extensions.crypt(p_pin, extensions.gen_salt('bf')))
      returning id into me;
    exception when unique_violation then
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

-- 5. Your own username, for Profile ------------------------------------------------------
create or replace function public.my_username()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select username from public.members where id = public.current_member();
$$;

-- 6. Who may call what ---------------------------------------------------------------------
revoke all on function public.claim_member(text, text) from public, anon;
revoke all on function public.join_club(text, text, text, text) from public, anon;
revoke all on function public.create_club(text, text, text, text, text, text) from public, anon;
revoke all on function public.my_username() from public, anon;
grant execute on function public.claim_member(text, text) to authenticated;
grant execute on function public.join_club(text, text, text, text) to authenticated;
grant execute on function public.create_club(text, text, text, text, text, text) to authenticated;
grant execute on function public.my_username() to authenticated;

commit;
