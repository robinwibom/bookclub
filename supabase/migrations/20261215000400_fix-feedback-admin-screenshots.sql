-- Fix for supabase/migrations/20261215000300_feedback.sql: the Admin screen could not open feedback screenshots (every one showed
-- "Gone") and Done on a note with screenshots failed, because the two Admin storage rules called `admin_ok()`,
-- which signed-in people are not allowed to run. They now ask `feedback_admin_ok()`, which they may.
-- Safe to run more than once. Nothing is deleted: the screenshots already sent are still in the bucket.

create or replace function public.feedback_admin_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$ select public.admin_ok(); $$;
revoke all on function public.feedback_admin_ok() from public, anon, authenticated, service_role;
grant execute on function public.feedback_admin_ok() to authenticated;

drop policy if exists "Admin sees feedback screenshots" on storage.objects;
create policy "Admin sees feedback screenshots" on storage.objects as permissive for select to authenticated
  using (bucket_id = 'feedback-screenshots' and (select public.feedback_admin_ok()));
drop policy if exists "Admin removes feedback screenshots" on storage.objects;
create policy "Admin removes feedback screenshots" on storage.objects as permissive for delete to authenticated
  using (bucket_id = 'feedback-screenshots' and (select public.feedback_admin_ok()));
