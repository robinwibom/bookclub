-- The subscribed calendar and tasks. A meeting's tasks moved to session_tasks (20261214000600_meeting-tasks.sql),
-- so calendar_feed no longer reads sessions.ask_text, which is empty now. Each meeting carries `tasks`, the
-- text of each task in the order they were planned, and ics.js puts them in the event's description (the same
-- as Add to calendar). Names are left out, as before. Nothing else changes.
create or replace function public.calendar_feed(p_token text)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid;
begin
  if p_token is null or char_length(p_token) <> 48 then return null; end if;
  select member_id into me from private.calendar_links where token = p_token;
  if me is null then return null; end if;
  return coalesce((
    select json_agg(json_build_object(
        'id', s.id, 'book_id', b.id, 'book', b.title, 'club', c.name, 'slug', c.slug,
        'meets_at', s.meets_at, 'unit', s.unit, 'from_n', s.from_n, 'to_n', s.to_n,
        'ask', s.ask,
        'tasks', coalesce((select json_agg(json_build_object('text', t.text) order by t.position, t.created_at)
                             from public.session_tasks t where t.session_id = s.id and t.text is not null), '[]'::json),
        'updated_at', s.updated_at)
      order by b.id, s.meets_at, s.id)
    from public.club_members cm
    join public.clubs c on c.id = cm.club_id and c.suspended_at is null
    join public.books b on b.club_id = c.id and b.deleted_at is null and b.status in ('reading', 'read')
    join public.sessions s on s.book_id = b.id
    where cm.member_id = me), '[]'::json);
end;
$$;
