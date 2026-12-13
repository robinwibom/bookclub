-- Choose a new PIN after a temporary one, without typing the temporary PIN again.
-- Run once in the Supabase SQL editor (or `supabase db query --remote=<ref> -f supabase/set_new_pin.sql`).
-- Needs forgot_pin.sql and pin_security.sql first.
--
-- Whoever signed in with the temporary PIN is already this account on this phone, so the "Choose a
-- new PIN" dialog only asks for the new one. This function does the same as change_pin, but without
-- the old PIN, and only while the account is flagged must_change_pin:
--   * only the signed-in account's own row, and only while that flag is set (NOT_REQUIRED otherwise);
--   * the new PIN is peppered and bcrypt-hashed exactly like change_pin (private.hash_pin);
--   * it clears the flag, the failed-try counters and any lock, and writes the same History line;
--   * it must differ from the temporary PIN (SAME_PIN), and a locked account is refused (LOCKED);
--   * at most 10 calls an hour per sign-in (RATE_LIMITED), since an answer of SAME_PIN says something
--     about the temporary PIN.

begin;

create or replace function public.set_new_pin(p_new text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.members;
  c uuid;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if private.rate_blocked('set_pin', 10, interval '1 hour') then
    return json_build_object('ok', false, 'error', 'RATE_LIMITED');
  end if;
  perform private.rate_hit('set_pin');
  select * into m from public.members where id = public.current_member() for update;
  if not found then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  if not m.must_change_pin then return json_build_object('ok', false, 'error', 'NOT_REQUIRED'); end if;
  if coalesce(p_new, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
  if m.locked_until is not null and m.locked_until > now() then
    return json_build_object('ok', false, 'error', 'LOCKED', 'minutes', private.lock_minutes(m.locked_until));
  end if;
  -- A temporary PIN has to be replaced by a different one.
  if private.pin_ok(m.id, p_new) then return json_build_object('ok', false, 'error', 'SAME_PIN'); end if;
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

revoke all on function public.set_new_pin(text) from public, anon;
grant execute on function public.set_new_pin(text) to authenticated;

commit;
