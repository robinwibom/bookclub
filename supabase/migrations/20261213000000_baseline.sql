-- Merly: the whole database as it stands on 2026-12-13.
--
-- This one file replaces the 26 step-by-step files that built it (schema.sql, ranking.sql, roles.sql,
-- clubs.sql, and so on). It was read back from the live database, so it is what production is,
-- and it was run on an empty scratch Postgres and compared with production (same tables, columns,
-- constraints, indexes, policies, triggers, grants and function bodies).
--
-- New database changes go in NEW migration files placed after this one (see docs/database.md).
-- GitHub applies them: the dev branch to staging, main to production after approval.
-- Never edit this file again for a change that is already live.
--
-- A new project needs, after running this once:
--  * the pin pepper in Vault: select vault.create_secret('<saved value>', 'pin_pepper');
--  * the first admin: insert into public.service_admins (member_id) select id from public.members where username = '<yours>';
--  * Edge Function secret HARDCOVER_TOKEN (see docs/maintaining.md).

set check_function_bodies = off;

-- ---------- extensions and schemas ----------
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists pg_cron;
create extension if not exists supabase_vault with schema vault;
create schema if not exists private;

revoke all on schema private from public, anon, authenticated;

-- ---------- sequences ----------

-- ---------- tables ----------
create table private.rate_events (
  "user_id" uuid not null,
  "kind" text not null,
  "at" timestamp with time zone default now() not null
);
create table public.books (
  "id" uuid default gen_random_uuid() not null,
  "title" text not null,
  "author" text,
  "pitch" text,
  "link" text,
  "cover_url" text,
  "added_by" uuid default auth.uid() not null,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null,
  "deleted_at" timestamp with time zone,
  "status" text default 'suggested'::text not null,
  "started_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "hc_rating" numeric(3,2),
  "hc_ratings_count" integer,
  "hc_url" text,
  "description" text,
  "pages" integer,
  "cover_color" text,
  "club_id" uuid not null
);
create table public.cleared_ranks (
  "member_id" uuid not null,
  "position" smallint not null,
  "book_id" uuid not null,
  "chosen_book" uuid,
  "cleared_at" timestamp with time zone default now() not null,
  "club_id" uuid
);
create table public.club_members (
  "club_id" uuid not null,
  "member_id" uuid not null,
  "display_name" text not null,
  "role" text default 'reader'::text not null,
  "hidden" boolean default false not null,
  "joined_at" timestamp with time zone default now() not null
);
create table public.clubs (
  "id" uuid default gen_random_uuid() not null,
  "slug" text not null,
  "name" text not null,
  "colour" text default '#7a3e22'::text,
  "badge" text default 'symbol'::text not null,
  "symbol" text default 'book'::text not null,
  "badge_url" text,
  "banner" text default 'covers'::text not null,
  "banner_url" text,
  "invite_code" text not null,
  "created_by" uuid,
  "created_at" timestamp with time zone default now() not null,
  "suspended_at" timestamp with time zone
);
create table public.history (
  "id" bigint generated always as identity not null,
  "at" timestamp with time zone default now() not null,
  "member_id" uuid,
  "who" text,
  "action" text not null,
  "book_id" uuid,
  "book" text,
  "detail" jsonb default '{}'::jsonb not null,
  "club_id" uuid not null
);
create table public.member_devices (
  "user_id" uuid not null,
  "member_id" uuid not null,
  "linked_at" timestamp with time zone default now() not null
);
create table public.members (
  "id" uuid default gen_random_uuid() not null,
  "username" text not null,
  "pin_hash" text not null,
  "failed_attempts" integer default 0 not null,
  "locked_until" timestamp with time zone,
  "created_at" timestamp with time zone default now() not null,
  "hidden" boolean default false not null,
  "role" text default 'reader'::text not null,
  "must_change_pin" boolean default false not null,
  "pin_peppered" boolean default false not null,
  "lock_level" integer default 0 not null,
  "avatar_colour" text,
  "avatar_url" text
);
create table public.pin_requests (
  "id" uuid default gen_random_uuid() not null,
  "member_id" uuid not null,
  "created_at" timestamp with time zone default now() not null,
  "expires_at" timestamp with time zone default (now() + '7 days'::interval) not null,
  "status" text default 'open'::text not null,
  "decided_by" uuid,
  "decided_at" timestamp with time zone
);
create table public.ranks (
  "member_id" uuid not null,
  "position" smallint not null,
  "book_id" uuid not null,
  "updated_at" timestamp with time zone default now() not null,
  "club_id" uuid not null
);
create table public.ratings (
  "member_id" uuid not null,
  "book_id" uuid not null,
  "score" numeric(2,1),
  "skipped" boolean default false not null,
  "updated_at" timestamp with time zone default now() not null
);
create table public.read_marks (
  "device_id" uuid default auth.uid() not null,
  "book_id" uuid not null,
  "created_at" timestamp with time zone default now() not null
);
create table public.reports (
  "id" uuid default gen_random_uuid() not null,
  "club_id" uuid not null,
  "reporter" uuid,
  "reason" text not null,
  "note" text,
  "status" text default 'open'::text not null,
  "created_at" timestamp with time zone default now() not null
);
create table public.service_admins (
  "member_id" uuid not null,
  "added_at" timestamp with time zone default now() not null,
  "unlocked_until" timestamp with time zone
);
create table public.session_quotes (
  "session_id" uuid not null,
  "member_id" uuid not null,
  "text" text not null,
  "page" integer,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null
);
create table public.session_rsvps (
  "session_id" uuid not null,
  "member_id" uuid not null,
  "going" boolean not null,
  "updated_at" timestamp with time zone default now() not null
);
create table public.sessions (
  "id" uuid default gen_random_uuid() not null,
  "book_id" uuid not null,
  "meets_at" timestamp with time zone not null,
  "unit" text default 'pages'::text not null,
  "from_n" integer,
  "to_n" integer not null,
  "ask" text default 'none'::text not null,
  "ask_member" uuid,
  "ask_text" text,
  "created_by" uuid,
  "quotes_shown_at" timestamp with time zone,
  "created_at" timestamp with time zone default now() not null,
  "updated_at" timestamp with time zone default now() not null
);

-- ---------- constraints and indexes ----------
alter table public.books add constraint "books_pkey" PRIMARY KEY (id);
alter table public.club_members add constraint "club_members_pkey" PRIMARY KEY (club_id, member_id);
alter table public.clubs add constraint "clubs_pkey" PRIMARY KEY (id);
alter table public.history add constraint "history_pkey" PRIMARY KEY (id);
alter table public.member_devices add constraint "member_devices_pkey" PRIMARY KEY (user_id);
alter table public.members add constraint "members_pkey" PRIMARY KEY (id);
alter table public.pin_requests add constraint "pin_requests_pkey" PRIMARY KEY (id);
alter table public.ranks add constraint "ranks_pkey" PRIMARY KEY (member_id, club_id, "position");
alter table public.ratings add constraint "ratings_pkey" PRIMARY KEY (member_id, book_id);
alter table public.read_marks add constraint "read_marks_pkey" PRIMARY KEY (device_id, book_id);
alter table public.reports add constraint "reports_pkey" PRIMARY KEY (id);
alter table public.service_admins add constraint "service_admins_pkey" PRIMARY KEY (member_id);
alter table public.session_quotes add constraint "session_quotes_pkey" PRIMARY KEY (session_id, member_id);
alter table public.session_rsvps add constraint "session_rsvps_pkey" PRIMARY KEY (session_id, member_id);
alter table public.sessions add constraint "sessions_pkey" PRIMARY KEY (id);
alter table public.clubs add constraint "clubs_invite_code_key" UNIQUE (invite_code);
alter table public.clubs add constraint "clubs_slug_key" UNIQUE (slug);
alter table public.ranks add constraint "ranks_member_id_book_id_key" UNIQUE (member_id, book_id);
alter table public.books add constraint "books_author_check" CHECK (((author IS NULL) OR (char_length(author) <= 200)));
alter table public.books add constraint "books_cover_color_check" CHECK (((cover_color IS NULL) OR (cover_color ~ '^(#[0-9a-f]{6}|none)$'::text)));
alter table public.books add constraint "books_cover_url_check" CHECK (((cover_url IS NULL) OR ((char_length(cover_url) <= 500) AND (cover_url ~ '^https://(covers\.openlibrary\.org|assets\.hardcover\.app)/'::text))));
alter table public.books add constraint "books_description_check" CHECK (((description IS NULL) OR (char_length(description) <= 5000)));
alter table public.books add constraint "books_hc_rating_check" CHECK (((hc_rating IS NULL) OR ((hc_rating >= (0)::numeric) AND (hc_rating <= (5)::numeric))));
alter table public.books add constraint "books_hc_ratings_count_check" CHECK (((hc_ratings_count IS NULL) OR (hc_ratings_count >= 0)));
alter table public.books add constraint "books_hc_url_check" CHECK (((hc_url IS NULL) OR ((hc_url ~ '^https://hardcover\.app/'::text) AND (char_length(hc_url) <= 500))));
alter table public.books add constraint "books_link_check" CHECK (((link IS NULL) OR ((link ~ '^https://'::text) AND (char_length(link) <= 500))));
alter table public.books add constraint "books_pages_check" CHECK (((pages IS NULL) OR ((pages >= 1) AND (pages <= 20000))));
alter table public.books add constraint "books_pitch_check" CHECK (((pitch IS NULL) OR (char_length(pitch) <= 1000)));
alter table public.books add constraint "books_status_check" CHECK ((status = ANY (ARRAY['suggested'::text, 'reading'::text, 'read'::text])));
alter table public.books add constraint "books_title_check" CHECK (((char_length(btrim(title)) >= 1) AND (char_length(btrim(title)) <= 200)));
alter table public.club_members add constraint "club_members_display_name_check" CHECK (((char_length(btrim(display_name)) >= 1) AND (char_length(btrim(display_name)) <= 30)));
alter table public.club_members add constraint "club_members_role_check" CHECK ((role = ANY (ARRAY['reader'::text, 'moderator'::text, 'organiser'::text])));
alter table public.clubs add constraint "clubs_badge_check" CHECK ((badge = ANY (ARRAY['symbol'::text, 'photo'::text])));
alter table public.clubs add constraint "clubs_badge_url_check" CHECK (((badge_url IS NULL) OR (badge_url ~ '^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/club-photos/'::text)));
alter table public.clubs add constraint "clubs_banner_check" CHECK ((banner = ANY (ARRAY['covers'::text, 'photo'::text])));
alter table public.clubs add constraint "clubs_banner_url_check" CHECK (((banner_url IS NULL) OR (banner_url ~ '^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/club-photos/'::text)));
alter table public.clubs add constraint "clubs_check" CHECK (((badge = 'symbol'::text) OR (badge_url IS NOT NULL)));
alter table public.clubs add constraint "clubs_check1" CHECK (((banner = 'covers'::text) OR (banner_url IS NOT NULL)));
alter table public.clubs add constraint "clubs_colour_check" CHECK ((colour ~ '^#[0-9a-f]{6}$'::text));
alter table public.clubs add constraint "clubs_name_check" CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 40)));
alter table public.clubs add constraint "clubs_slug_check" CHECK (((slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text) AND ((char_length(slug) >= 2) AND (char_length(slug) <= 48))));
alter table public.clubs add constraint "clubs_symbol_check" CHECK ((symbol = ANY (ARRAY['book'::text, 'moon'::text, 'cup'::text, 'leaf'::text, 'star'::text, 'bookmarked'::text, 'bookmark'::text, 'glasses'::text, 'feather'::text, 'sparkles'::text, 'wand'::text, 'rocket'::text, 'telescope'::text, 'swords'::text, 'puzzle'::text, 'crown'::text, 'ghost'::text, 'heart'::text])));
alter table public.members add constraint "members_avatar_colour_check" CHECK ((avatar_colour ~ '^#[0-9a-f]{6}$'::text));
alter table public.members add constraint "members_avatar_url_check" CHECK (((avatar_url IS NULL) OR (avatar_url ~ (('^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/profile-photos/'::text || (id)::text) || '/avatar\.jpg\?v=[0-9]+$'::text))));
alter table public.members add constraint "members_role_check" CHECK ((role = ANY (ARRAY['reader'::text, 'moderator'::text, 'organiser'::text])));
alter table public.members add constraint "members_username_check" CHECK ((username ~ '^[a-z0-9._-]{3,20}$'::text));
alter table public.pin_requests add constraint "pin_requests_status_check" CHECK ((status = ANY (ARRAY['open'::text, 'confirmed'::text, 'declined'::text, 'done'::text, 'expired'::text])));
alter table public.ranks add constraint "ranks_position_check" CHECK ((("position" >= 1) AND ("position" <= 3)));
alter table public.ratings add constraint "ratings_check" CHECK (((score IS NULL) = skipped));
alter table public.ratings add constraint "ratings_score_check" CHECK ((((score >= (0)::numeric) AND (score <= (5)::numeric)) AND ((score * (2)::numeric) = trunc((score * (2)::numeric)))));
alter table public.reports add constraint "reports_note_check" CHECK (((note IS NULL) OR (char_length(note) <= 300)));
alter table public.reports add constraint "reports_reason_check" CHECK ((reason = ANY (ARRAY['photo'::text, 'content'::text, 'spam'::text, 'other'::text])));
alter table public.reports add constraint "reports_status_check" CHECK ((status = ANY (ARRAY['open'::text, 'handled'::text])));
alter table public.session_quotes add constraint "session_quotes_page_check" CHECK (((page IS NULL) OR ((page >= 1) AND (page <= 100000))));
alter table public.session_quotes add constraint "session_quotes_text_check" CHECK (((char_length(btrim(text)) >= 1) AND (char_length(btrim(text)) <= 500)));
alter table public.sessions add constraint "sessions_ask_check" CHECK ((ask = ANY (ARRAY['none'::text, 'quote'::text, 'task'::text])));
alter table public.sessions add constraint "sessions_ask_text_check" CHECK (((ask_text IS NULL) OR ((char_length(btrim(ask_text)) >= 1) AND (char_length(btrim(ask_text)) <= 80))));
alter table public.sessions add constraint "sessions_check" CHECK (((from_n IS NULL) OR (from_n <= to_n)));
alter table public.sessions add constraint "sessions_check1" CHECK (((ask = 'task'::text) OR ((ask_member IS NULL) AND (ask_text IS NULL))));
alter table public.sessions add constraint "sessions_from_n_check" CHECK (((from_n IS NULL) OR (from_n >= 1)));
alter table public.sessions add constraint "sessions_to_n_check" CHECK (((to_n >= 1) AND (to_n <= 100000)));
alter table public.sessions add constraint "sessions_unit_check" CHECK ((unit = ANY (ARRAY['pages'::text, 'chapters'::text])));
alter table private.rate_events add constraint "rate_events_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
alter table public.books add constraint "books_club_id_fkey" FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE;
alter table public.club_members add constraint "club_members_club_id_fkey" FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE;
alter table public.club_members add constraint "club_members_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE;
alter table public.clubs add constraint "clubs_created_by_fkey" FOREIGN KEY (created_by) REFERENCES members(id) ON DELETE SET NULL;
alter table public.history add constraint "history_club_id_fkey" FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE;
alter table public.member_devices add constraint "member_devices_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE;
alter table public.pin_requests add constraint "pin_requests_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES members(id) ON DELETE SET NULL;
alter table public.pin_requests add constraint "pin_requests_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE;
alter table public.ranks add constraint "ranks_book_id_fkey" FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE;
alter table public.ranks add constraint "ranks_club_id_fkey" FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE;
alter table public.ranks add constraint "ranks_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE;
alter table public.ratings add constraint "ratings_book_id_fkey" FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE;
alter table public.ratings add constraint "ratings_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE;
alter table public.read_marks add constraint "read_marks_book_id_fkey" FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE;
alter table public.reports add constraint "reports_club_id_fkey" FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE;
alter table public.reports add constraint "reports_reporter_fkey" FOREIGN KEY (reporter) REFERENCES members(id) ON DELETE SET NULL;
alter table public.service_admins add constraint "service_admins_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE;
alter table public.session_quotes add constraint "session_quotes_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE;
alter table public.session_quotes add constraint "session_quotes_session_id_fkey" FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
alter table public.session_rsvps add constraint "session_rsvps_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE;
alter table public.session_rsvps add constraint "session_rsvps_session_id_fkey" FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
alter table public.sessions add constraint "sessions_ask_member_fkey" FOREIGN KEY (ask_member) REFERENCES members(id) ON DELETE SET NULL;
alter table public.sessions add constraint "sessions_book_id_fkey" FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE;
alter table public.sessions add constraint "sessions_created_by_fkey" FOREIGN KEY (created_by) REFERENCES members(id) ON DELETE SET NULL;
CREATE INDEX rate_events_lookup ON private.rate_events USING btree (user_id, kind, at);
CREATE INDEX books_club_idx ON public.books USING btree (club_id, status);
CREATE UNIQUE INDEX books_one_reading ON public.books USING btree (club_id) WHERE ((status = 'reading'::text) AND (deleted_at IS NULL));
CREATE INDEX club_members_member_idx ON public.club_members USING btree (member_id);
CREATE UNIQUE INDEX club_members_name_unique ON public.club_members USING btree (club_id, lower(btrim(display_name)));
CREATE INDEX history_at_idx ON public.history USING btree (at DESC);
CREATE INDEX history_club_at_idx ON public.history USING btree (club_id, at DESC);
CREATE UNIQUE INDEX members_username_key ON public.members USING btree (username);
CREATE UNIQUE INDEX pin_requests_one_open ON public.pin_requests USING btree (member_id) WHERE (status = ANY (ARRAY['open'::text, 'confirmed'::text]));
CREATE INDEX ratings_book_id_idx ON public.ratings USING btree (book_id);
CREATE INDEX read_marks_book_id_idx ON public.read_marks USING btree (book_id);
CREATE UNIQUE INDEX reports_one_open ON public.reports USING btree (club_id, reporter) WHERE (status = 'open'::text);
CREATE INDEX sessions_book_idx ON public.sessions USING btree (book_id, meets_at);

-- ---------- functions ----------
CREATE OR REPLACE FUNCTION private.erase_in_club(p_club uuid, p_member uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  dn text := public.name_in(p_club, p_member);
begin
  delete from public.ranks where club_id = p_club and member_id = p_member;
  delete from public.cleared_ranks where club_id = p_club and member_id = p_member;
  delete from public.ratings r using public.books b
   where b.id = r.book_id and b.club_id = p_club and r.member_id = p_member;
  delete from public.session_quotes q using public.sessions s, public.books b
   where s.id = q.session_id and b.id = s.book_id and b.club_id = p_club and q.member_id = p_member;
  update public.books set added_by = '00000000-0000-0000-0000-000000000000'
   where club_id = p_club and added_by in (select user_id from public.member_devices where member_id = p_member);
  update public.sessions s set
         created_by = case when s.created_by = p_member then null else s.created_by end,
         ask = case when s.ask_member = p_member then 'none' else s.ask end,
         ask_text = case when s.ask_member = p_member then null else s.ask_text end,
         ask_member = case when s.ask_member = p_member then null else s.ask_member end
    from public.books b
   where b.id = s.book_id and b.club_id = p_club and (s.created_by = p_member or s.ask_member = p_member);
  if dn is not null then
    update public.history set detail = jsonb_set(detail, '{member}', '"Former member"')
     where club_id = p_club and detail ? 'member' and detail->>'member' = dn;
  end if;
  update public.history set who = 'Former member', member_id = null, detail = detail - 'from'
   where club_id = p_club and member_id = p_member;
  delete from public.club_members where club_id = p_club and member_id = p_member;
end;
$function$;

CREATE OR REPLACE FUNCTION private.erase_member(p_member uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c record;
  uids uuid[];
begin
  select coalesce(array_agg(user_id), '{}') into uids from public.member_devices where member_id = p_member;
  for c in select club_id from public.club_members where member_id = p_member loop
    perform private.erase_in_club(c.club_id, p_member);
    if not exists (select 1 from public.club_members where club_id = c.club_id) then
      delete from public.clubs where id = c.club_id;
    end if;
  end loop;
  update public.history set who = 'Former member', member_id = null where member_id = p_member;
  delete from public.members where id = p_member;
  delete from auth.users where id = any (uids);
end;
$function$;

CREATE OR REPLACE FUNCTION private.hash_pin(p_pin text)
 RETURNS text
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ select extensions.crypt(encode(extensions.hmac(p_pin, private.pin_pepper(), 'sha256'), 'hex'), extensions.gen_salt('bf')); $function$;

CREATE OR REPLACE FUNCTION private.lock_minutes(p_until timestamp with time zone)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ select greatest(1, ceil(extract(epoch from (p_until - now())) / 60))::int; $function$;

CREATE OR REPLACE FUNCTION private.nightly_cleanup()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  delete from public.history where at < now() - interval '12 months';
  delete from public.cleared_ranks where cleared_at < now() - interval '12 months';
  delete from public.pin_requests where created_at < now() - interval '30 days';
  delete from public.reports where status = 'handled' and created_at < now() - interval '90 days';
  delete from private.rate_events where at < now() - interval '1 day';
  delete from auth.users u
   where u.is_anonymous and u.created_at < now() - interval '7 days'
     and not exists (select 1 from public.member_devices d where d.user_id = u.id);
end;
$function$;

CREATE OR REPLACE FUNCTION private.pin_failed(p_member uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  update public.members
     set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
         locked_until = case when failed_attempts + 1 >= 5
           then now() + case lock_level when 0 then interval '15 minutes' when 1 then interval '1 hour' else interval '24 hours' end
           else locked_until end,
         lock_level = case when failed_attempts + 1 >= 5 then least(lock_level + 1, 2) else lock_level end
   where id = p_member;
$function$;

CREATE OR REPLACE FUNCTION private.pin_good(p_member uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ update public.members set failed_attempts = 0, locked_until = null, lock_level = 0 where id = p_member; $function$;

CREATE OR REPLACE FUNCTION private.pin_ok(p_member uuid, p_pin text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.members;
  ok boolean;
begin
  select * into m from public.members where id = p_member;
  if not found or coalesce(p_pin, '') !~ '^[0-9]{4}$' then return false; end if;
  if m.pin_peppered then
    ok := extensions.crypt(encode(extensions.hmac(p_pin, private.pin_pepper(), 'sha256'), 'hex'), m.pin_hash) = m.pin_hash;
  else
    ok := extensions.crypt(p_pin, m.pin_hash) = m.pin_hash;
    if ok then
      update public.members set pin_hash = private.hash_pin(p_pin), pin_peppered = true where id = p_member;
    end if;
  end if;
  return ok;
end;
$function$;

CREATE OR REPLACE FUNCTION private.pin_pepper()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select decrypted_secret from vault.decrypted_secrets where name = 'pin_pepper'; $function$;

CREATE OR REPLACE FUNCTION private.rate_blocked(p_kind text, p_max integer, p_window interval)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select count(*) >= p_max from private.rate_events
   where user_id = auth.uid() and kind = p_kind and at > now() - p_window;
$function$;

CREATE OR REPLACE FUNCTION private.rate_hit(p_kind text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null then return; end if;
  insert into private.rate_events (user_id, kind) values (auth.uid(), p_kind);
  delete from private.rate_events where user_id = auth.uid() and at < now() - interval '1 day';
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_clear_club_photos(p_club uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  update public.clubs set badge = 'symbol', badge_url = null, banner = 'covers', banner_url = null where id = p_club;
  if not found then return json_build_object('ok', false, 'error', 'NO_CLUB'); end if;
  return json_build_object('ok', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_delete_account(p_username text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.members;
  c record;
  heir uuid;
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  select * into m from public.members where username = lower(btrim(coalesce(p_username, ''))) for update;
  if not found then return json_build_object('ok', false, 'error', 'NO_ACCOUNT'); end if;
  if exists (select 1 from public.service_admins where member_id = m.id) then
    return json_build_object('ok', false, 'error', 'IS_ADMIN');
  end if;
  for c in
    select cm.club_id, cm.display_name from public.club_members cm
     where cm.member_id = m.id and cm.role = 'organiser'
       and exists (select 1 from public.club_members o where o.club_id = cm.club_id and o.member_id <> m.id)
       and not exists (select 1 from public.club_members o where o.club_id = cm.club_id and o.member_id <> m.id and o.role = 'organiser')
  loop
    select o.member_id into heir from public.club_members o
     where o.club_id = c.club_id and o.member_id <> m.id
     order by (o.role = 'moderator') desc, o.joined_at asc limit 1;
    update public.club_members set role = 'organiser' where club_id = c.club_id and member_id = heir;
    insert into public.history (club_id, member_id, who, action, detail)
    values (c.club_id, null, 'Admin', 'role', jsonb_build_object('member', public.name_in(c.club_id, heir), 'to', 'organiser'));
  end loop;
  perform private.erase_member(m.id);
  return json_build_object('ok', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_find(p_username text)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.members;
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  select * into m from public.members where username = lower(btrim(coalesce(p_username, '')));
  if not found then return json_build_object('ok', false, 'error', 'NO_ACCOUNT'); end if;
  return json_build_object('ok', true, 'username', m.username, 'created_at', m.created_at,
    'clubs', coalesce((
      select json_agg(json_build_object('club', c.name, 'name', cm.display_name, 'role', cm.role) order by cm.joined_at)
        from public.club_members cm join public.clubs c on c.id = cm.club_id
       where cm.member_id = m.id), '[]'::json));
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_ok()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.service_admins a
     where a.member_id = public.current_member() and a.unlocked_until is not null and a.unlocked_until > now()
  );
$function$;

CREATE OR REPLACE FUNCTION public.admin_rename_username(p_username text, p_new text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  nu text := lower(btrim(coalesce(p_new, '')));
  n int;
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  if nu !~ '^[a-z0-9._-]{3,20}$' then return json_build_object('ok', false, 'error', 'BAD_USERNAME'); end if;
  begin
    update public.members set username = nu where username = lower(btrim(coalesce(p_username, '')));
    get diagnostics n = row_count;
  exception when unique_violation then
    return json_build_object('ok', false, 'error', 'USERNAME_TAKEN');
  end;
  if n = 0 then return json_build_object('ok', false, 'error', 'NO_ACCOUNT'); end if;
  return json_build_object('ok', true, 'username', nu);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_reports()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  return json_build_object(
    'reports', coalesce((
      select json_agg(json_build_object(
        'id', c.id, 'name', c.name, 'suspended', c.suspended_at is not null,
        'count', g.n, 'latest', g.latest,
        'photos', c.badge_url is not null or c.banner_url is not null,
        'members', (select count(*) from public.club_members m where m.club_id = c.id),
        'reasons', g.reasons, 'notes', g.notes) order by g.latest desc)
      from (
        select r.club_id, count(*) as n, max(r.created_at) as latest,
               (select json_object_agg(q.reason, q.k) from (select reason, count(*) k from public.reports
                 where club_id = r.club_id and status = 'open' group by reason) q) as reasons,
               (select json_agg(q2.note order by q2.created_at desc) from (select note, created_at from public.reports
                 where club_id = r.club_id and status = 'open' and note is not null order by created_at desc limit 5) q2) as notes
          from public.reports r where r.status = 'open' group by r.club_id
      ) g join public.clubs c on c.id = g.club_id), '[]'::json),
    'suspended', coalesce((
      select json_agg(json_build_object('id', c.id, 'name', c.name, 'at', c.suspended_at) order by c.suspended_at desc)
        from public.clubs c where c.suspended_at is not null), '[]'::json));
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_requests()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  return coalesce((
    select json_agg(json_build_object('username', m.username, 'status', r.status, 'at', r.created_at,
             'no_organiser', r.status = 'open') order by r.created_at)
      from public.pin_requests r
      join public.members m on m.id = r.member_id
     where r.expires_at > now()
       and (r.status = 'confirmed'
         or (r.status = 'open' and not exists (
              select 1 from public.club_members cm
                join public.club_members o on o.club_id = cm.club_id and o.role = 'organiser' and o.member_id <> cm.member_id
               where cm.member_id = r.member_id)))
  ), '[]'::json);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_reset_pin(p_username text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.members;
  b bytea := extensions.gen_random_bytes(4);
  temp text;
  c record;
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  select * into m from public.members where username = lower(btrim(coalesce(p_username, ''))) for update;
  if not found then return json_build_object('ok', false, 'error', 'NO_ACCOUNT'); end if;
  temp := lpad((((get_byte(b, 0)::bigint * 16777216) + get_byte(b, 1) * 65536 + get_byte(b, 2) * 256 + get_byte(b, 3)) % 10000)::text, 4, '0');
  update public.members
     set pin_hash = private.hash_pin(temp), pin_peppered = true, must_change_pin = true,
         failed_attempts = 0, locked_until = null, lock_level = 0
   where id = m.id;
  update public.pin_requests set status = 'done'
   where member_id = m.id and status in ('open', 'confirmed');
  for c in select club_id, display_name from public.club_members where member_id = m.id loop
    insert into public.history (club_id, member_id, who, action, detail)
    values (c.club_id, null, 'Admin', 'pin_reset', jsonb_build_object('member', c.display_name));
  end loop;
  return json_build_object('ok', true, 'pin', temp);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_resolve_reports(p_club uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  update public.reports set status = 'handled' where club_id = p_club and status = 'open';
  return json_build_object('ok', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_suspend_club(p_club uuid, p_suspend boolean)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.admin_ok() then raise exception 'NOT_UNLOCKED' using errcode = 'P0001'; end if;
  update public.clubs set suspended_at = case when p_suspend then coalesce(suspended_at, now()) else null end
   where id = p_club;
  if not found then return json_build_object('ok', false, 'error', 'NO_CLUB'); end if;
  if p_suspend then update public.reports set status = 'handled' where club_id = p_club and status = 'open'; end if;
  return json_build_object('ok', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_unlock(p_pin text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.members;
begin
  if not public.is_admin() then return json_build_object('ok', false, 'error', 'NOT_ADMIN'); end if;
  select * into m from public.members where id = public.current_member() for update;
  if m.locked_until is not null and m.locked_until > now() then
    return json_build_object('ok', false, 'error', 'LOCKED', 'minutes', private.lock_minutes(m.locked_until));
  end if;
  if not private.pin_ok(m.id, p_pin) then
    perform private.pin_failed(m.id);
    return json_build_object('ok', false, 'error', 'WRONG_PIN');
  end if;
  perform private.pin_good(m.id);
  update public.service_admins set unlocked_until = now() + interval '15 minutes' where member_id = m.id;
  return json_build_object('ok', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.banner_covers(p_club uuid)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(json_agg(c.cover_url order by c.rank, c.at desc), '[]'::json)
  from (
    select b.cover_url, case b.status when 'read' then 1 when 'reading' then 2 else 3 end as rank,
           coalesce(b.finished_at, b.created_at) as at
    from public.books b
    where b.club_id = p_club and b.deleted_at is null and b.cover_url is not null
    order by 2, 3 desc
    limit 8
  ) c;
$function$;

CREATE OR REPLACE FUNCTION public.book_club(p_book uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select club_id from public.books where id = p_book;
$function$;

CREATE OR REPLACE FUNCTION public.book_scores()
 RETURNS TABLE(book_id uuid, average numeric, ratings integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select r.book_id, round(avg(r.score), 2), count(*)::int
  from public.ratings r
  join public.books b on b.id = r.book_id
  join public.club_members cm on cm.club_id = b.club_id and cm.member_id = r.member_id
  where r.score is not null and not cm.hidden and public.is_club_member(b.club_id)
  group by r.book_id;
$function$;

CREATE OR REPLACE FUNCTION public.book_sessions(p_book uuid)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        'shown', public.quotes_open(s),
        'going', (select count(*) from public.session_rsvps r where r.session_id = s.id and r.going),
        'cant', (select count(*) from public.session_rsvps r where r.session_id = s.id and not r.going),
        'rsvp', (select r.going from public.session_rsvps r
            where r.session_id = s.id and r.member_id = public.current_member()))
      order by s.meets_at)
      from public.sessions s join public.books b on b.id = s.book_id
      where s.book_id = p_book), '[]'::json)) end;
$function$;

CREATE OR REPLACE FUNCTION public.can_edit_book(p_club uuid, p_added_by uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select public.is_club_member(p_club)
     and (p_added_by = auth.uid() or public.owns_book(public.current_member(), p_added_by) or public.is_moderator(p_club));
$function$;

CREATE OR REPLACE FUNCTION public.can_manage_photo(p_name text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  club uuid;
begin
  begin
    club := split_part(p_name, '/', 1)::uuid;
  exception when others then
    return false;
  end;
  return public.is_organiser(club);
end;
$function$;

CREATE OR REPLACE FUNCTION public.can_remove_photo(p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select public.can_manage_photo(p_name) or public.admin_ok();
$function$;

CREATE OR REPLACE FUNCTION public.change_pin(p_old text, p_new text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.members;
  c uuid;
begin
  select * into m from public.members where id = public.current_member() for update;
  if not found then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  if coalesce(p_new, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
  if m.locked_until is not null and m.locked_until > now() then
    return json_build_object('ok', false, 'error', 'LOCKED', 'minutes', private.lock_minutes(m.locked_until));
  end if;
  if not private.pin_ok(m.id, p_old) then
    perform private.pin_failed(m.id);
    return json_build_object('ok', false, 'error', 'WRONG_PIN');
  end if;
  if m.must_change_pin and p_new = p_old then return json_build_object('ok', false, 'error', 'SAME_PIN'); end if;
  update public.members
     set pin_hash = private.hash_pin(p_new), pin_peppered = true, must_change_pin = false,
         failed_attempts = 0, locked_until = null, lock_level = 0
   where id = m.id;
  for c in select club_id from public.club_members where member_id = m.id loop
    perform public.log_history('pin_changed', null, '{}'::jsonb, c);
  end loop;
  return json_build_object('ok', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.claim_member(p_username text, p_pin text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  clean text := lower(btrim(coalesce(p_username, '')));
  acc public.members;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if private.rate_blocked('bad_login', 20, interval '15 minutes') then
    return json_build_object('ok', false, 'error', 'RATE_LIMITED');
  end if;
  select * into acc from public.members where username = clean for update;
  if not found then
    perform private.hash_pin(coalesce(p_pin, ''));
    perform private.rate_hit('bad_login');
    return json_build_object('ok', false, 'error', 'WRONG_USERNAME_OR_PIN');
  end if;
  if acc.locked_until is not null and acc.locked_until > now() then
    return json_build_object('ok', false, 'error', 'LOCKED', 'minutes', private.lock_minutes(acc.locked_until));
  end if;
  if not private.pin_ok(acc.id, p_pin) then
    perform private.pin_failed(acc.id);
    perform private.rate_hit('bad_login');
    return json_build_object('ok', false, 'error', 'WRONG_USERNAME_OR_PIN');
  end if;
  perform private.pin_good(acc.id);
  perform public.link_device(acc.id);
  return json_build_object('ok', true, 'must_change_pin', acc.must_change_pin);
end;
$function$;

CREATE OR REPLACE FUNCTION public.clear_cover_color()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if new.cover_url is distinct from old.cover_url then new.cover_color := null; end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.clear_picks(p_club uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  n int;
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  insert into public.cleared_ranks (member_id, position, book_id, chosen_book, club_id)
  select member_id, position, book_id, null, p_club from public.ranks where club_id = p_club;
  select count(distinct member_id) into n from public.ranks where club_id = p_club;
  delete from public.ranks where club_id = p_club;
  perform public.log_history('picks_cleared', null, jsonb_build_object('lists', n), p_club);
end;
$function$;

CREATE OR REPLACE FUNCTION public.club_invite(p_club uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select invite_code from public.clubs where id = p_club and public.is_club_member(p_club);
$function$;

CREATE OR REPLACE FUNCTION public.club_json(c clubs)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select json_build_object('id', c.id, 'slug', c.slug, 'name', c.name, 'colour', c.colour,
    'badge', c.badge, 'symbol', c.symbol, 'badge_url', c.badge_url, 'banner', c.banner, 'banner_url', c.banner_url,
    'members', (select count(*) from public.club_members m where m.club_id = c.id and not m.hidden),
    'reading', (select json_build_object('title', b.title, 'cover_url', b.cover_url) from public.books b
                where b.club_id = c.id and b.status = 'reading' and b.deleted_at is null),
    'covers', public.banner_covers(c.id));
$function$;

CREATE OR REPLACE FUNCTION public.club_photo_room(p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select (select count(*) from storage.objects o
           where o.bucket_id = 'club-photos' and o.name like split_part(p_name, '/', 1) || '/%') < 6;
$function$;

CREATE OR REPLACE FUNCTION public.club_preview(p_code text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.clubs;
begin
  if private.rate_blocked('bad_code', 10, interval '10 minutes') then
    raise exception 'RATE_LIMITED' using errcode = 'P0001';
  end if;
  select * into c from public.clubs where invite_code = lower(btrim(coalesce(p_code, ''))) and suspended_at is null;
  if not found then
    perform private.rate_hit('bad_code');
    return null;
  end if;
  return (public.club_json(c)::jsonb || jsonb_build_object('member', public.is_club_member(c.id),
    'my_name', (select m.display_name from public.club_members m
                where m.member_id = public.current_member() order by m.joined_at desc limit 1)))::json;
end;
$function$;

CREATE OR REPLACE FUNCTION public.club_results(p_club uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.is_club_member(p_club) then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  return json_build_object('books', public.top_candidates_books(p_club, false));
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_account(p_username text, p_pin text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.create_club(p_name text, p_colour text, p_symbol text, p_display_name text DEFAULT NULL::text, p_pin text DEFAULT NULL::text, p_username text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := public.current_member();
  clean text := btrim(coalesce(p_name, ''));
  base text;
  v_slug text;
  n int := 1;
  you text := btrim(coalesce(p_display_name, ''));
  uname text := lower(btrim(coalesce(p_username, '')));
  cid uuid;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if char_length(clean) < 1 or char_length(clean) > 40 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  if private.rate_blocked('club_created', 3, interval '1 day') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  if me is not null
     and (select count(*) from public.club_members where member_id = me) >= 3
     and not exists (select 1 from public.service_admins where member_id = me) then
    return json_build_object('ok', false, 'error', 'TOO_MANY_CLUBS');
  end if;
  if me is null then
    if private.rate_blocked('username_taken', 20, interval '1 hour') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
    if uname !~ '^[a-z0-9._-]{3,20}$' then return json_build_object('ok', false, 'error', 'BAD_USERNAME'); end if;
    if coalesce(p_pin, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
    if you = '' then you := uname; end if;
    if char_length(you) > 30 then return json_build_object('ok', false, 'error', 'BAD_YOUR_NAME'); end if;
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
  end if;
  if you = '' then
    select display_name into you from public.club_members where member_id = me order by joined_at desc limit 1;
    you := coalesce(you, (select username from public.members where id = me));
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
  insert into public.club_members (club_id, member_id, display_name, role) values (cid, me, you, 'organiser');
  perform public.log_history('club_created', null, '{}'::jsonb, cid);
  perform private.rate_hit('club_created');
  return json_build_object('ok', true, 'slug', v_slug, 'id', cid);
exception when check_violation then
  return json_build_object('ok', false, 'error', 'BAD_LOOK');
end;
$function$;

CREATE OR REPLACE FUNCTION public.current_member()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select member_id from public.member_devices where user_id = auth.uid();
$function$;

CREATE OR REPLACE FUNCTION public.decide_pin_request(p_club uuid, p_request uuid, p_confirm boolean)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.pin_requests r
     set status = case when p_confirm then 'confirmed' else 'declined' end,
         decided_by = public.current_member(), decided_at = now()
   where r.id = p_request and r.status = 'open' and r.expires_at > now()
     and r.member_id <> public.current_member()
     and exists (select 1 from public.club_members cm where cm.club_id = p_club and cm.member_id = r.member_id);
  if not found then return json_build_object('ok', false, 'error', 'GONE'); end if;
  return json_build_object('ok', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.delete_account(p_pin text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  chk json := public.delete_check(p_pin);
begin
  if not (chk->>'ok')::boolean then return chk; end if;
  if json_array_length(chk->'blocking') > 0 then
    return json_build_object('ok', false, 'error', 'LAST_ORGANISER', 'clubs', chk->'blocking');
  end if;
  perform private.erase_member(public.current_member());
  return json_build_object('ok', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.delete_check(p_pin text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.members;
begin
  select * into m from public.members where id = public.current_member() for update;
  if not found then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if m.locked_until is not null and m.locked_until > now() then
    return json_build_object('ok', false, 'error', 'LOCKED', 'minutes', private.lock_minutes(m.locked_until));
  end if;
  if not private.pin_ok(m.id, p_pin) then
    perform private.pin_failed(m.id);
    return json_build_object('ok', false, 'error', 'WRONG_PIN');
  end if;
  if exists (select 1 from public.service_admins where member_id = m.id) then
    return json_build_object('ok', false, 'error', 'IS_ADMIN');
  end if;
  return public.leave_info(null);
end;
$function$;

CREATE OR REPLACE FUNCTION public.finish_reading(p_book uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.is_moderator(public.book_club(p_book)) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.books set status = 'read', finished_at = now()
   where id = p_book and status = 'reading' and deleted_at is null;
end;
$function$;

CREATE OR REPLACE FUNCTION public.forget_device()
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  delete from public.member_devices where user_id = auth.uid();
$function$;

CREATE OR REPLACE FUNCTION public.is_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (select 1 from public.service_admins a where a.member_id = public.current_member());
$function$;

CREATE OR REPLACE FUNCTION public.is_club_member(p_club uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (select 1 from public.club_members cm join public.clubs c on c.id = cm.club_id
                 where cm.club_id = p_club and cm.member_id = public.current_member() and c.suspended_at is null);
$function$;

CREATE OR REPLACE FUNCTION public.is_moderator(p_club uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(public.member_role(p_club) in ('moderator', 'organiser'), false);
$function$;

CREATE OR REPLACE FUNCTION public.is_organiser(p_club uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(public.member_role(p_club) = 'organiser', false);
$function$;

CREATE OR REPLACE FUNCTION public.join_club(p_code text, p_name text DEFAULT NULL::text, p_pin text DEFAULT NULL::text, p_username text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.clubs;
  me uuid := public.current_member();
  clean text := btrim(coalesce(p_name, ''));
  uname text := lower(btrim(coalesce(p_username, '')));
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if private.rate_blocked('bad_code', 10, interval '10 minutes') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  select * into c from public.clubs where invite_code = lower(btrim(coalesce(p_code, ''))) and suspended_at is null;
  if not found then
    perform private.rate_hit('bad_code');
    return json_build_object('ok', false, 'error', 'BAD_CODE');
  end if;

  if me is not null then
    if public.is_club_member(c.id) then return json_build_object('ok', true, 'slug', c.slug); end if;
    if (select count(*) from public.club_members where member_id = me) >= 3
       and not exists (select 1 from public.service_admins where member_id = me) then
      return json_build_object('ok', false, 'error', 'TOO_MANY_CLUBS');
    end if;
    if clean = '' then
      select display_name into clean from public.club_members where member_id = me order by joined_at desc limit 1;
      clean := coalesce(clean, (select username from public.members where id = me));
    end if;
    if char_length(clean) < 1 or char_length(clean) > 30 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
    if exists (select 1 from public.club_members where club_id = c.id and lower(btrim(display_name)) = lower(clean)) then
      return json_build_object('ok', false, 'error', 'NAME_TAKEN');
    end if;
    insert into public.club_members (club_id, member_id, display_name) values (c.id, me, clean);
    perform public.log_history('joined', null, '{}'::jsonb, c.id);
    return json_build_object('ok', true, 'slug', c.slug);
  end if;

  if private.rate_blocked('username_taken', 20, interval '1 hour') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  if uname !~ '^[a-z0-9._-]{3,20}$' then return json_build_object('ok', false, 'error', 'BAD_USERNAME'); end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then return json_build_object('ok', false, 'error', 'BAD_PIN'); end if;
  if clean = '' then clean := uname; end if;
  if char_length(clean) > 30 then return json_build_object('ok', false, 'error', 'BAD_NAME'); end if;
  if exists (select 1 from public.members where username = uname) then
    perform private.rate_hit('username_taken');
    return json_build_object('ok', false, 'error', 'USERNAME_TAKEN');
  end if;
  if exists (select 1 from public.club_members where club_id = c.id and lower(btrim(display_name)) = lower(clean)) then
    return json_build_object('ok', false, 'error', 'NAME_TAKEN');
  end if;

  begin
    insert into public.members (username, pin_hash, pin_peppered) values (uname, private.hash_pin(p_pin), true)
    returning id into me;
  exception when unique_violation then
    perform private.rate_hit('username_taken');
    return json_build_object('ok', false, 'error', 'USERNAME_TAKEN');
  end;
  insert into public.club_members (club_id, member_id, display_name) values (c.id, me, clean);
  perform public.link_device(me);
  perform public.log_history('joined', null, '{}'::jsonb, c.id);
  return json_build_object('ok', true, 'slug', c.slug);
end;
$function$;

CREATE OR REPLACE FUNCTION public.join_or_sign_in(p_code text, p_name text DEFAULT NULL::text, p_pin text DEFAULT NULL::text, p_username text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.leave_club(p_club uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := public.current_member();
  r text;
begin
  if me is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  select role into r from public.club_members where club_id = p_club and member_id = me for update;
  if not found then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  if r = 'organiser'
     and exists (select 1 from public.club_members where club_id = p_club and member_id <> me)
     and not exists (select 1 from public.club_members where club_id = p_club and member_id <> me and role = 'organiser') then
    return json_build_object('ok', false, 'error', 'LAST_ORGANISER');
  end if;
  perform private.erase_in_club(p_club, me);
  if not exists (select 1 from public.club_members where club_id = p_club) then
    delete from public.clubs where id = p_club;
    return json_build_object('ok', true, 'club_deleted', true);
  end if;
  insert into public.history (club_id, member_id, who, action) values (p_club, null, 'Former member', 'left');
  return json_build_object('ok', true, 'club_deleted', false);
end;
$function$;

CREATE OR REPLACE FUNCTION public.leave_info(p_club uuid DEFAULT NULL::uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := public.current_member();
begin
  if me is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  return json_build_object('ok', true,
    'blocking', coalesce((
      select json_agg(c.name order by c.name)
        from public.clubs c join public.club_members cm on cm.club_id = c.id and cm.member_id = me
       where (p_club is null or c.id = p_club) and cm.role = 'organiser'
         and exists (select 1 from public.club_members o where o.club_id = c.id and o.member_id <> me)
         and not exists (select 1 from public.club_members o where o.club_id = c.id and o.member_id <> me and o.role = 'organiser')
    ), '[]'::json),
    'solo', coalesce((
      select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.name)
        from public.clubs c join public.club_members cm on cm.club_id = c.id and cm.member_id = me
       where (p_club is null or c.id = p_club)
         and not exists (select 1 from public.club_members o where o.club_id = c.id and o.member_id <> me)
    ), '[]'::json));
end;
$function$;

CREATE OR REPLACE FUNCTION public.link_device(p_member uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  insert into public.member_devices (user_id, member_id) values (auth.uid(), p_member)
  on conflict (user_id) do update set member_id = excluded.member_id, linked_at = now();
$function$;

CREATE OR REPLACE FUNCTION public.list_members(p_club uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  organiser boolean := public.is_organiser(p_club);
begin
  if not public.is_club_member(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  return coalesce((select json_agg(json_build_object('id', cm.member_id, 'name', cm.display_name, 'role', cm.role,
      'me', cm.member_id = public.current_member(), 'locked', organiser and m.locked_until is not null and m.locked_until > now(),
      'colour', m.avatar_colour, 'photo', m.avatar_url)
      order by cm.display_name)
    from public.club_members cm join public.members m on m.id = cm.member_id
    where cm.club_id = p_club and not cm.hidden), '[]'::json);
end;
$function$;

CREATE OR REPLACE FUNCTION public.list_pin_requests(p_club uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  return coalesce((
    select json_agg(json_build_object('id', r.id, 'name', cm.display_name, 'at', r.created_at) order by r.created_at)
      from public.pin_requests r
      join public.club_members cm on cm.member_id = r.member_id and cm.club_id = p_club
     where r.status = 'open' and r.expires_at > now() and r.member_id <> public.current_member()
  ), '[]'::json);
end;
$function$;

CREATE OR REPLACE FUNCTION public.log_book_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.log_history(p_action text, p_book uuid DEFAULT NULL::uuid, p_detail jsonb DEFAULT '{}'::jsonb, p_club uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := public.current_member();
  club uuid := coalesce(p_club, public.book_club(p_book));
begin
  if club is null then return; end if;
  insert into public.history (club_id, member_id, who, action, book_id, book, detail)
  values (club, me, public.name_in(club, me), p_action, p_book,
          (select title from public.books where id = p_book), coalesce(p_detail, '{}'::jsonb));
end;
$function$;

CREATE OR REPLACE FUNCTION public.member_role(p_club uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select cm.role from public.club_members cm join public.clubs c on c.id = cm.club_id
   where cm.club_id = p_club and cm.member_id = public.current_member() and c.suspended_at is null;
$function$;

CREATE OR REPLACE FUNCTION public.move_back(p_book uuid, p_to text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.must_change_pin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce((select must_change_pin from public.members where id = public.current_member()), false);
$function$;

CREATE OR REPLACE FUNCTION public.my_clubs()
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select json_build_object('account', public.current_member(),
    'profile', (select json_build_object('colour', m.avatar_colour, 'photo', m.avatar_url)
                from public.members m where m.id = public.current_member()),
    'clubs', coalesce((select json_agg(
        (public.club_json(c)::jsonb || jsonb_build_object('name_here', m.display_name, 'role', m.role,
                                                          'suspended', c.suspended_at is not null))::json
        order by m.joined_at)
      from public.club_members m join public.clubs c on c.id = m.club_id
      where m.member_id = public.current_member()), '[]'::json));
$function$;

CREATE OR REPLACE FUNCTION public.my_username()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select username from public.members where id = public.current_member(); $function$;

CREATE OR REPLACE FUNCTION public.name_in(p_club uuid, p_member uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select display_name from public.club_members where club_id = p_club and member_id = p_member;
$function$;

CREATE OR REPLACE FUNCTION public.new_invite_code()
 RETURNS text
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  select string_agg(substr('abcdefghjkmnpqrstuvwxyz23456789', 1 + (get_byte(b, i) % 31), 1), '')
  from extensions.gen_random_bytes(8) as b, generate_series(0, 7) as i;
$function$;

CREATE OR REPLACE FUNCTION public.organiser_results(p_club uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  result json;
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ADMIN' using errcode = 'P0001'; end if;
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
        select cm.member_id as id, cm.display_name as name, m.avatar_colour as colour, m.avatar_url as photo,
               cm.member_id in (select member_id from complete) as complete,
               coalesce((select json_agg(json_build_object('id', b.id, 'title', b.title, 'cover_url', b.cover_url) order by l.position)
                         from live l join public.books b on b.id = l.book_id where l.member_id = cm.member_id), '[]'::json) as ranking
        from public.club_members cm join public.members m on m.id = cm.member_id
        where cm.club_id = p_club and not cm.hidden
      ) p), '[]'::json),
    'needed', least(3, (select count(*) from public.books where club_id = p_club and status = 'suggested' and deleted_at is null))
  ) into result;
  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.owns_book(p_member uuid, p_added_by uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (select 1 from public.member_devices d where d.member_id = p_member and d.user_id = p_added_by);
$function$;

CREATE OR REPLACE FUNCTION public.quotes_open(s sessions)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select s.quotes_shown_at is not null
      or (s.meets_at at time zone 'Europe/Stockholm')::date < (now() at time zone 'Europe/Stockholm')::date;
$function$;

CREATE OR REPLACE FUNCTION public.remove_member(p_club uuid, p_member uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  gone text;
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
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
$function$;

CREATE OR REPLACE FUNCTION public.remove_quote(p_session uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  delete from public.session_quotes where session_id = p_session and member_id = public.current_member();
end;
$function$;

CREATE OR REPLACE FUNCTION public.remove_session(p_session uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s public.sessions;
begin
  select * into s from public.sessions where id = p_session;
  if s.id is null then return; end if;
  if not public.is_moderator(public.book_club(s.book_id)) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  delete from public.sessions where id = p_session;
  perform public.log_history('session_removed', s.book_id, jsonb_build_object('meets_at', s.meets_at));
end;
$function$;

CREATE OR REPLACE FUNCTION public.rename_member(p_club uuid, p_name text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.renew_invite(p_club uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  code text;
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  update public.clubs set invite_code = public.new_invite_code() where id = p_club returning invite_code into code;
  perform public.log_history('invite_renewed', null, '{}'::jsonb, p_club);
  return code;
end;
$function$;

CREATE OR REPLACE FUNCTION public.report_club(p_club uuid, p_reason text, p_note text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := public.current_member();
  note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if me is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if p_reason is null or p_reason not in ('photo', 'content', 'spam', 'other') then
    return json_build_object('ok', false, 'error', 'BAD_REASON');
  end if;
  if note is not null and char_length(note) > 300 then return json_build_object('ok', false, 'error', 'BAD_NOTE'); end if;
  if not public.is_club_member(p_club) then return json_build_object('ok', false, 'error', 'NOT_MEMBER'); end if;
  if private.rate_blocked('report', 5, interval '1 hour') then return json_build_object('ok', false, 'error', 'RATE_LIMITED'); end if;
  perform private.rate_hit('report');
  insert into public.reports (club_id, reporter, reason, note) values (p_club, me, p_reason, note)
  on conflict (club_id, reporter) where status = 'open'
  do update set reason = excluded.reason, note = excluded.note, created_at = now();
  return json_build_object('ok', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.request_pin_reset(p_username text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  acc uuid;
begin
  if auth.uid() is null then return json_build_object('ok', false, 'error', 'NOT_SIGNED_IN'); end if;
  if private.rate_blocked('pin_request', 5, interval '1 hour') then return json_build_object('ok', true); end if;
  perform private.rate_hit('pin_request');
  update public.pin_requests set status = 'expired'
   where status in ('open', 'confirmed') and expires_at <= now();
  select id into acc from public.members
   where username = lower(btrim(coalesce(p_username, ''))) and not hidden;
  if acc is not null then
    insert into public.pin_requests (member_id) values (acc) on conflict do nothing;
  end if;
  return json_build_object('ok', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_session(p_session uuid, p_book uuid, p_meets_at timestamp with time zone, p_unit text, p_from integer, p_to integer, p_ask text DEFAULT 'none'::text, p_ask_member uuid DEFAULT NULL::uuid, p_ask_text text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.session_members(p_club uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.is_moderator(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  return coalesce((select json_agg(json_build_object('id', m.member_id, 'name', m.display_name) order by m.display_name)
    from public.club_members m where m.club_id = p_club and not m.hidden), '[]'::json);
end;
$function$;

CREATE OR REPLACE FUNCTION public.session_quotes(p_session uuid)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce((select json_agg(json_build_object('name', public.name_in(b.club_id, q.member_id), 'text', q.text, 'page', q.page,
          'mine', q.member_id = public.current_member())
        order by (q.member_id = public.current_member()) desc, q.created_at)
      from public.session_quotes q
      join public.sessions s on s.id = q.session_id
      join public.books b on b.id = s.book_id
      where q.session_id = p_session and public.is_club_member(b.club_id)
        and (public.quotes_open(s) or q.member_id = public.current_member())), '[]'::json);
$function$;

CREATE OR REPLACE FUNCTION public.set_avatar(p_colour text, p_photo_url text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := public.current_member();
begin
  if me is null then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  if p_colour is not null and p_colour !~ '^#[0-9a-f]{6}$' then
    return json_build_object('ok', false, 'error', 'BAD_COLOUR');
  end if;
  begin
    update public.members set avatar_colour = p_colour, avatar_url = p_photo_url where id = me;
  exception when check_violation then
    return json_build_object('ok', false, 'error', 'BAD_PHOTO');
  end;
  return json_build_object('ok', true, 'profile', json_build_object('colour', p_colour, 'photo', p_photo_url));
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_member_role(p_club uuid, p_member uuid, p_role text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  was text;
begin
  if not public.is_organiser(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  if p_role not in ('reader', 'moderator', 'organiser') then raise exception 'BAD_ROLE' using errcode = 'P0001'; end if;
  if p_member = public.current_member() then raise exception 'NOT_YOURSELF' using errcode = 'P0001'; end if;
  select role into was from public.club_members where club_id = p_club and member_id = p_member for update;
  if not found then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if was = p_role then return; end if;
  update public.club_members set role = p_role where club_id = p_club and member_id = p_member;
  perform public.log_history('role', null, jsonb_build_object('member', public.name_in(p_club, p_member),
    'from', was, 'to', p_role), p_club);
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_new_pin(p_new text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.set_quote(p_session uuid, p_text text, p_page integer DEFAULT NULL::integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.set_ranking(p_books uuid[], p_club uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.set_rating(p_book uuid, p_score numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.set_rsvp(p_session uuid, p_going boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := public.current_member();
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.sessions s join public.books b on b.id = s.book_id
                 where s.id = p_session and b.status = 'reading' and b.deleted_at is null
                   and public.is_club_member(b.club_id)
                   and (s.meets_at at time zone 'Europe/Stockholm')::date >= (now() at time zone 'Europe/Stockholm')::date) then
    raise exception 'NOT_OPEN' using errcode = 'P0001';
  end if;
  if p_going is null then
    delete from public.session_rsvps where session_id = p_session and member_id = me;
  else
    insert into public.session_rsvps (session_id, member_id, going)
    values (p_session, me, p_going)
    on conflict (session_id, member_id) do update set going = excluded.going;
  end if;
  -- Touch the meeting so the live subscription on sessions refreshes everyone's counts.
  update public.sessions set updated_at = now() where id = p_session;
end;
$function$;

CREATE OR REPLACE FUNCTION public.show_quotes(p_session uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.skip_rating(p_book uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.start_reading(p_book uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end;
$function$;

CREATE OR REPLACE FUNCTION public.top_candidates_books(p_club uuid, with_voters boolean)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.touch_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  new.updated_at := now();
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.update_club(p_club uuid, p_name text, p_colour text, p_badge text, p_symbol text, p_badge_url text, p_banner text, p_banner_url text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.is_organiser(p_club) then return json_build_object('ok', false, 'error', 'NOT_ALLOWED'); end if;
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
$function$;

CREATE OR REPLACE FUNCTION public.whoami(p_club uuid)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select json_build_object('id', m.member_id, 'name', m.display_name, 'role', m.role, 'is_organiser', m.role = 'organiser',
    'joined_at', m.joined_at,
    'own_books', coalesce((select json_agg(b.id) from public.books b
      where b.club_id = p_club and b.deleted_at is null and public.owns_book(m.member_id, b.added_by)), '[]'::json))
  from public.club_members m where m.club_id = p_club and m.member_id = public.current_member();
$function$;

alter table public.clubs alter column "invite_code" set default new_invite_code();

-- ---------- row level security ----------
alter table private.rate_events enable row level security;
alter table public.books enable row level security;
alter table public.cleared_ranks enable row level security;
alter table public.club_members enable row level security;
alter table public.clubs enable row level security;
alter table public.history enable row level security;
alter table public.member_devices enable row level security;
alter table public.members enable row level security;
alter table public.pin_requests enable row level security;
alter table public.ranks enable row level security;
alter table public.ratings enable row level security;
alter table public.read_marks enable row level security;
alter table public.reports enable row level security;
alter table public.service_admins enable row level security;
alter table public.session_quotes enable row level security;
alter table public.session_rsvps enable row level security;
alter table public.sessions enable row level security;
create policy "Members add books to their club as themselves" on public.books as permissive for insert to authenticated with check (((added_by = ( SELECT auth.uid() AS uid)) AND ( SELECT is_club_member(books.club_id) AS is_club_member)));
create policy "Members read their club's books" on public.books as permissive for select to authenticated using (( SELECT is_club_member(books.club_id) AS is_club_member));
create policy "Suggesters and moderators edit or remove books" on public.books as permissive for update to authenticated using (( SELECT can_edit_book(books.club_id, books.added_by) AS can_edit_book)) with check (( SELECT can_edit_book(books.club_id, books.added_by) AS can_edit_book));
create policy "Members read their clubs" on public.clubs as permissive for select to authenticated using (( SELECT is_club_member(clubs.id) AS is_club_member));
create policy "The club's organisers read its history" on public.history as permissive for select to authenticated using (( SELECT is_organiser(history.club_id) AS is_admin));
create policy "Members read their own ranking, the club's organisers read all" on public.ranks as permissive for select to authenticated using (((member_id = ( SELECT current_member() AS current_member)) OR ( SELECT is_organiser(ranks.club_id) AS is_admin)));
create policy "Members read their own ratings, the club's organisers read all" on public.ratings as permissive for select to authenticated using (((member_id = ( SELECT current_member() AS current_member)) OR ( SELECT is_organiser(book_club(ratings.book_id)) AS is_admin)));
create policy "Devices add their own read marks" on public.read_marks as permissive for insert to authenticated with check (((device_id = ( SELECT auth.uid() AS uid)) AND ( SELECT is_club_member(book_club(read_marks.book_id)) AS is_club_member)));
create policy "Devices remove their own read marks" on public.read_marks as permissive for delete to authenticated using ((device_id = ( SELECT auth.uid() AS uid)));
create policy "Members read their club's read marks" on public.read_marks as permissive for select to authenticated using (( SELECT is_club_member(book_club(read_marks.book_id)) AS is_club_member));
create policy "Members read their club's meetings" on public.sessions as permissive for select to authenticated using (( SELECT is_club_member(book_club(sessions.book_id)) AS is_club_member));
drop policy if exists "Add own profile photo" on storage.objects;
create policy "Add own profile photo" on storage.objects as permissive for insert to authenticated with check (((bucket_id = 'profile-photos'::text) AND (name = ((( SELECT current_member() AS current_member))::text || '/avatar.jpg'::text))));
drop policy if exists "Club admins add club photos" on storage.objects;
create policy "Club admins add club photos" on storage.objects as permissive for insert to authenticated with check (((bucket_id = 'club-photos'::text) AND ( SELECT can_manage_photo(objects.name) AS can_manage_photo) AND ( SELECT club_photo_room(objects.name) AS club_photo_room)));
drop policy if exists "Club admins remove club photos" on storage.objects;
create policy "Club admins remove club photos" on storage.objects as permissive for delete to authenticated using (((bucket_id = 'club-photos'::text) AND ( SELECT can_remove_photo(objects.name) AS can_remove_photo)));
drop policy if exists "Club admins replace club photos" on storage.objects;
create policy "Club admins replace club photos" on storage.objects as permissive for update to authenticated using (((bucket_id = 'club-photos'::text) AND ( SELECT can_manage_photo(objects.name) AS can_manage_photo))) with check (((bucket_id = 'club-photos'::text) AND ( SELECT can_manage_photo(objects.name) AS can_manage_photo)));
drop policy if exists "Club admins see club photos" on storage.objects;
create policy "Club admins see club photos" on storage.objects as permissive for select to authenticated using (((bucket_id = 'club-photos'::text) AND ( SELECT can_remove_photo(objects.name) AS can_remove_photo)));
drop policy if exists "Remove own profile photo" on storage.objects;
create policy "Remove own profile photo" on storage.objects as permissive for delete to authenticated using (((bucket_id = 'profile-photos'::text) AND (name = ((( SELECT current_member() AS current_member))::text || '/avatar.jpg'::text))));
drop policy if exists "Replace own profile photo" on storage.objects;
create policy "Replace own profile photo" on storage.objects as permissive for update to authenticated using (((bucket_id = 'profile-photos'::text) AND (name = ((( SELECT current_member() AS current_member))::text || '/avatar.jpg'::text)))) with check (((bucket_id = 'profile-photos'::text) AND (name = ((( SELECT current_member() AS current_member))::text || '/avatar.jpg'::text))));
drop policy if exists "See own profile photo" on storage.objects;
create policy "See own profile photo" on storage.objects as permissive for select to authenticated using (((bucket_id = 'profile-photos'::text) AND (name = ((( SELECT current_member() AS current_member))::text || '/avatar.jpg'::text))));

-- ---------- grants ----------
revoke all on table public.books from public, anon, authenticated, service_role;
grant SELECT on table public.books to authenticated;
grant REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.books to service_role;
revoke all on table public.cleared_ranks from public, anon, authenticated, service_role;
grant REFERENCES, TRIGGER, TRUNCATE on table public.cleared_ranks to service_role;
revoke all on table public.club_members from public, anon, authenticated, service_role;
grant REFERENCES, TRIGGER, TRUNCATE on table public.club_members to service_role;
revoke all on table public.clubs from public, anon, authenticated, service_role;
grant SELECT on table public.clubs to authenticated;
grant REFERENCES, TRIGGER, TRUNCATE on table public.clubs to service_role;
revoke all on table public.history from public, anon, authenticated, service_role;
grant SELECT on table public.history to authenticated;
grant REFERENCES, TRIGGER, TRUNCATE on table public.history to service_role;
revoke all on table public.member_devices from public, anon, authenticated, service_role;
grant REFERENCES, TRIGGER, TRUNCATE on table public.member_devices to service_role;
revoke all on table public.members from public, anon, authenticated, service_role;
grant REFERENCES, TRIGGER, TRUNCATE on table public.members to service_role;
revoke all on table public.pin_requests from public, anon, authenticated, service_role;
grant REFERENCES, TRIGGER, TRUNCATE on table public.pin_requests to service_role;
revoke all on table public.ranks from public, anon, authenticated, service_role;
grant SELECT on table public.ranks to authenticated;
grant REFERENCES, TRIGGER, TRUNCATE on table public.ranks to service_role;
revoke all on table public.ratings from public, anon, authenticated, service_role;
grant SELECT on table public.ratings to authenticated;
grant REFERENCES, TRIGGER, TRUNCATE on table public.ratings to service_role;
revoke all on table public.read_marks from public, anon, authenticated, service_role;
grant DELETE, SELECT on table public.read_marks to authenticated;
grant REFERENCES, TRIGGER, TRUNCATE on table public.read_marks to service_role;
revoke all on table public.reports from public, anon, authenticated, service_role;
grant REFERENCES, TRIGGER, TRUNCATE on table public.reports to service_role;
revoke all on table public.service_admins from public, anon, authenticated, service_role;
grant REFERENCES, TRIGGER, TRUNCATE on table public.service_admins to service_role;
revoke all on table public.session_quotes from public, anon, authenticated, service_role;
grant REFERENCES, TRIGGER, TRUNCATE on table public.session_quotes to service_role;
revoke all on table public.session_rsvps from public, anon, authenticated, service_role;
grant REFERENCES, TRIGGER, TRUNCATE on table public.session_rsvps to service_role;
revoke all on table public.sessions from public, anon, authenticated, service_role;
grant SELECT on table public.sessions to authenticated;
grant REFERENCES, TRIGGER, TRUNCATE on table public.sessions to service_role;
grant INSERT ("author", "club_id", "cover_url", "description", "hc_url", "link", "pages", "pitch", "title") on table public.books to authenticated;
grant UPDATE ("author", "cover_url", "deleted_at", "description", "hc_rating", "hc_ratings_count", "hc_url", "link", "pages", "pitch", "title") on table public.books to authenticated;
grant INSERT ("book_id") on table public.read_marks to authenticated;
revoke all on function private.erase_in_club(uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function private.erase_member(uuid) from public, anon, authenticated, service_role;
revoke all on function private.hash_pin(text) from public, anon, authenticated, service_role;
revoke all on function private.lock_minutes(timestamp with time zone) from public, anon, authenticated, service_role;
revoke all on function private.nightly_cleanup() from public, anon, authenticated, service_role;
revoke all on function private.pin_failed(uuid) from public, anon, authenticated, service_role;
revoke all on function private.pin_good(uuid) from public, anon, authenticated, service_role;
revoke all on function private.pin_ok(uuid,text) from public, anon, authenticated, service_role;
revoke all on function private.pin_pepper() from public, anon, authenticated, service_role;
revoke all on function private.rate_blocked(text,integer,interval) from public, anon, authenticated, service_role;
revoke all on function private.rate_hit(text) from public, anon, authenticated, service_role;
revoke all on function admin_clear_club_photos(uuid) from public, anon, authenticated, service_role;
grant execute on function admin_clear_club_photos(uuid) to authenticated;
revoke all on function admin_delete_account(text) from public, anon, authenticated, service_role;
grant execute on function admin_delete_account(text) to authenticated;
revoke all on function admin_find(text) from public, anon, authenticated, service_role;
grant execute on function admin_find(text) to authenticated;
revoke all on function admin_ok() from public, anon, authenticated, service_role;
revoke all on function admin_rename_username(text,text) from public, anon, authenticated, service_role;
grant execute on function admin_rename_username(text,text) to authenticated;
revoke all on function admin_reports() from public, anon, authenticated, service_role;
grant execute on function admin_reports() to authenticated;
revoke all on function admin_requests() from public, anon, authenticated, service_role;
grant execute on function admin_requests() to authenticated;
revoke all on function admin_reset_pin(text) from public, anon, authenticated, service_role;
grant execute on function admin_reset_pin(text) to authenticated;
revoke all on function admin_resolve_reports(uuid) from public, anon, authenticated, service_role;
grant execute on function admin_resolve_reports(uuid) to authenticated;
revoke all on function admin_suspend_club(uuid,boolean) from public, anon, authenticated, service_role;
grant execute on function admin_suspend_club(uuid,boolean) to authenticated;
revoke all on function admin_unlock(text) from public, anon, authenticated, service_role;
grant execute on function admin_unlock(text) to authenticated;
revoke all on function banner_covers(uuid) from public, anon, authenticated, service_role;
revoke all on function book_club(uuid) from public, anon, authenticated, service_role;
grant execute on function book_club(uuid) to authenticated;
revoke all on function book_scores() from public, anon, authenticated, service_role;
grant execute on function book_scores() to authenticated;
revoke all on function book_sessions(uuid) from public, anon, authenticated, service_role;
grant execute on function book_sessions(uuid) to authenticated;
revoke all on function can_edit_book(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function can_edit_book(uuid,uuid) to authenticated;
revoke all on function can_manage_photo(text) from public, anon, authenticated, service_role;
grant execute on function can_manage_photo(text) to authenticated;
revoke all on function can_remove_photo(text) from public, anon, authenticated, service_role;
grant execute on function can_remove_photo(text) to authenticated;
revoke all on function change_pin(text,text) from public, anon, authenticated, service_role;
grant execute on function change_pin(text,text) to authenticated;
revoke all on function claim_member(text,text) from public, anon, authenticated, service_role;
grant execute on function claim_member(text,text) to authenticated;
revoke all on function clear_cover_color() from public, anon, authenticated, service_role;
grant execute on function clear_cover_color() to public;
revoke all on function clear_picks(uuid) from public, anon, authenticated, service_role;
grant execute on function clear_picks(uuid) to authenticated;
revoke all on function club_invite(uuid) from public, anon, authenticated, service_role;
grant execute on function club_invite(uuid) to authenticated;
revoke all on function club_json(clubs) from public, anon, authenticated, service_role;
revoke all on function club_photo_room(text) from public, anon, authenticated, service_role;
grant execute on function club_photo_room(text) to authenticated;
revoke all on function club_preview(text) from public, anon, authenticated, service_role;
grant execute on function club_preview(text) to authenticated;
revoke all on function club_results(uuid) from public, anon, authenticated, service_role;
grant execute on function club_results(uuid) to authenticated;
revoke all on function create_account(text,text) from public, anon, authenticated, service_role;
grant execute on function create_account(text,text) to authenticated;
revoke all on function create_club(text,text,text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function create_club(text,text,text,text,text,text) to authenticated;
revoke all on function current_member() from public, anon, authenticated, service_role;
grant execute on function current_member() to authenticated;
revoke all on function decide_pin_request(uuid,uuid,boolean) from public, anon, authenticated, service_role;
grant execute on function decide_pin_request(uuid,uuid,boolean) to authenticated;
revoke all on function delete_account(text) from public, anon, authenticated, service_role;
grant execute on function delete_account(text) to authenticated;
revoke all on function delete_check(text) from public, anon, authenticated, service_role;
grant execute on function delete_check(text) to authenticated;
revoke all on function finish_reading(uuid) from public, anon, authenticated, service_role;
grant execute on function finish_reading(uuid) to authenticated;
revoke all on function forget_device() from public, anon, authenticated, service_role;
grant execute on function forget_device() to authenticated;
revoke all on function is_admin() from public, anon, authenticated, service_role;
grant execute on function is_admin() to authenticated;
revoke all on function is_club_member(uuid) from public, anon, authenticated, service_role;
grant execute on function is_club_member(uuid) to authenticated;
revoke all on function is_moderator(uuid) from public, anon, authenticated, service_role;
grant execute on function is_moderator(uuid) to authenticated;
revoke all on function is_organiser(uuid) from public, anon, authenticated, service_role;
grant execute on function is_organiser(uuid) to authenticated;
revoke all on function join_club(text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function join_club(text,text,text,text) to authenticated;
revoke all on function join_or_sign_in(text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function join_or_sign_in(text,text,text,text) to authenticated;
revoke all on function leave_club(uuid) from public, anon, authenticated, service_role;
grant execute on function leave_club(uuid) to authenticated;
revoke all on function leave_info(uuid) from public, anon, authenticated, service_role;
grant execute on function leave_info(uuid) to authenticated;
revoke all on function link_device(uuid) from public, anon, authenticated, service_role;
revoke all on function list_members(uuid) from public, anon, authenticated, service_role;
grant execute on function list_members(uuid) to authenticated;
revoke all on function list_pin_requests(uuid) from public, anon, authenticated, service_role;
grant execute on function list_pin_requests(uuid) to authenticated;
revoke all on function log_book_change() from public, anon, authenticated, service_role;
revoke all on function log_history(text,uuid,jsonb,uuid) from public, anon, authenticated, service_role;
revoke all on function member_role(uuid) from public, anon, authenticated, service_role;
grant execute on function member_role(uuid) to authenticated;
revoke all on function move_back(uuid,text) from public, anon, authenticated, service_role;
grant execute on function move_back(uuid,text) to authenticated;
revoke all on function must_change_pin() from public, anon, authenticated, service_role;
grant execute on function must_change_pin() to authenticated;
revoke all on function my_clubs() from public, anon, authenticated, service_role;
grant execute on function my_clubs() to authenticated;
revoke all on function my_username() from public, anon, authenticated, service_role;
grant execute on function my_username() to authenticated;
revoke all on function name_in(uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function new_invite_code() from public, anon, authenticated, service_role;
revoke all on function organiser_results(uuid) from public, anon, authenticated, service_role;
grant execute on function organiser_results(uuid) to authenticated;
revoke all on function owns_book(uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function quotes_open(sessions) from public, anon, authenticated, service_role;
revoke all on function remove_member(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function remove_member(uuid,uuid) to authenticated;
revoke all on function remove_quote(uuid) from public, anon, authenticated, service_role;
grant execute on function remove_quote(uuid) to authenticated;
revoke all on function remove_session(uuid) from public, anon, authenticated, service_role;
grant execute on function remove_session(uuid) to authenticated;
revoke all on function rename_member(uuid,text) from public, anon, authenticated, service_role;
grant execute on function rename_member(uuid,text) to authenticated;
revoke all on function renew_invite(uuid) from public, anon, authenticated, service_role;
grant execute on function renew_invite(uuid) to authenticated;
revoke all on function report_club(uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function report_club(uuid,text,text) to authenticated;
revoke all on function request_pin_reset(text) from public, anon, authenticated, service_role;
grant execute on function request_pin_reset(text) to authenticated;
revoke all on function save_session(uuid,uuid,timestamp with time zone,text,integer,integer,text,uuid,text) from public, anon, authenticated, service_role;
grant execute on function save_session(uuid,uuid,timestamp with time zone,text,integer,integer,text,uuid,text) to authenticated;
revoke all on function session_members(uuid) from public, anon, authenticated, service_role;
grant execute on function session_members(uuid) to authenticated;
revoke all on function session_quotes(uuid) from public, anon, authenticated, service_role;
grant execute on function session_quotes(uuid) to authenticated;
revoke all on function set_avatar(text,text) from public, anon, authenticated, service_role;
grant execute on function set_avatar(text,text) to authenticated;
revoke all on function set_member_role(uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function set_member_role(uuid,uuid,text) to authenticated;
revoke all on function set_new_pin(text) from public, anon, authenticated, service_role;
grant execute on function set_new_pin(text) to authenticated;
revoke all on function set_quote(uuid,text,integer) from public, anon, authenticated, service_role;
grant execute on function set_quote(uuid,text,integer) to authenticated;
revoke all on function set_ranking(uuid[],uuid) from public, anon, authenticated, service_role;
grant execute on function set_ranking(uuid[],uuid) to authenticated;
revoke all on function set_rating(uuid,numeric) from public, anon, authenticated, service_role;
grant execute on function set_rating(uuid,numeric) to authenticated;
revoke all on function set_rsvp(uuid,boolean) from public, anon, authenticated, service_role;
grant execute on function set_rsvp(uuid,boolean) to authenticated;
revoke all on function show_quotes(uuid) from public, anon, authenticated, service_role;
grant execute on function show_quotes(uuid) to authenticated;
revoke all on function skip_rating(uuid) from public, anon, authenticated, service_role;
grant execute on function skip_rating(uuid) to authenticated;
revoke all on function start_reading(uuid) from public, anon, authenticated, service_role;
grant execute on function start_reading(uuid) to authenticated;
revoke all on function top_candidates_books(uuid,boolean) from public, anon, authenticated, service_role;
revoke all on function touch_updated_at() from public, anon, authenticated, service_role;
grant execute on function touch_updated_at() to public;
revoke all on function update_club(uuid,text,text,text,text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function update_club(uuid,text,text,text,text,text,text,text) to authenticated;
revoke all on function whoami(uuid) from public, anon, authenticated, service_role;
grant execute on function whoami(uuid) to authenticated;

-- ---------- triggers ----------
CREATE TRIGGER books_clear_cover_color BEFORE UPDATE OF cover_url ON public.books FOR EACH ROW EXECUTE FUNCTION clear_cover_color();
CREATE TRIGGER books_history AFTER INSERT OR UPDATE ON public.books FOR EACH ROW EXECUTE FUNCTION log_book_change();
CREATE TRIGGER books_touch_updated_at BEFORE UPDATE ON public.books FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER session_quotes_touch_updated_at BEFORE UPDATE ON public.session_quotes FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER session_rsvps_touch_updated_at BEFORE UPDATE ON public.session_rsvps FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER sessions_touch_updated_at BEFORE UPDATE ON public.sessions FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------- realtime ----------
alter publication supabase_realtime add table public.books;
alter publication supabase_realtime add table public.clubs;
alter publication supabase_realtime add table public.ranks;
alter publication supabase_realtime add table public.ratings;
alter publication supabase_realtime add table public.read_marks;
alter publication supabase_realtime add table public.sessions;

-- ---------- storage buckets ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('club-photos', 'club-photos', true, 1048576, array['image/jpeg', 'image/webp', 'image/png']) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('profile-photos', 'profile-photos', true, 262144, array['image/jpeg']) on conflict (id) do nothing;

-- ---------- scheduled jobs ----------
select cron.schedule('nightly-cleanup', '0 3 * * *', $cron$select private.nightly_cleanup()$cron$);
