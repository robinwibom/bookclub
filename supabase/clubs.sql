-- ---------- Many book clubs ----------
-- Applied as the migration clubs. Builds on everything before it, last of all
-- roles.sql and sessions.sql. Design: docs/adr/0001-multiple-clubs.md.
--
-- A person is one account: today's members table, keeping every id, so picks,
-- ratings and history carry over. The account holds the PIN. Everything that
-- belongs to a club lives on the membership (club_members): the name you go by
-- there, your role, and whether you're hidden. Books and History carry their
-- club; picks, ratings, read marks and meetings follow their book.
--
-- Today's club becomes "Next Read" and everyone with a name joins it as they
-- are. New people join a club through its invite link (?join=code).
--
-- Only members can read a club. Every check is here; the app only hides what
-- won't work.

-- ---------- clubs and memberships ----------

-- Eight characters, no look-alikes (0/O, 1/l/I).
create or replace function public.new_invite_code()
returns text language sql volatile set search_path = '' as $$
  select string_agg(substr('abcdefghjkmnpqrstuvwxyz23456789', 1 + (get_byte(b, i) % 31), 1), '')
  from extensions.gen_random_bytes(8) as b, generate_series(0, 7) as i;
$$;
revoke execute on function public.new_invite_code() from public, anon, authenticated;

create table public.clubs (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 2 and 48),
  name        text not null check (char_length(btrim(name)) between 1 and 40),
  colour      text not null default '#7a3e22' check (colour ~ '^#[0-9a-f]{6}$'),
  badge       text not null default 'symbol' check (badge in ('symbol', 'photo')),
  symbol      text not null default 'book'
              check (symbol in ('book', 'moon', 'cup', 'leaf', 'star', 'wave', 'key', 'mountain',
                'bookmarked', 'bookmark', 'glasses', 'feather', 'sparkles', 'wand', 'rocket', 'telescope', 'swords', 'crown', 'ghost', 'heart', 'puzzle')),
  badge_url   text check (badge_url is null or badge_url ~ '^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/club-photos/'),
  banner      text not null default 'covers' check (banner in ('covers', 'photo')),
  banner_url  text check (banner_url is null or banner_url ~ '^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/club-photos/'),
  invite_code text not null unique default public.new_invite_code(),
  created_by  uuid references public.members(id) on delete set null,
  created_at  timestamptz not null default now(),
  check (badge = 'symbol' or badge_url is not null),
  check (banner = 'covers' or banner_url is not null)
);

create table public.club_members (
  club_id      uuid not null references public.clubs(id) on delete cascade,
  member_id    uuid not null references public.members(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 30),
  role         text not null default 'reader' check (role in ('reader', 'moderator', 'admin')),
  hidden       boolean not null default false,
  joined_at    timestamptz not null default now(),
  primary key (club_id, member_id)
);
create unique index club_members_name_unique on public.club_members (club_id, lower(btrim(display_name)));
create index club_members_member_idx on public.club_members (member_id);

alter table public.clubs enable row level security;
alter table public.club_members enable row level security;
revoke all on public.clubs, public.club_members from anon, authenticated;

-- Names are per club now, so two clubs can each have an Anna.
drop index if exists public.members_name_unique;

-- ---------- today's club moves in ----------

insert into public.clubs (slug, name, colour, symbol)
values ('next-read', 'Next Read', '#7a3e22', 'book');

insert into public.club_members (club_id, member_id, display_name, role, hidden, joined_at)
select c.id, m.id, m.name, m.role, m.hidden, m.created_at
from public.members m cross join public.clubs c where c.slug = 'next-read';

alter table public.books add column club_id uuid references public.clubs(id) on delete cascade;
update public.books set club_id = (select id from public.clubs where slug = 'next-read');
alter table public.books alter column club_id set not null;
create index books_club_idx on public.books (club_id, status);
grant insert (club_id) on public.books to authenticated;

alter table public.history add column club_id uuid references public.clubs(id) on delete cascade;
update public.history set club_id = (select id from public.clubs where slug = 'next-read');
alter table public.history alter column club_id set not null;
create index history_club_at_idx on public.history (club_id, at desc);

-- One book is read at a time in each club.
drop index public.books_one_reading;
create unique index books_one_reading on public.books (club_id) where status = 'reading' and deleted_at is null;

-- A top 3 is per club, so one person can hold one in each.
alter table public.ranks add column club_id uuid references public.clubs(id) on delete cascade;
update public.ranks r set club_id = b.club_id from public.books b where b.id = r.book_id;
alter table public.ranks alter column club_id set not null;
alter table public.ranks drop constraint ranks_pkey;
alter table public.ranks add primary key (member_id, club_id, position);
alter table public.cleared_ranks add column club_id uuid;
update public.cleared_ranks set club_id = (select id from public.clubs where slug = 'next-read');

-- ---------- who you are in a club ----------

create or replace function public.book_club(p_book uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select club_id from public.books where id = p_book;
$$;

create or replace function public.is_club_member(p_club uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.club_members
                 where club_id = p_club and member_id = public.current_member());
$$;

-- Your role in a club, or null when you're not in it.
create or replace function public.member_role(p_club uuid)
returns text language sql stable security definer set search_path = '' as $$
  select role from public.club_members where club_id = p_club and member_id = public.current_member();
$$;

create or replace function public.is_admin(p_club uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.member_role(p_club) = 'admin', false);
$$;

create or replace function public.is_moderator(p_club uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.member_role(p_club) in ('moderator', 'admin'), false);
$$;

-- The name someone goes by in a club.
create or replace function public.name_in(p_club uuid, p_member uuid)
returns text language sql stable security definer set search_path = '' as $$
  select display_name from public.club_members where club_id = p_club and member_id = p_member;
$$;

revoke execute on function public.name_in(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.book_club(uuid) from public, anon;
grant execute on function public.book_club(uuid) to authenticated;
revoke execute on function public.is_club_member(uuid), public.member_role(uuid), public.is_admin(uuid),
  public.is_moderator(uuid) from public, anon;
grant execute on function public.is_club_member(uuid), public.member_role(uuid), public.is_admin(uuid),
  public.is_moderator(uuid) to authenticated;

create policy "Members read their clubs"
  on public.clubs for select to authenticated using ((select public.is_club_member(id)));
grant select on public.clubs to authenticated;

-- ---------- rules on the tables, now per club ----------

drop policy "Anyone can read books" on public.books;
drop policy "Signed-in devices can add books as themselves" on public.books;
drop policy "Suggesters and moderators edit or remove books" on public.books;
revoke select on public.books from anon;

create or replace function public.can_edit_book(p_club uuid, p_added_by uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_club_member(p_club)
     and (p_added_by = auth.uid() or public.owns_book(public.current_member(), p_added_by) or public.is_moderator(p_club));
$$;
revoke execute on function public.can_edit_book(uuid, uuid) from public, anon;
grant execute on function public.can_edit_book(uuid, uuid) to authenticated;

create policy "Members read their club's books"
  on public.books for select to authenticated using ((select public.is_club_member(club_id)));
create policy "Members add books to their club as themselves"
  on public.books for insert to authenticated
  with check (added_by = (select auth.uid()) and (select public.is_club_member(club_id)));
create policy "Suggesters and moderators edit or remove books"
  on public.books for update to authenticated
  using ((select public.can_edit_book(club_id, added_by)))
  with check ((select public.can_edit_book(club_id, added_by)));

drop policy "Members read their own ranking, the admin reads all" on public.ranks;
create policy "Members read their own ranking, the club's admins read all"
  on public.ranks for select to authenticated
  using (member_id = (select public.current_member()) or (select public.is_admin(club_id)));

drop policy "Members read their own ratings, the admin reads all" on public.ratings;
create policy "Members read their own ratings, the club's admins read all"
  on public.ratings for select to authenticated
  using (member_id = (select public.current_member()) or (select public.is_admin(public.book_club(book_id))));

drop policy "Anyone can read read marks" on public.read_marks;
drop policy "Devices add their own read marks" on public.read_marks;
revoke select on public.read_marks from anon;
create policy "Members read their club's read marks"
  on public.read_marks for select to authenticated using ((select public.is_club_member(public.book_club(book_id))));
create policy "Devices add their own read marks"
  on public.read_marks for insert to authenticated
  with check (device_id = (select auth.uid()) and (select public.is_club_member(public.book_club(book_id))));

drop policy "Anyone can read stars" on public.stars;
revoke select on public.stars from anon;
create policy "Members read their club's stars"
  on public.stars for select to authenticated using ((select public.is_club_member(public.book_club(book_id))));

drop policy "Anyone can read meetings" on public.sessions;
revoke select on public.sessions from anon;
create policy "Members read their club's meetings"
  on public.sessions for select to authenticated using ((select public.is_club_member(public.book_club(book_id))));

drop policy "Admins read history" on public.history;
create policy "The club's admins read its history"
  on public.history for select to authenticated using ((select public.is_admin(club_id)));

-- The old one-club checks go. Nothing reads them any more.
drop function public.is_admin();
drop function public.is_moderator();
drop function public.member_role();
drop function public.can_edit_book(uuid);

-- ---------- History ----------

-- The club comes from the book when there is one.
drop function public.log_history(text, uuid, jsonb);
create or replace function public.log_history(p_action text, p_book uuid default null,
  p_detail jsonb default '{}'::jsonb, p_club uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
  club uuid := coalesce(p_club, public.book_club(p_book));
begin
  if club is null then return; end if;
  insert into public.history (club_id, member_id, who, action, book_id, book, detail)
  values (club, me, public.name_in(club, me), p_action, p_book,
          (select title from public.books where id = p_book), coalesce(p_detail, '{}'::jsonb));
end;
$$;
revoke execute on function public.log_history(text, uuid, jsonb, uuid) from public, anon, authenticated;

-- ---------- your clubs ----------

-- Up to eight covers for a club's banner: read books newest first, then the
-- book being read, then suggestions newest first.
create or replace function public.banner_covers(p_club uuid)
returns json language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(c.cover_url order by c.rank, c.at desc), '[]'::json)
  from (
    select b.cover_url, case b.status when 'read' then 1 when 'reading' then 2 else 3 end as rank,
           coalesce(b.finished_at, b.created_at) as at
    from public.books b
    where b.club_id = p_club and b.deleted_at is null and b.cover_url is not null
    order by 2, 3 desc
    limit 8
  ) c;
$$;
revoke execute on function public.banner_covers(uuid) from public, anon, authenticated;

create or replace function public.club_json(c public.clubs)
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('id', c.id, 'slug', c.slug, 'name', c.name, 'colour', c.colour,
    'badge', c.badge, 'symbol', c.symbol, 'badge_url', c.badge_url, 'banner', c.banner, 'banner_url', c.banner_url,
    'members', (select count(*) from public.club_members m where m.club_id = c.id and not m.hidden),
    'reading', (select json_build_object('title', b.title, 'cover_url', b.cover_url) from public.books b
                where b.club_id = c.id and b.status = 'reading' and b.deleted_at is null),
    'covers', public.banner_covers(c.id));
$$;
revoke execute on function public.club_json(public.clubs) from public, anon, authenticated;

-- This browser's account and every club it's in, with your name and role there.
create or replace function public.my_clubs()
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('account', public.current_member(),
    'clubs', coalesce((select json_agg(
        (public.club_json(c)::jsonb || jsonb_build_object('name_here', m.display_name, 'role', m.role))::json
        order by m.joined_at)
      from public.club_members m join public.clubs c on c.id = m.club_id
      where m.member_id = public.current_member()), '[]'::json));
$$;

-- Who this browser is in one club, or null. own_books: books you added there.
drop function public.whoami();
create or replace function public.whoami(p_club uuid)
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('id', m.member_id, 'name', m.display_name, 'role', m.role, 'is_admin', m.role = 'admin',
    'joined_at', m.joined_at,
    'own_books', coalesce((select json_agg(b.id) from public.books b
      where b.club_id = p_club and b.deleted_at is null and public.owns_book(m.member_id, b.added_by)), '[]'::json))
  from public.club_members m where m.club_id = p_club and m.member_id = public.current_member();
$$;

-- What an invite link shows, to anyone holding the code.
create or replace function public.club_preview(p_code text)
returns json language sql stable security definer set search_path = '' as $$
  select (public.club_json(c)::jsonb || jsonb_build_object('member', public.is_club_member(c.id),
    'my_name', (select m.display_name from public.club_members m
                where m.member_id = public.current_member() order by m.joined_at desc limit 1)))::json
  from public.clubs c where c.invite_code = lower(btrim(p_code));
$$;

-- The code to share. Everyone in the club can share it.
create or replace function public.club_invite(p_club uuid)
returns text language sql stable security definer set search_path = '' as $$
  select invite_code from public.clubs where id = p_club and public.is_club_member(p_club);
$$;

-- A new code; the old link stops working.
create or replace function public.renew_invite(p_club uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  code text;
begin
  if not public.is_admin(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.clubs set invite_code = public.new_invite_code() where id = p_club returning invite_code into code;
  perform public.log_history('invite_renewed', null, '{}'::jsonb, p_club);
  return code;
end;
$$;

-- ---------- joining, signing in, starting a club ----------

-- Link this browser to an account.
create or replace function public.link_device(p_member uuid)
returns void language sql security definer set search_path = '' as $$
  insert into public.member_devices (user_id, member_id) values (auth.uid(), p_member)
  on conflict (user_id) do update set member_id = excluded.member_id, linked_at = now();
$$;
revoke execute on function public.link_device(uuid) from public, anon, authenticated;

-- Join a club from its invite. With an account on this browser, you only
-- choose your name there (none: the name you used last). Without one, a name
-- and a PIN make the account; if the name is taken there and the PIN is that
-- person's, it signs them in instead. Answers {ok, error?, slug?}.
create or replace function public.join_club(p_code text, p_name text default null, p_pin text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare
  c public.clubs;
  me uuid := public.current_member();
  clean text := btrim(coalesce(p_name, ''));
  taken uuid;
  acc public.members;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  select * into c from public.clubs where invite_code = lower(btrim(coalesce(p_code, '')));
  if not found then return json_build_object('ok', false, 'error', 'BAD_CODE'); end if;

  if me is not null then
    if public.is_club_member(c.id) then return json_build_object('ok', true, 'slug', c.slug); end if;
    if clean = '' then
      select display_name into clean from public.club_members where member_id = me order by joined_at desc limit 1;
      clean := coalesce(clean, (select name from public.members where id = me));
    end if;
    if char_length(clean) < 1 or char_length(clean) > 30 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
    if exists (select 1 from public.club_members where club_id = c.id and lower(btrim(display_name)) = lower(clean)) then
      return json_build_object('ok', false, 'error', 'NAME_TAKEN');
    end if;
    insert into public.club_members (club_id, member_id, display_name) values (c.id, me, clean);
    perform public.log_history('joined', null, '{}'::jsonb, c.id);
    return json_build_object('ok', true, 'slug', c.slug);
  end if;

  if char_length(clean) < 1 or char_length(clean) > 30 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;

  select member_id into taken from public.club_members
   where club_id = c.id and lower(btrim(display_name)) = lower(clean);
  if taken is not null then
    select * into acc from public.members where id = taken for update;
    if acc.locked_until is not null and acc.locked_until > now() then
      return json_build_object('ok', false, 'error', 'LOCKED');
    end if;
    if extensions.crypt(p_pin, acc.pin_hash) <> acc.pin_hash then
      update public.members
         set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
             locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else locked_until end
       where id = acc.id;
      return json_build_object('ok', false, 'error', 'NAME_TAKEN');
    end if;
    update public.members set failed_attempts = 0, locked_until = null where id = acc.id;
    perform public.link_device(acc.id);
    return json_build_object('ok', true, 'slug', c.slug);
  end if;

  insert into public.members (name, pin_hash) values (clean, extensions.crypt(p_pin, extensions.gen_salt('bf')))
  returning id into me;
  insert into public.club_members (club_id, member_id, display_name) values (c.id, me, clean);
  perform public.link_device(me);
  perform public.log_history('joined', null, '{}'::jsonb, c.id);
  return json_build_object('ok', true, 'slug', c.slug);
end;
$$;

-- Come back on another browser: your name in any of your clubs, and your PIN.
-- Several people can share a name across clubs; the PIN tells them apart.
-- Five wrong PINs lock a name for 15 minutes.
create or replace function public.claim_member(p_name text, p_pin text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  clean text := lower(btrim(coalesce(p_name, '')));
  acc public.members;
  found_one uuid;
  any_locked boolean := false;
  any_name boolean := false;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  -- Find the account first, so a wrong guess never counts against someone
  -- else who shares the name.
  for acc in
    select m.* from public.members m
    where exists (select 1 from public.club_members cm where cm.member_id = m.id and lower(btrim(cm.display_name)) = clean)
    for update
  loop
    any_name := true;
    if acc.locked_until is not null and acc.locked_until > now() then any_locked := true; continue; end if;
    if coalesce(p_pin, '') ~ '^[0-9]{4}$' and extensions.crypt(p_pin, acc.pin_hash) = acc.pin_hash then
      found_one := acc.id;
      exit;
    end if;
  end loop;
  if found_one is null then
    update public.members m
       set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
           locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else locked_until end
     where (m.locked_until is null or m.locked_until <= now())
       and exists (select 1 from public.club_members cm where cm.member_id = m.id and lower(btrim(cm.display_name)) = clean);
    return json_build_object('ok', false, 'error', case when any_locked then 'LOCKED' else 'WRONG_NAME_OR_PIN' end);
  end if;
  update public.members set failed_attempts = 0, locked_until = null where id = found_one;
  perform public.link_device(found_one);
  return json_build_object('ok', true);
end;
$$;

-- Joining without an invite is gone: new people come in through a club's link.
drop function public.join_member(text, text);

-- Start a club. You manage it. Its address comes from the name.
create or replace function public.create_club(p_name text, p_colour text, p_symbol text, p_display_name text default null,
  p_pin text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
  clean text := btrim(coalesce(p_name, ''));
  base text;
  v_slug text;
  n int := 1;
  you text := btrim(coalesce(p_display_name, ''));
  cid uuid;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if char_length(clean) < 1 or char_length(clean) > 40 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  -- New here: your name and a PIN make your account, as when joining.
  if me is null then
    if char_length(you) < 1 or char_length(you) > 30 then return json_build_object('ok', false, 'error', 'BAD_YOUR_NAME'); end if;
    if coalesce(p_pin, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
    insert into public.members (name, pin_hash) values (you, extensions.crypt(p_pin, extensions.gen_salt('bf')))
    returning id into me;
    perform public.link_device(me);
  end if;
  if you = '' then
    select display_name into you from public.club_members where member_id = me order by joined_at desc limit 1;
    you := coalesce(you, (select name from public.members where id = me));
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
  insert into public.club_members (club_id, member_id, display_name, role) values (cid, me, you, 'admin');
  perform public.log_history('club_created', null, '{}'::jsonb, cid);
  return json_build_object('ok', true, 'slug', v_slug, 'id', cid);
exception when check_violation then
  return json_build_object('ok', false, 'error', 'BAD_LOOK');
end;
$$;

-- Name, colour, badge and banner. Only for people who manage the club.
create or replace function public.update_club(p_club uuid, p_name text, p_colour text, p_badge text, p_symbol text,
  p_badge_url text, p_banner text, p_banner_url text)
returns json language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin(p_club) then return json_build_object('ok', false, 'error', 'NOT_ALLOWED'); end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 40 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  update public.clubs
     set name = btrim(p_name), colour = p_colour, badge = p_badge, symbol = p_symbol,
         badge_url = p_badge_url, banner = p_banner, banner_url = p_banner_url
   where id = p_club;
  perform public.log_history('club_changed', null, '{}'::jsonb, p_club);
  return json_build_object('ok', true);
exception when check_violation then
  return json_build_object('ok', false, 'error', 'BAD_LOOK');
end;
$$;

revoke execute on function public.my_clubs(), public.whoami(uuid), public.club_preview(text), public.club_invite(uuid),
  public.renew_invite(uuid), public.join_club(text, text, text), public.claim_member(text, text),
  public.create_club(text, text, text, text, text),
  public.update_club(uuid, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.my_clubs(), public.whoami(uuid), public.club_preview(text), public.club_invite(uuid),
  public.renew_invite(uuid), public.join_club(text, text, text), public.claim_member(text, text),
  public.create_club(text, text, text, text, text),
  public.update_club(uuid, text, text, text, text, text, text, text) to authenticated;

-- ---------- the current book: moderators of its club ----------

create or replace function public.start_reading(p_book uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  club uuid := public.book_club(p_book);
begin
  if not public.is_moderator(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if exists (select 1 from public.books where club_id = club and status = 'reading' and deleted_at is null) then
    raise exception 'ALREADY_READING' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.books where id = p_book and deleted_at is null and status = 'suggested') then
    raise exception 'NOT_SUGGESTION' using errcode = 'P0001';
  end if;
  update public.books set status = 'reading', started_at = now(), finished_at = null where id = p_book;
  insert into public.cleared_ranks (member_id, position, book_id, chosen_book, club_id)
  select member_id, position, book_id, p_book, club from public.ranks where club_id = club;
  delete from public.ranks where club_id = club;
  insert into public.cleared_stars (device_id, book_id, chosen_book)
  select s.device_id, s.book_id, p_book from public.stars s join public.books b on b.id = s.book_id where b.club_id = club;
  delete from public.stars s using public.books b where b.id = s.book_id and b.club_id = club;
end;
$$;

create or replace function public.finish_reading(p_book uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_moderator(public.book_club(p_book)) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.books set status = 'read', finished_at = now()
   where id = p_book and status = 'reading' and deleted_at is null;
end;
$$;

create or replace function public.move_back(p_book uuid, p_to text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  club uuid := public.book_club(p_book);
begin
  if not public.is_moderator(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'read' and deleted_at is null) then
    raise exception 'NOT_READ' using errcode = 'P0001';
  end if;
  if p_to = 'reading' then
    if exists (select 1 from public.books where club_id = club and status = 'reading' and deleted_at is null) then
      raise exception 'ALREADY_READING' using errcode = 'P0001';
    end if;
    update public.books
       set status = 'reading', started_at = coalesce(started_at, now()), finished_at = null
     where id = p_book;
  elsif p_to = 'suggested' then
    update public.books set status = 'suggested', started_at = null, finished_at = null where id = p_book;
  else
    raise exception 'BAD_TARGET' using errcode = 'P0001';
  end if;
end;
$$;

-- ---------- top 3 and ratings ----------

-- Save your top 3 in one club. Every book must be one of that club's
-- suggestions and none your own. An empty list needs the club named.
drop function public.set_ranking(uuid[]);
create or replace function public.set_ranking(p_books uuid[], p_club uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
  n int := coalesce(array_length(p_books, 1), 0);
  club uuid := coalesce(p_club, public.book_club(p_books[1]));
  was uuid[];
begin
  if me is null or club is null or not public.is_club_member(club) then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if n > 3 then raise exception 'TOO_MANY' using errcode = 'P0001'; end if;
  if n <> (select count(distinct b) from unnest(p_books) b) then raise exception 'DUPLICATE' using errcode = 'P0001'; end if;
  if exists (
    select 1 from unnest(p_books) b
    where not exists (select 1 from public.books k
                      where k.id = b and k.club_id = club and k.status = 'suggested' and k.deleted_at is null)
  ) then raise exception 'NOT_SUGGESTION' using errcode = 'P0001'; end if;
  if exists (
    select 1 from unnest(p_books) b join public.books k on k.id = b where public.owns_book(me, k.added_by)
  ) then raise exception 'OWN_BOOK' using errcode = 'P0001'; end if;
  select coalesce(array_agg(book_id order by position), '{}') into was from public.ranks where member_id = me and club_id = club;
  delete from public.ranks where member_id = me and club_id = club;
  insert into public.ranks (member_id, club_id, position, book_id)
  select me, club, ord, b from unnest(p_books) with ordinality as t(b, ord);
  if was is distinct from coalesce(p_books, '{}') then
    perform public.log_history('top3', null, jsonb_build_object('books',
      coalesce((select jsonb_agg(k.title order by t.ord) from unnest(p_books) with ordinality as t(b, ord)
                join public.books k on k.id = t.b), '[]'::jsonb)), club);
  end if;
end;
$$;

create or replace function public.set_rating(p_book uuid, p_score numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
begin
  if me is null or not public.is_club_member(public.book_club(p_book)) then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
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
  if me is null or not public.is_club_member(public.book_club(p_book)) then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'read' and deleted_at is null) then
    raise exception 'NOT_READ' using errcode = 'P0001';
  end if;
  insert into public.ratings (member_id, book_id, score, skipped)
  values (me, p_book, null, true)
  on conflict (member_id, book_id) do update set score = null, skipped = true, updated_at = now();
  perform public.log_history('skipped', p_book);
end;
$$;

-- Each book's average in your clubs. Hidden members don't count.
create or replace function public.book_scores()
returns table (book_id uuid, average numeric, ratings int)
language sql stable security definer set search_path = '' as $$
  select r.book_id, round(avg(r.score), 2), count(*)::int
  from public.ratings r
  join public.books b on b.id = r.book_id
  join public.club_members cm on cm.club_id = b.club_id and cm.member_id = r.member_id
  where r.score is not null and not cm.hidden and public.is_club_member(b.club_id)
  group by r.book_id;
$$;
revoke execute on function public.book_scores() from public, anon;
grant execute on function public.book_scores() to authenticated;

-- ---------- Top candidates, per club ----------

drop function public.top_candidates_books(boolean);
create or replace function public.top_candidates_books(p_club uuid, with_voters boolean)
returns json language sql stable security definer set search_path = '' as $$
  with live as (
    select r.member_id, r.position, r.book_id, cm.display_name as name
    from public.ranks r
    join public.books b on b.id = r.book_id
    join public.club_members cm on cm.club_id = p_club and cm.member_id = r.member_id
    where r.club_id = p_club and b.status = 'suggested' and b.deleted_at is null and not cm.hidden
      and not public.owns_book(r.member_id, b.added_by)
  ), complete as (
    select l.member_id from live l group by l.member_id
    having count(*) >= least(3, (select count(*) from public.books k
      where k.club_id = p_club and k.status = 'suggested' and k.deleted_at is null and not public.owns_book(l.member_id, k.added_by)))
  ), counted as (
    select l.*, (case l.position when 1 then 10 when 2 then 8 else 5 end) as pts
    from live l where l.member_id in (select member_id from complete)
  ), tally as (
    select b.id, b.title, b.author, b.cover_url,
           coalesce(sum(c.pts), 0) as points,
           count(c.member_id) filter (where c.position = 1) as firsts
    from public.books b left join counted c on c.book_id = b.id
    where b.club_id = p_club and b.status = 'suggested' and b.deleted_at is null
    group by b.id, b.title, b.author, b.cover_url
  ), scored as (
    select t.*,
           case when t.points = 0 then null
                else round(t.points * 100.0 / ((select count(*) from complete) * 10))::int end as score,
           rank() over (order by t.points desc, t.firsts desc) as place
    from tally t
  )
  select coalesce(json_agg(
    case when with_voters then json_build_object(
      'id', s.id, 'title', s.title, 'author', s.author, 'cover_url', s.cover_url,
      'points', s.points, 'score', s.score, 'place', s.place, 'firsts', s.firsts,
      'voters', coalesce((select json_agg(json_build_object(
          'name', l.name, 'position', l.position,
          'counted', l.member_id in (select member_id from complete)) order by l.position, l.name)
        from live l where l.book_id = s.id), '[]'::json))
    else json_build_object(
      'id', s.id, 'title', s.title, 'author', s.author, 'cover_url', s.cover_url,
      'score', s.score, 'place', s.place) end
    order by s.place, s.title), '[]'::json)
  from scored s;
$$;
revoke execute on function public.top_candidates_books(uuid, boolean) from public, anon, authenticated;

drop function public.admin_results();
create or replace function public.admin_results(p_club uuid)
returns json language plpgsql stable security definer set search_path = '' as $$
declare
  result json;
begin
  if not public.is_admin(p_club) then raise exception 'NOT_ADMIN' using errcode = 'P0001'; end if;
  with live as (
    select r.member_id, r.position, r.book_id
    from public.ranks r
    join public.books b on b.id = r.book_id
    join public.club_members cm on cm.club_id = p_club and cm.member_id = r.member_id
    where r.club_id = p_club and b.status = 'suggested' and b.deleted_at is null and not cm.hidden
      and not public.owns_book(r.member_id, b.added_by)
  ), complete as (
    select l.member_id from live l group by l.member_id
    having count(*) >= least(3, (select count(*) from public.books k
      where k.club_id = p_club and k.status = 'suggested' and k.deleted_at is null and not public.owns_book(l.member_id, k.added_by)))
  )
  select json_build_object(
    'books', public.top_candidates_books(p_club, true),
    'people', coalesce((
      select json_agg(p order by p.name) from (
        select cm.display_name as name,
               cm.member_id in (select member_id from complete) as complete,
               coalesce((select json_agg(json_build_object('id', b.id, 'title', b.title, 'cover_url', b.cover_url) order by l.position)
                         from live l join public.books b on b.id = l.book_id where l.member_id = cm.member_id), '[]'::json) as ranking
        from public.club_members cm
        where cm.club_id = p_club and not cm.hidden
      ) p), '[]'::json),
    'needed', least(3, (select count(*) from public.books where club_id = p_club and status = 'suggested' and deleted_at is null))
  ) into result;
  return result;
end;
$$;

drop function public.club_results();
create or replace function public.club_results(p_club uuid)
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_club_member(p_club) then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  return json_build_object('books', public.top_candidates_books(p_club, false));
end;
$$;

revoke execute on function public.admin_results(uuid), public.club_results(uuid),
  public.start_reading(uuid), public.finish_reading(uuid), public.move_back(uuid, text),
  public.set_ranking(uuid[], uuid) from public, anon;
grant execute on function public.admin_results(uuid), public.club_results(uuid),
  public.start_reading(uuid), public.finish_reading(uuid), public.move_back(uuid, text),
  public.set_ranking(uuid[], uuid) to authenticated;

-- ---------- Members, per club ----------

drop function public.list_members();
create or replace function public.list_members(p_club uuid)
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  return coalesce((select json_agg(json_build_object('id', cm.member_id, 'name', cm.display_name, 'role', cm.role,
      'me', cm.member_id = public.current_member(), 'locked', m.locked_until is not null and m.locked_until > now())
      order by cm.display_name)
    from public.club_members cm join public.members m on m.id = cm.member_id
    where cm.club_id = p_club and not cm.hidden), '[]'::json);
end;
$$;

drop function public.set_member_role(uuid, text);
create or replace function public.set_member_role(p_club uuid, p_member uuid, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  was text;
begin
  if not public.is_admin(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if p_role not in ('reader', 'moderator', 'admin') then raise exception 'BAD_ROLE' using errcode = 'P0001'; end if;
  if p_member = public.current_member() then raise exception 'NOT_YOURSELF' using errcode = 'P0001'; end if;
  select role into was from public.club_members where club_id = p_club and member_id = p_member for update;
  if not found then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if was = p_role then return; end if;
  update public.club_members set role = p_role where club_id = p_club and member_id = p_member;
  perform public.log_history('role', null, jsonb_build_object('member', public.name_in(p_club, p_member),
    'from', was, 'to', p_role), p_club);
end;
$$;

-- A PIN opens every club its person is in, so an admin may only reset it for
-- someone whose every club they manage.
drop function public.reset_member_pin(uuid, text);
create or replace function public.reset_member_pin(p_club uuid, p_member uuid, p_pin text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.club_members where club_id = p_club and member_id = p_member) then
    raise exception 'NO_MEMBER' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.club_members cm where cm.member_id = p_member and not public.is_admin(cm.club_id)) then
    raise exception 'OTHER_CLUBS' using errcode = 'P0001';
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then raise exception 'BAD_PIN' using errcode = 'P0001'; end if;
  update public.members
     set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf')), failed_attempts = 0, locked_until = null
   where id = p_member;
  perform public.log_history('pin_reset', null, jsonb_build_object('member', public.name_in(p_club, p_member)), p_club);
end;
$$;

-- Removing someone from a club takes their top 3 and ratings there with it.
-- Books they suggested stay. Someone left in no club at all is deleted.
drop function public.remove_member(uuid);
create or replace function public.remove_member(p_club uuid, p_member uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  gone text;
begin
  if not public.is_admin(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if p_member = public.current_member() then raise exception 'NOT_YOURSELF' using errcode = 'P0001'; end if;
  delete from public.club_members where club_id = p_club and member_id = p_member returning display_name into gone;
  if gone is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  delete from public.ranks where club_id = p_club and member_id = p_member;
  delete from public.ratings r using public.books b where b.id = r.book_id and b.club_id = p_club and r.member_id = p_member;
  delete from public.session_quotes q using public.sessions s, public.books b
   where s.id = q.session_id and b.id = s.book_id and b.club_id = p_club and q.member_id = p_member;
  if not exists (select 1 from public.club_members where member_id = p_member) then
    delete from public.members where id = p_member;
  end if;
  perform public.log_history('member_removed', null, jsonb_build_object('member', gone), p_club);
end;
$$;

drop function public.clear_picks();
create or replace function public.clear_picks(p_club uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  n int;
begin
  if not public.is_admin(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  insert into public.cleared_ranks (member_id, position, book_id, chosen_book, club_id)
  select member_id, position, book_id, null, p_club from public.ranks where club_id = p_club;
  select count(distinct member_id) into n from public.ranks where club_id = p_club;
  delete from public.ranks where club_id = p_club;
  perform public.log_history('picks_cleared', null, jsonb_build_object('lists', n), p_club);
end;
$$;

-- Your name in one club. Unique there, ignoring case and spaces at the ends.
drop function public.rename_member(text);
create or replace function public.rename_member(p_club uuid, p_name text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
  clean text := btrim(coalesce(p_name, ''));
  was text;
begin
  select display_name into was from public.club_members where club_id = p_club and member_id = me;
  if was is null then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  if char_length(clean) < 1 or char_length(clean) > 30 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  if exists (select 1 from public.club_members where club_id = p_club and lower(btrim(display_name)) = lower(clean) and member_id <> me) then
    return json_build_object('ok', false, 'error', 'NAME_TAKEN');
  end if;
  if was = clean then return json_build_object('ok', true, 'member', public.whoami(p_club)); end if;
  update public.club_members set display_name = clean where club_id = p_club and member_id = me;
  perform public.log_history('renamed', null, jsonb_build_object('from', was), p_club);
  return json_build_object('ok', true, 'member', public.whoami(p_club));
end;
$$;

-- A PIN change shows in the History of each of your clubs.
create or replace function public.change_pin(p_old text, p_new text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  m public.members;
  c uuid;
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
  for c in select club_id from public.club_members where member_id = m.id loop
    perform public.log_history('pin_changed', null, '{}'::jsonb, c);
  end loop;
  return json_build_object('ok', true);
end;
$$;

revoke execute on function public.list_members(uuid), public.set_member_role(uuid, uuid, text),
  public.reset_member_pin(uuid, uuid, text), public.remove_member(uuid, uuid), public.clear_picks(uuid),
  public.rename_member(uuid, text) from public, anon;
grant execute on function public.list_members(uuid), public.set_member_role(uuid, uuid, text),
  public.reset_member_pin(uuid, uuid, text), public.remove_member(uuid, uuid), public.clear_picks(uuid),
  public.rename_member(uuid, text) to authenticated;

-- ---------- Next meeting, per club ----------

create or replace function public.book_sessions(p_book uuid)
returns json language sql stable security definer set search_path = '' as $$
  select case when public.is_club_member(public.book_club(p_book)) then json_build_object(
    'members', (select count(*) from public.club_members m where m.club_id = public.book_club(p_book) and not m.hidden),
    'sessions', coalesce((select json_agg(json_build_object(
        'id', s.id, 'meets_at', s.meets_at, 'unit', s.unit, 'from_n', s.from_n, 'to_n', s.to_n,
        'ask', s.ask, 'ask_member', s.ask_member, 'ask_name', public.name_in(b.club_id, s.ask_member), 'ask_text', s.ask_text,
        'quotes', (select count(*) from public.session_quotes q where q.session_id = s.id),
        'quoted_by', coalesce((select json_agg(public.name_in(b.club_id, q.member_id) order by q.created_at)
            from public.session_quotes q where q.session_id = s.id), '[]'::json),
        'mine', exists (select 1 from public.session_quotes q
            where q.session_id = s.id and q.member_id = public.current_member()),
        'shown', public.quotes_open(s))
      order by s.meets_at)
      from public.sessions s join public.books b on b.id = s.book_id
      where s.book_id = p_book), '[]'::json)) end;
$$;

create or replace function public.session_quotes(p_session uuid)
returns json language sql stable security definer set search_path = '' as $$
  select coalesce((select json_agg(json_build_object('name', public.name_in(b.club_id, q.member_id), 'text', q.text, 'page', q.page,
          'mine', q.member_id = public.current_member())
        order by (q.member_id = public.current_member()) desc, q.created_at)
      from public.session_quotes q
      join public.sessions s on s.id = q.session_id
      join public.books b on b.id = s.book_id
      where q.session_id = p_session and public.is_club_member(b.club_id)
        and (public.quotes_open(s) or q.member_id = public.current_member())), '[]'::json);
$$;

drop function public.session_members();
create or replace function public.session_members(p_club uuid)
returns json language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_moderator(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  return coalesce((select json_agg(json_build_object('id', m.member_id, 'name', m.display_name) order by m.display_name)
    from public.club_members m where m.club_id = p_club and not m.hidden), '[]'::json);
end;
$$;

create or replace function public.save_session(
  p_session uuid, p_book uuid, p_meets_at timestamptz, p_unit text, p_from int, p_to int,
  p_ask text default 'none', p_ask_member uuid default null, p_ask_text text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  sid uuid;
  club uuid := public.book_club(p_book);
begin
  if not public.is_moderator(club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'reading' and deleted_at is null) then
    raise exception 'NOT_READING' using errcode = 'P0001';
  end if;
  if p_ask = 'task' and (p_ask_member is null
      or not exists (select 1 from public.club_members where club_id = club and member_id = p_ask_member)) then
    raise exception 'NO_MEMBER' using errcode = 'P0001';
  end if;
  if p_ask <> 'task' then p_ask_member := null; p_ask_text := null; end if;
  p_ask_text := nullif(btrim(p_ask_text), '');

  if p_session is null then
    insert into public.sessions (book_id, meets_at, unit, from_n, to_n, ask, ask_member, ask_text, created_by)
    values (p_book, p_meets_at, p_unit, p_from, p_to, p_ask, p_ask_member, p_ask_text, public.current_member())
    returning id into sid;
    perform public.log_history('session_planned', p_book, jsonb_build_object('meets_at', p_meets_at, 'unit', p_unit, 'to', p_to));
  else
    update public.sessions set meets_at = p_meets_at, unit = p_unit, from_n = p_from, to_n = p_to,
      ask = p_ask, ask_member = p_ask_member, ask_text = p_ask_text
     where id = p_session and book_id = p_book
    returning id into sid;
    if sid is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
    if p_ask <> 'quote' then delete from public.session_quotes where session_id = sid; end if;
    perform public.log_history('session_changed', p_book, jsonb_build_object('meets_at', p_meets_at, 'unit', p_unit, 'to', p_to));
  end if;
  return sid;
end;
$$;

create or replace function public.remove_session(p_session uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  s public.sessions;
begin
  select * into s from public.sessions where id = p_session;
  if s.id is null then return; end if;
  if not public.is_moderator(public.book_club(s.book_id)) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  delete from public.sessions where id = p_session;
  perform public.log_history('session_removed', s.book_id, jsonb_build_object('meets_at', s.meets_at));
end;
$$;

create or replace function public.set_quote(p_session uuid, p_text text, p_page int default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.sessions s join public.books b on b.id = s.book_id
                 where s.id = p_session and s.ask = 'quote' and b.status = 'reading' and b.deleted_at is null
                   and public.is_club_member(b.club_id)) then
    raise exception 'NOT_ASKED' using errcode = 'P0001';
  end if;
  if (select public.quotes_open(s) from public.sessions s where s.id = p_session) then
    raise exception 'QUOTES_SHOWN' using errcode = 'P0001';
  end if;
  insert into public.session_quotes (session_id, member_id, text, page)
  values (p_session, me, btrim(p_text), p_page)
  on conflict (session_id, member_id) do update set text = excluded.text, page = excluded.page;
end;
$$;

create or replace function public.show_quotes(p_session uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  s public.sessions;
begin
  select * into s from public.sessions where id = p_session;
  if s.id is null then return; end if;
  if not public.is_moderator(public.book_club(s.book_id)) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.sessions set quotes_shown_at = coalesce(quotes_shown_at, now())
   where id = p_session and ask = 'quote' returning * into s;
  if s.id is not null then
    perform public.log_history('quotes_shown', s.book_id, jsonb_build_object('meets_at', s.meets_at));
  end if;
end;
$$;

revoke execute on function public.book_sessions(uuid), public.session_members(uuid) from public, anon;
grant execute on function public.book_sessions(uuid), public.session_members(uuid) to authenticated;

-- ---------- photos for badges and banners ----------
-- A public bucket; each club's photos sit under its id, and only people who
-- manage the club can add or replace them. The app shrinks a photo before it
-- uploads it (512 px for a badge, 1600 px wide for a banner).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('club-photos', 'club-photos', true, 1048576, array['image/jpeg', 'image/webp', 'image/png'])
on conflict (id) do nothing;

create or replace function public.can_manage_photo(p_name text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  club uuid;
begin
  begin
    club := split_part(p_name, '/', 1)::uuid;
  exception when others then
    return false;
  end;
  return public.is_admin(club);
end;
$$;
revoke execute on function public.can_manage_photo(text) from public, anon;
grant execute on function public.can_manage_photo(text) to authenticated;

create policy "Club admins add club photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'club-photos' and (select public.can_manage_photo(name)));
create policy "Club admins replace club photos" on storage.objects for update to authenticated
  using (bucket_id = 'club-photos' and (select public.can_manage_photo(name)))
  with check (bucket_id = 'club-photos' and (select public.can_manage_photo(name)));
create policy "Club admins remove club photos" on storage.objects for delete to authenticated
  using (bucket_id = 'club-photos' and (select public.can_manage_photo(name)));

-- A club's new name or look reaches open pages live.
alter publication supabase_realtime add table public.clubs;
