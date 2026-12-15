-- Feedback: a signed-in person sends the admin a note, with up to three screenshots, about something that
-- broke or something that could be better.
--
-- The note goes in `feedback`, which nobody can read or write directly: `send_feedback` adds a row and
-- `admin_feedback` lists them for the admin, who must have opened the Admin screen (PIN, 15 minutes).
-- Screenshots are JPEGs in the private `feedback-screenshots` bucket, under the sender's own folder
-- (`<account id>/<file>.jpg`). Only the sender can add to or remove from that folder, and only the admin can
-- read any of it, through short-lived signed links. Marking a note done removes its screenshots.
--
-- Run before the app update goes live: until then the Send feedback page opens but sending says it couldn't.

create table public.feedback (
  id uuid default gen_random_uuid() not null,
  member_id uuid not null,
  kind text not null,
  note text not null,
  screenshots text[] default '{}'::text[] not null,
  context jsonb default '{}'::jsonb not null,
  status text default 'open'::text not null,
  created_at timestamp with time zone default now() not null,
  done_at timestamp with time zone,
  constraint feedback_pkey primary key (id),
  -- The account's feedback goes with the account.
  constraint feedback_member_id_fkey foreign key (member_id) references public.members(id) on delete cascade,
  constraint feedback_kind_check check (kind in ('bug', 'idea', 'other')),
  constraint feedback_note_check check (char_length(btrim(note)) between 1 and 2000),
  constraint feedback_screenshots_check check (cardinality(screenshots) <= 3),
  constraint feedback_context_check check (pg_column_size(context) <= 2000),
  constraint feedback_status_check check (status in ('open', 'done'))
);
create index feedback_open_idx on public.feedback (created_at desc) where status = 'open';
create index feedback_member_idx on public.feedback (member_id);

alter table public.feedback enable row level security;
revoke all on table public.feedback from public, anon, authenticated, service_role;
grant references, trigger, truncate on table public.feedback to service_role;

-- Send feedback. `p_screenshots` are the paths the app has just uploaded; each has to sit in the sender's own
-- folder. `p_context` is what the app knows about the screen (which page, size, browser), kept as sent.
create function public.send_feedback(p_kind text, p_note text, p_screenshots text[] default '{}', p_context jsonb default '{}')
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  note text := btrim(coalesce(p_note, ''));
  shots text[] := coalesce(p_screenshots, '{}');
  s text;
  new_id uuid;
begin
  if me is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if p_kind is null or p_kind not in ('bug', 'idea', 'other') then return json_build_object('ok', false, 'error', 'BAD_KIND'); end if;
  if char_length(note) < 1 or char_length(note) > 2000 then return json_build_object('ok', false, 'error', 'BAD_NOTE'); end if;
  if cardinality(shots) > 3 then return json_build_object('ok', false, 'error', 'TOO_MANY'); end if;
  foreach s in array shots loop
    if s !~ ('^' || me::text || '/[0-9a-f-]{36}\.jpg$') then return json_build_object('ok', false, 'error', 'BAD_SCREENSHOT'); end if;
  end loop;
  if jsonb_typeof(coalesce(p_context, '{}'::jsonb)) <> 'object' or pg_column_size(coalesce(p_context, '{}'::jsonb)) > 2000 then
    return json_build_object('ok', false, 'error', 'BAD_CONTEXT');
  end if;
  if private.rate_blocked('feedback', 10, interval '1 hour') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  perform private.rate_hit('feedback');
  insert into public.feedback (member_id, kind, note, screenshots, context)
  values (me, p_kind, note, shots, coalesce(p_context, '{}'::jsonb))
  returning id into new_id;
  return json_build_object('ok', true, 'id', new_id);
end;
$$;
revoke all on function public.send_feedback(text, text, text[], jsonb) from public, anon, authenticated, service_role;
grant execute on function public.send_feedback(text, text, text[], jsonb) to authenticated;

-- The admin's list: everything still open, oldest first, with who sent it (their username, which the admin can
-- already look up) and how many are done.
create function public.admin_feedback()
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  return json_build_object(
    'open', coalesce((
      select json_agg(json_build_object(
        'id', f.id, 'kind', f.kind, 'note', f.note, 'screenshots', f.screenshots, 'context', f.context,
        'at', f.created_at, 'username', m.username) order by f.created_at)
        from public.feedback f join public.members m on m.id = f.member_id
       where f.status = 'open'), '[]'::json),
    'done', (select count(*) from public.feedback where status = 'done'));
end;
$$;
revoke all on function public.admin_feedback() from public, anon, authenticated, service_role;
grant execute on function public.admin_feedback() to authenticated;

-- Mark one done. The app has removed its screenshot files through the Storage API first (SQL can't delete the
-- files), so the paths are cleared here too.
create function public.admin_resolve_feedback(p_id uuid)
returns json
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  update public.feedback set status = 'done', screenshots = '{}', done_at = now() where id = p_id and status = 'open';
  return json_build_object('ok', true);
end;
$$;
revoke all on function public.admin_resolve_feedback(uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_resolve_feedback(uuid) to authenticated;

-- The screenshots' bucket: private, JPEG only, 1 MB each.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('feedback-screenshots', 'feedback-screenshots', false, 1048576, array['image/jpeg'])
on conflict (id) do nothing;

-- A person may keep at most 30 files there at a time (3 per note, and the admin clears them as notes are done).
create function public.feedback_room(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select count(*) from storage.objects o
           where o.bucket_id = 'feedback-screenshots' and o.name like split_part(p_name, '/', 1) || '/%') < 30;
$$;
revoke all on function public.feedback_room(text) from public, anon, authenticated, service_role;
grant execute on function public.feedback_room(text) to authenticated;

drop policy if exists "Add own feedback screenshots" on storage.objects;
create policy "Add own feedback screenshots" on storage.objects as permissive for insert to authenticated
  with check (bucket_id = 'feedback-screenshots'
    and name ~ ('^' || (select public.current_member())::text || '/[0-9a-f-]{36}\.jpg$')
    and (select public.feedback_room(name)));
-- Reading and removing your own is what lets the app tidy up after a failed send and when an account is deleted.
drop policy if exists "See own feedback screenshots" on storage.objects;
create policy "See own feedback screenshots" on storage.objects as permissive for select to authenticated
  using (bucket_id = 'feedback-screenshots' and split_part(name, '/', 1) = (select public.current_member())::text);
drop policy if exists "Remove own feedback screenshots" on storage.objects;
create policy "Remove own feedback screenshots" on storage.objects as permissive for delete to authenticated
  using (bucket_id = 'feedback-screenshots' and split_part(name, '/', 1) = (select public.current_member())::text);
-- The admin reads and removes any of them, but only while the Admin screen is open.
-- `admin_ok()` itself can't be called by signed-in people (the baseline revokes it), and a storage rule runs as
-- them, so the rules ask through this one-line wrapper instead.
create function public.feedback_admin_ok()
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
