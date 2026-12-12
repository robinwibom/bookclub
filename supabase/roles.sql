-- ---------- Roles and History ----------
-- Applied as the migration roles_and_history. Builds on ranking.sql,
-- ratings.sql, own_books.sql, top_candidates.sql and move_back.sql.
--
-- Every member has one role:
--   reader     (everyone, the default) suggest books and edit or remove their
--              own; pick a top 3; rate read books; see Top candidates as scores.
--   moderator  a reader who also starts, finishes and moves back the current
--              book, and edits or removes anyone's suggestion.
--   admin      a moderator who also sees who picked what, sets roles, resets
--              PINs, removes members, clears the picks and reads History.
-- Roles stay out of sight for readers: whoami() tells each browser only its
-- own role. The checks live here, so the app's buttons are only a convenience.
--
-- History is a log only admins can read. Rows are written by triggers and by
-- the functions below, never by the app, so nothing can be left out.
--
-- Sessions (being designed separately) should gate their writes with
-- public.is_moderator() and log with public.log_history(...).

-- ---------- roles ----------

alter table public.members
  add column if not exists role text not null default 'reader'
  check (role in ('reader', 'moderator', 'admin'));

-- Whoever could finish books and see voter names before is an admin now.
update public.members set role = 'admin' where is_admin;

create or replace function public.member_role()
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select m.role from public.members m where m.id = public.current_member()), 'reader');
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.member_role() = 'admin';
$$;

create or replace function public.is_moderator()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.member_role() in ('moderator', 'admin');
$$;

-- Who this browser is, or null. own_books: books this member added (any status).
-- is_admin stays for pages that were open before this change.
create or replace function public.whoami()
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('id', m.id, 'name', m.name, 'role', m.role, 'is_admin', m.role = 'admin',
    'own_books', coalesce((select json_agg(b.id) from public.books b
      where b.deleted_at is null and public.owns_book(m.id, b.added_by)), '[]'::json))
  from public.members m where m.id = public.current_member();
$$;

alter table public.members drop column is_admin;

-- ---------- History ----------

create table public.history (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  member_id uuid,           -- who did it; null when it was automatic
  who       text,           -- their name at the time, kept if they're removed
  action    text not null,
  book_id   uuid,
  book      text,           -- the title at the time
  detail    jsonb not null default '{}'::jsonb
);
create index history_at_idx on public.history (at desc);

alter table public.history enable row level security;
revoke all on public.history from anon, authenticated;
grant select on public.history to authenticated;
create policy "Admins read history"
  on public.history for select to authenticated using ((select public.is_admin()));

create or replace function public.log_history(p_action text, p_book uuid default null, p_detail jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
begin
  insert into public.history (member_id, who, action, book_id, book, detail)
  values (me, (select name from public.members where id = me), p_action, p_book,
          (select title from public.books where id = p_book), coalesce(p_detail, '{}'::jsonb));
end;
$$;
revoke execute on function public.log_history(text, uuid, jsonb) from public, anon, authenticated;

-- Books: suggested, edited, removed, restored, started, finished, moved back.
-- Changes made by the Edge Functions (cover colour, the other rating) have no
-- member behind them; the cover colour isn't logged at all.
create or replace function public.log_book_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  fields text[] := '{}';
begin
  if tg_op = 'INSERT' then
    perform public.log_history('suggested', new.id);
    return new;
  end if;

  if old.deleted_at is null and new.deleted_at is not null then
    perform public.log_history('removed', new.id);
  elsif old.deleted_at is not null and new.deleted_at is null then
    perform public.log_history('restored', new.id);
  end if;

  if old.status is distinct from new.status then
    if new.status = 'reading' and old.status = 'suggested' then
      perform public.log_history('started', new.id);
    elsif new.status = 'read' then
      perform public.log_history('finished', new.id);
    else
      perform public.log_history('moved_back', new.id, jsonb_build_object('to', new.status));
    end if;
  end if;

  if old.title       is distinct from new.title       then fields := fields || 'title'::text; end if;
  if old.author      is distinct from new.author      then fields := fields || 'author'::text; end if;
  if old.pages       is distinct from new.pages       then fields := fields || 'pages'::text; end if;
  if old.description is distinct from new.description then fields := fields || 'about'::text; end if;
  if old.link        is distinct from new.link        then fields := fields || 'link'::text; end if;
  if old.cover_url   is distinct from new.cover_url   then fields := fields || 'cover'::text; end if;
  if old.hc_rating   is distinct from new.hc_rating
     or old.hc_url   is distinct from new.hc_url      then fields := fields || 'other rating'::text; end if;
  if cardinality(fields) > 0 then
    perform public.log_history('edited', new.id,
      jsonb_build_object('fields', to_jsonb(fields))
      || case when old.title is distinct from new.title then jsonb_build_object('was', old.title) else '{}'::jsonb end);
  end if;
  return new;
end;
$$;
revoke execute on function public.log_book_change() from public, anon, authenticated;

create trigger books_history
after insert or update on public.books
for each row execute function public.log_book_change();

-- ---------- who may edit a book ----------
-- A book's own suggester, or a moderator. A book is someone's own when any
-- device linked to them added it, or this very device did.
create or replace function public.can_edit_book(p_added_by uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_added_by = auth.uid()
      or public.owns_book(public.current_member(), p_added_by)
      or public.is_moderator();
$$;
revoke execute on function public.can_edit_book(uuid) from public, anon;
grant execute on function public.can_edit_book(uuid) to authenticated;

drop policy "Signed-in devices can edit or remove any book" on public.books;
create policy "Suggesters and moderators edit or remove books"
  on public.books for update to authenticated
  using ((select public.can_edit_book(added_by)))
  with check ((select public.can_edit_book(added_by)));

-- ---------- the current book: moderators ----------

create or replace function public.start_reading(p_book uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_moderator() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if exists (select 1 from public.books where status = 'reading' and deleted_at is null) then
    raise exception 'ALREADY_READING' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.books where id = p_book and deleted_at is null and status = 'suggested') then
    raise exception 'NOT_SUGGESTION' using errcode = 'P0001';
  end if;
  update public.books set status = 'reading', started_at = now(), finished_at = null where id = p_book;
  insert into public.cleared_ranks (member_id, position, book_id, chosen_book)
  select member_id, position, book_id, p_book from public.ranks;
  delete from public.ranks where true;
  insert into public.cleared_stars (device_id, book_id, chosen_book)
  select device_id, book_id, p_book from public.stars;
  delete from public.stars where true;
end;
$$;

create or replace function public.finish_reading(p_book uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_moderator() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.books set status = 'read', finished_at = now()
   where id = p_book and status = 'reading' and deleted_at is null;
end;
$$;

create or replace function public.move_back(p_book uuid, p_to text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_moderator() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'read' and deleted_at is null) then
    raise exception 'NOT_READ' using errcode = 'P0001';
  end if;
  if p_to = 'reading' then
    if exists (select 1 from public.books where status = 'reading' and deleted_at is null) then
      raise exception 'ALREADY_READING' using errcode = 'P0001';
    end if;
    update public.books
       set status = 'reading', started_at = coalesce(started_at, now()), finished_at = null
     where id = p_book;
  elsif p_to = 'suggested' then
    update public.books
       set status = 'suggested', started_at = null, finished_at = null
     where id = p_book;
  else
    raise exception 'BAD_TARGET' using errcode = 'P0001';
  end if;
end;
$$;

-- ---------- top 3 and ratings, now logged ----------

create or replace function public.set_ranking(p_books uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
  n int := coalesce(array_length(p_books, 1), 0);
  was uuid[];
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if n > 3 then raise exception 'TOO_MANY' using errcode = 'P0001'; end if;
  if n <> (select count(distinct b) from unnest(p_books) b) then raise exception 'DUPLICATE' using errcode = 'P0001'; end if;
  if exists (
    select 1 from unnest(p_books) b
    where not exists (select 1 from public.books k where k.id = b and k.status = 'suggested' and k.deleted_at is null)
  ) then raise exception 'NOT_SUGGESTION' using errcode = 'P0001'; end if;
  if exists (
    select 1 from unnest(p_books) b join public.books k on k.id = b where public.owns_book(me, k.added_by)
  ) then raise exception 'OWN_BOOK' using errcode = 'P0001'; end if;
  select coalesce(array_agg(book_id order by position), '{}') into was from public.ranks where member_id = me;
  delete from public.ranks where member_id = me;
  insert into public.ranks (member_id, position, book_id)
  select me, ord, b from unnest(p_books) with ordinality as t(b, ord);
  if was is distinct from coalesce(p_books, '{}') then
    perform public.log_history('top3', null, jsonb_build_object('books',
      coalesce((select jsonb_agg(k.title order by t.ord) from unnest(p_books) with ordinality as t(b, ord)
                join public.books k on k.id = t.b), '[]'::jsonb)));
  end if;
end;
$$;

create or replace function public.set_rating(p_book uuid, p_score numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'read' and deleted_at is null) then
    raise exception 'NOT_READ' using errcode = 'P0001';
  end if;
  if p_score is null then
    delete from public.ratings where member_id = me and book_id = p_book;
    perform public.log_history('rating_cleared', p_book);
    return;
  end if;
  if p_score < 0 or p_score > 5 or p_score * 2 <> trunc(p_score * 2) then
    raise exception 'BAD_SCORE' using errcode = 'P0001';
  end if;
  insert into public.ratings (member_id, book_id, score, skipped)
  values (me, p_book, p_score, false)
  on conflict (member_id, book_id) do update set score = excluded.score, skipped = false, updated_at = now();
  perform public.log_history('rated', p_book, jsonb_build_object('score', p_score));
end;
$$;

create or replace function public.skip_rating(p_book uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'read' and deleted_at is null) then
    raise exception 'NOT_READ' using errcode = 'P0001';
  end if;
  insert into public.ratings (member_id, book_id, score, skipped)
  values (me, p_book, null, true)
  on conflict (member_id, book_id) do update set score = null, skipped = true, updated_at = now();
  perform public.log_history('skipped', p_book);
end;
$$;

-- Joining is logged too, so History shows when a name first appeared.
create or replace function public.join_member(p_name text, p_pin text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  clean text := btrim(coalesce(p_name, ''));
  new_id uuid;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if char_length(clean) < 1 or char_length(clean) > 30 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
  if exists (select 1 from public.members where lower(btrim(name)) = lower(clean)) then
    return json_build_object('ok', false, 'error', 'NAME_TAKEN');
  end if;
  insert into public.members (name, pin_hash) values (clean, extensions.crypt(p_pin, extensions.gen_salt('bf')))
  returning id into new_id;
  insert into public.member_devices (user_id, member_id) values (auth.uid(), new_id)
  on conflict (user_id) do update set member_id = excluded.member_id, linked_at = now();
  perform public.log_history('joined');
  return json_build_object('ok', true, 'member', public.whoami());
end;
$$;

-- ---------- admin tools ----------

-- Everyone with a name, for the Members sheet.
create or replace function public.list_members()
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  return coalesce((select json_agg(json_build_object('id', m.id, 'name', m.name, 'role', m.role,
      'me', m.id = public.current_member(), 'locked', m.locked_until is not null and m.locked_until > now())
      order by m.name)
    from public.members m where not m.hidden), '[]'::json);
end;
$$;

-- Admins can't change or remove themselves, so the club always keeps one.
create or replace function public.set_member_role(p_member uuid, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  was text;
begin
  if not public.is_admin() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if p_role not in ('reader', 'moderator', 'admin') then raise exception 'BAD_ROLE' using errcode = 'P0001'; end if;
  if p_member = public.current_member() then raise exception 'NOT_YOURSELF' using errcode = 'P0001'; end if;
  select role into was from public.members where id = p_member for update;
  if not found then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if was = p_role then return; end if;
  update public.members set role = p_role where id = p_member;
  perform public.log_history('role', null, jsonb_build_object('member', (select name from public.members where id = p_member),
    'from', was, 'to', p_role));
end;
$$;

-- A forgotten PIN: the admin sets a new one and tells them. Unlocks the name too.
create or replace function public.reset_member_pin(p_member uuid, p_pin text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then raise exception 'BAD_PIN' using errcode = 'P0001'; end if;
  update public.members
     set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf')), failed_attempts = 0, locked_until = null
   where id = p_member;
  if not found then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  perform public.log_history('pin_reset', null, jsonb_build_object('member', (select name from public.members where id = p_member)));
end;
$$;

-- Removing a member takes their name, devices, top 3 and ratings with it.
-- Books they suggested stay.
create or replace function public.remove_member(p_member uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  gone text;
begin
  if not public.is_admin() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if p_member = public.current_member() then raise exception 'NOT_YOURSELF' using errcode = 'P0001'; end if;
  delete from public.members where id = p_member returning name into gone;
  if gone is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  perform public.log_history('member_removed', null, jsonb_build_object('member', gone));
end;
$$;

-- A new round without starting a book: everyone's top 3 is emptied (kept in
-- cleared_ranks, with no chosen book).
alter table public.cleared_ranks alter column chosen_book drop not null;
create or replace function public.clear_picks()
returns void language plpgsql security definer set search_path = '' as $$
declare
  n int;
begin
  if not public.is_admin() then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  insert into public.cleared_ranks (member_id, position, book_id, chosen_book)
  select member_id, position, book_id, null from public.ranks;
  select count(distinct member_id) into n from public.ranks;
  delete from public.ranks where true;
  perform public.log_history('picks_cleared', null, jsonb_build_object('lists', n));
end;
$$;

revoke execute on function public.member_role(), public.is_moderator(), public.list_members(),
  public.set_member_role(uuid, text), public.reset_member_pin(uuid, text), public.remove_member(uuid),
  public.clear_picks() from public, anon;
grant execute on function public.member_role(), public.is_moderator(), public.list_members(),
  public.set_member_role(uuid, text), public.reset_member_pin(uuid, text), public.remove_member(uuid),
  public.clear_picks() to authenticated;

-- ---------- Profile: your own name and PIN ----------

-- Rename yourself. Names stay unique, ignoring case and spaces at the ends.
create or replace function public.rename_member(p_name text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
  clean text := btrim(coalesce(p_name, ''));
  was text;
begin
  if me is null then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  if char_length(clean) < 1 or char_length(clean) > 30 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  if exists (select 1 from public.members where lower(btrim(name)) = lower(clean) and id <> me) then
    return json_build_object('ok', false, 'error', 'NAME_TAKEN');
  end if;
  select name into was from public.members where id = me;
  if was = clean then return json_build_object('ok', true, 'member', public.whoami()); end if;
  update public.members set name = clean where id = me;
  perform public.log_history('renamed', null, jsonb_build_object('from', was));
  return json_build_object('ok', true, 'member', public.whoami());
end;
$$;

-- Change your own PIN; the current one is needed, and wrong guesses count
-- towards the same 15-minute lock as signing in.
create or replace function public.change_pin(p_old text, p_new text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  m public.members;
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
  update public.members
     set pin_hash = extensions.crypt(p_new, extensions.gen_salt('bf')), failed_attempts = 0, locked_until = null
   where id = m.id;
  perform public.log_history('pin_changed');
  return json_build_object('ok', true);
end;
$$;

revoke execute on function public.rename_member(text), public.change_pin(text, text) from public, anon;
grant execute on function public.rename_member(text), public.change_pin(text, text) to authenticated;
