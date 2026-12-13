-- One invite dialog for both kinds of person: a username and PIN either sign you in or sign you up.
-- Run once in the Supabase SQL editor (or `supabase db query --remote=<ref> -f supabase/join_or_sign_in.sql`).
-- Needs pin_security.sql and limits_reports.sql first.
--
-- On the invite page, someone with no account on this phone types a username, a 4-digit PIN and the
-- name they go by in the club. Before, an existing username answered USERNAME_TAKEN and sent them to
-- a separate sign-in. Now:
--   * a username that doesn't exist yet: exactly what join_club does (make the account, join the club);
--   * a username that exists: sign in with claim_member (same PIN check, same lockouts, same 20 wrong
--     tries per 15 minutes per phone, same WRONG_USERNAME_OR_PIN answer), then join the club as that
--     account with join_club (same 3-club limit and name checks). A temporary PIN still has to be
--     replaced (must_change_pin comes back);
--   * an invite code that doesn't work is answered first, so a dead link never signs anyone in;
--   * when the sign-in worked but the join didn't (name taken, three clubs already), the answer
--     carries signed_in = true, so the app can show the rest of the form for someone now signed in;
--   * someone already signed in on this phone, or a username that isn't valid, gets join_club as before.
-- Nothing existing is changed, and the old join_club keeps working for any browser with the old page.
-- The one thing this adds: a wrong PIN on an invite page now confirms that the username exists, which
-- USERNAME_TAKEN already did.

begin;

create or replace function public.join_or_sign_in(p_code text, p_name text default null, p_pin text default null, p_username text default null)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  uname text := lower(btrim(coalesce(p_username, '')));
  claimed json;
  joined json;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;

  -- Already signed in, not a valid username, or a new one: this is just join_club.
  if public.current_member() is not null
     or uname !~ '^[a-z0-9._-]{3,20}$'
     or not exists (select 1 from public.members where username = uname) then
    return public.join_club(p_code, p_name, p_pin, p_username);
  end if;

  -- An account with this username exists. A club that isn't there answers first, with its own limit.
  if not exists (select 1 from public.clubs
                 where invite_code = lower(btrim(coalesce(p_code, ''))) and suspended_at is null) then
    return public.join_club(p_code, p_name, p_pin, p_username);
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;

  claimed := public.claim_member(uname, p_pin);
  if coalesce((claimed ->> 'ok')::boolean, false) is not true then return claimed; end if;

  joined := public.join_club(p_code, p_name, null, null);
  return (joined::jsonb || jsonb_build_object(
            'signed_in', true,
            'must_change_pin', coalesce((claimed ->> 'must_change_pin')::boolean, false)))::json;
end;
$$;

revoke all on function public.join_or_sign_in(text, text, text, text) from public, anon;
grant execute on function public.join_or_sign_in(text, text, text, text) to authenticated;

commit;
