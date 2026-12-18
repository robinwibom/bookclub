-- The invite page no longer calls join_or_sign_in. It signs in or up in step one with
-- create_account and claim_member, and joins in step two with join_club.
-- Run once in the Supabase SQL editor (or `supabase db query --remote=<ref> -f <this file>`).

begin;
drop function if exists public.join_or_sign_in(text, text, text, text);
commit;
