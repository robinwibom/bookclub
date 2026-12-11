-- ---------- Top-3 ranking with names, PINs and an admin ----------
-- People pick a unique name and a 4-digit PIN. Each browser (an anonymous
-- Supabase user) is linked to one member; a new phone links with name + PIN.
-- Rankings are visible only to their owner and the admin. All writes go
-- through the functions below; clients never touch members or PINs directly.

create table public.members (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (char_length(btrim(name)) between 1 and 30),
  pin_hash        text not null,
  is_admin        boolean not null default false,
  failed_attempts int not null default 0,
  locked_until    timestamptz,
  created_at      timestamptz not null default now()
);
alter table public.members add column if not exists hidden boolean not null default false;
create unique index members_name_unique on public.members (lower(btrim(name)));

create table public.member_devices (
  user_id    uuid primary key,
  member_id  uuid not null references public.members(id) on delete cascade,
  linked_at  timestamptz not null default now()
);

create table public.ranks (
  member_id  uuid not null references public.members(id) on delete cascade,
  position   smallint not null check (position between 1 and 3),
  book_id    uuid not null references public.books(id) on delete cascade,
  updated_at timestamptz not null default now(),
  primary key (member_id, position),
  unique (member_id, book_id)
);

-- Rankings cleared when a book is chosen, kept for the admin in the dashboard.
create table public.cleared_ranks (
  member_id   uuid not null,
  position    smallint not null,
  book_id     uuid not null,
  chosen_book uuid not null,
  cleared_at  timestamptz not null default now()
);

alter table public.members enable row level security;
alter table public.member_devices enable row level security;
alter table public.ranks enable row level security;
alter table public.cleared_ranks enable row level security;
revoke all on public.members, public.member_devices, public.ranks, public.cleared_ranks from anon, authenticated;

create or replace function public.current_member()
returns uuid language sql stable security definer set search_path = '' as $$
  select member_id from public.member_devices where user_id = auth.uid();
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select m.is_admin from public.members m where m.id = public.current_member()), false);
$$;

grant select on public.ranks to authenticated;
create policy "Members read their own ranking, the admin reads all"
  on public.ranks for select to authenticated
  using (member_id = (select public.current_member()) or (select public.is_admin()));

-- Who this browser is, or null.
create or replace function public.whoami()
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('id', m.id, 'name', m.name, 'is_admin', m.is_admin)
  from public.members m where m.id = public.current_member();
$$;

-- Pick a new name and PIN. Answers {ok, error?, member?}.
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
  return json_build_object('ok', true, 'member', public.whoami());
end;
$$;

-- Come back on another browser with name + PIN. Five wrong PINs lock the name for 15 minutes.
create or replace function public.claim_member(p_name text, p_pin text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  m public.members;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  select * into m from public.members where lower(btrim(name)) = lower(btrim(coalesce(p_name, ''))) for update;
  if not found then return json_build_object('ok', false, 'error', 'WRONG_NAME_OR_PIN'); end if;
  if m.locked_until is not null and m.locked_until > now() then
    return json_build_object('ok', false, 'error', 'LOCKED', 'until', m.locked_until);
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' or extensions.crypt(p_pin, m.pin_hash) <> m.pin_hash then
    update public.members
       set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
           locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else locked_until end
     where id = m.id;
    return json_build_object('ok', false, 'error', 'WRONG_NAME_OR_PIN');
  end if;
  update public.members set failed_attempts = 0, locked_until = null where id = m.id;
  insert into public.member_devices (user_id, member_id) values (auth.uid(), m.id)
  on conflict (user_id) do update set member_id = excluded.member_id, linked_at = now();
  return json_build_object('ok', true, 'member', public.whoami());
end;
$$;

-- "Not you?": unlink this browser from its member.
create or replace function public.forget_device()
returns void language sql security definer set search_path = '' as $$
  delete from public.member_devices where user_id = auth.uid();
$$;

-- Save this member's top 3, in order. Up to 3 different suggestions.
create or replace function public.set_ranking(p_books uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
  n int := coalesce(array_length(p_books, 1), 0);
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if n > 3 then raise exception 'TOO_MANY' using errcode = 'P0001'; end if;
  if n <> (select count(distinct b) from unnest(p_books) b) then raise exception 'DUPLICATE' using errcode = 'P0001'; end if;
  if exists (
    select 1 from unnest(p_books) b
    where not exists (select 1 from public.books k where k.id = b and k.status = 'suggested' and k.deleted_at is null)
  ) then raise exception 'NOT_SUGGESTION' using errcode = 'P0001'; end if;
  delete from public.ranks where member_id = me;
  insert into public.ranks (member_id, position, book_id)
  select me, ord, b from unnest(p_books) with ordinality as t(b, ord);
end;
$$;

-- Admin only: points (3, 2, 1) from complete top-3 lists, and each person's list.
create or replace function public.admin_results()
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  result json;
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN' using errcode = 'P0001'; end if;
  with live as (
    select r.member_id, r.position, r.book_id
    from public.ranks r
    join public.books b on b.id = r.book_id
    join public.members m on m.id = r.member_id
    where b.status = 'suggested' and b.deleted_at is null and not m.hidden
  ), complete as (
    select member_id from live group by member_id
    having count(*) >= least(3, (select count(*) from public.books where status = 'suggested' and deleted_at is null))
  )
  select json_build_object(
    'books', coalesce((
      select json_agg(x order by x.points desc, x.firsts desc, x.title) from (
        select b.id, b.title,
               coalesce(sum(4 - l.position) filter (where l.member_id in (select member_id from complete)), 0) as points,
               count(*) filter (where l.position = 1 and l.member_id in (select member_id from complete)) as firsts,
               count(*) filter (where l.position = 2 and l.member_id in (select member_id from complete)) as seconds,
               count(*) filter (where l.position = 3 and l.member_id in (select member_id from complete)) as thirds
        from public.books b left join live l on l.book_id = b.id
        where b.status = 'suggested' and b.deleted_at is null
        group by b.id, b.title
      ) x), '[]'::json),
    'people', coalesce((
      select json_agg(p order by p.name) from (
        select m.name,
               m.id in (select member_id from complete) as complete,
               coalesce((select json_agg(b.title order by l.position) from live l join public.books b on b.id = l.book_id where l.member_id = m.id), '[]'::json) as ranking
        from public.members m
        where not m.hidden
      ) p), '[]'::json)
  ) into result;
  return result;
end;
$$;

-- Starting a book is the admin's call. Fresh round: rankings and stars are cleared (and kept in archives).
create or replace function public.start_reading(p_book uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN' using errcode = 'P0001'; end if;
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
  if not public.is_admin() then raise exception 'NOT_ADMIN' using errcode = 'P0001'; end if;
  update public.books set status = 'read', finished_at = now()
   where id = p_book and status = 'reading' and deleted_at is null;
end;
$$;

-- Status now changes only through the admin functions above.
revoke update (status, started_at, finished_at) on public.books from authenticated;

revoke execute on function public.current_member(), public.is_admin(), public.whoami(), public.join_member(text, text),
  public.claim_member(text, text), public.forget_device(), public.set_ranking(uuid[]), public.admin_results(),
  public.start_reading(uuid), public.finish_reading(uuid) from public, anon;
grant execute on function public.current_member(), public.is_admin(), public.whoami(), public.join_member(text, text),
  public.claim_member(text, text), public.forget_device(), public.set_ranking(uuid[]), public.admin_results(),
  public.start_reading(uuid), public.finish_reading(uuid) to authenticated;

alter publication supabase_realtime add table public.ranks;

-- ---------- Hidden members ----------
-- A hidden member (the helper "admin" account) can see results but never
-- counts: not in the people list, the done count or the points.
-- admin_results above already skips hidden members.
alter table public.members add column if not exists hidden boolean not null default false;
update public.members set hidden = true where lower(btrim(name)) = 'admin';

-- The leaderboard version of admin_results (covers, authors, who ranked each
-- book and whether their list counts yet) is in the migration
-- leaderboard_covers_and_names.
