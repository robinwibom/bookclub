-- Make an account on its own, before any club: a username and a 4-digit PIN.
-- Run once in the Supabase SQL editor (or `supabase db query --remote=<ref> -f supabase/create_account.sql`).
-- Needs pin_security.sql first.
--
-- "Start a club" is now two steps: first a profile, then the club. This is the first step. It makes
-- the same account that create_club and join_club make on the way in (a row in members, with the PIN
-- peppered and bcrypt-hashed by private.hash_pin, and this phone's sign-in linked to it), but with no
-- club attached. It checks what they check:
--   * a username of 3 to 20 letters, digits, dots, dashes and underscores (BAD_USERNAME), not taken
--     by anyone, ignoring capitals (USERNAME_TAKEN, counted per phone like the other two);
--   * a PIN of exactly 4 digits (BAD_PIN);
--   * a phone that already has an account just gets ok back and changes nothing.
-- Nothing else is touched, so existing accounts, clubs and functions work as before.

begin;

create or replace function public.create_account(p_username text, p_pin text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  uname text := lower(btrim(coalesce(p_username, '')));
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if me is not null then return json_build_object('ok', true); end if;
  if private.rate_blocked('username_taken', 20, interval '1 hour') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  if uname !~ '^[a-z0-9._-]{3,20}$' then return json_build_object('ok', false, 'error', 'BAD_USERNAME'); end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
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
  return json_build_object('ok', true);
end;
$$;

revoke all on function public.create_account(text, text) from public, anon;
grant execute on function public.create_account(text, text) to authenticated;

commit;
