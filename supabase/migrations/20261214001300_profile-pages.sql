-- Profiles people in a club can look at: a short About line, up to three favourite books each with a
-- few words on why, and the Hardcover and Goodreads links from profile-links.sql. Tapping a name in
-- Members opens it. What a person adds here is shown to the people in their clubs, and nobody else:
-- the tables have no client grants, and member_profile only answers a member of a club that
-- both people are in. The username, PIN and reading stats are never part of it.
-- Run after 20261214001200_profile-links.sql. The app leaves the new sections out until my_profile() answers.

alter table public.members add column if not exists bio text;
alter table public.members drop constraint if exists members_bio_check;
alter table public.members add constraint members_bio_check check (bio is null or char_length(bio) between 1 and 160);

create table if not exists public.profile_favourites (
  member_id uuid not null,
  slot smallint not null,
  title text not null,
  author text,
  cover_url text,
  note text,
  constraint profile_favourites_pkey primary key (member_id, slot),
  constraint profile_favourites_member_id_fkey foreign key (member_id) references public.members(id) on delete cascade,
  constraint profile_favourites_slot_check check (slot between 1 and 3),
  constraint profile_favourites_title_check check (char_length(btrim(title)) between 1 and 200),
  constraint profile_favourites_author_check check (author is null or char_length(author) <= 200),
  constraint profile_favourites_cover_url_check check (cover_url is null or (char_length(cover_url) <= 500 and cover_url ~ '^https://(covers\.openlibrary\.org|assets\.hardcover\.app)/')),
  constraint profile_favourites_note_check check (note is null or char_length(note) between 1 and 140)
);
-- The same book only once in a person's three.
create unique index if not exists profile_favourites_one_each on public.profile_favourites (member_id, lower(btrim(title)), lower(btrim(coalesce(author, ''))));

alter table public.profile_favourites enable row level security;
revoke all on table public.profile_favourites from public, anon, authenticated, service_role;
grant references, trigger, truncate on table public.profile_favourites to service_role;

create or replace function private.favourites_json(p_member uuid)
 returns json
 language sql
 stable
 set search_path to ''
as $function$
  select coalesce(json_agg(json_build_object('slot', f.slot, 'title', f.title, 'author', f.author, 'cover_url', f.cover_url, 'note', f.note)
                           order by f.slot), '[]'::json)
    from public.profile_favourites f where f.member_id = p_member;
$function$;

create or replace function public.set_profile_about(p_bio text)
 returns json
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  me uuid := public.current_member();
  b text := nullif(btrim(coalesce(p_bio, '')), '');
begin
  if me is null then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  begin
    update public.members set bio = b where id = me;
  exception when check_violation then
    return json_build_object('ok', false, 'error', 'BAD_BIO');
  end;
  return json_build_object('ok', true, 'bio', b);
end;
$function$;

create or replace function public.set_favourite(p_slot integer, p_title text, p_author text, p_cover_url text, p_note text)
 returns json
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  me uuid := public.current_member();
  a text := nullif(btrim(coalesce(p_author, '')), '');
  n text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if me is null then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  if p_slot is null or p_slot not between 1 and 3 then return json_build_object('ok', false, 'error', 'BAD_SLOT'); end if;
  begin
    insert into public.profile_favourites (member_id, slot, title, author, cover_url, note)
    values (me, p_slot, btrim(coalesce(p_title, '')), a, p_cover_url, n)
    on conflict (member_id, slot) do update
      set title = excluded.title, author = excluded.author, cover_url = excluded.cover_url, note = excluded.note;
  exception
    when unique_violation then return json_build_object('ok', false, 'error', 'ALREADY_PICKED');
    when check_violation then return json_build_object('ok', false, 'error', 'BAD_BOOK');
  end;
  return json_build_object('ok', true, 'favourites', private.favourites_json(me));
end;
$function$;

create or replace function public.remove_favourite(p_slot integer)
 returns json
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  me uuid := public.current_member();
begin
  if me is null then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  delete from public.profile_favourites where member_id = me and slot = p_slot;
  return json_build_object('ok', true, 'favourites', private.favourites_json(me));
end;
$function$;

-- One person as the club sees them. null when they aren't in that club.
create or replace function public.member_profile(p_club uuid, p_member uuid)
 returns json
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
begin
  if not public.is_club_member(p_club) then raise exception 'NOT_ALLOWED' using errcode = 'P0001'; end if;
  return (select json_build_object('id', cm.member_id, 'name', cm.display_name, 'role', cm.role, 'joined', cm.joined_at,
            'colour', m.avatar_colour, 'photo', m.avatar_url, 'bio', m.bio,
            'links', json_build_object('hardcover', m.hardcover_url, 'goodreads', m.goodreads_url),
            'favourites', private.favourites_json(m.id))
          from public.club_members cm join public.members m on m.id = cm.member_id
          where cm.club_id = p_club and cm.member_id = p_member and not cm.hidden);
end;
$function$;

revoke all on function public.set_profile_about(text) from public, anon, authenticated, service_role;
grant execute on function public.set_profile_about(text) to authenticated;
revoke all on function public.set_favourite(integer, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.set_favourite(integer, text, text, text, text) to authenticated;
revoke all on function public.remove_favourite(integer) from public, anon, authenticated, service_role;
grant execute on function public.remove_favourite(integer) to authenticated;
revoke all on function public.member_profile(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.member_profile(uuid, uuid) to authenticated;

-- Your own, for Profile. A function of its own, not part of my_clubs, so this file never has to rewrite my_clubs
-- (which other changes also rewrite, and a copy made earlier would undo theirs).
create or replace function public.my_profile()
 returns json
 language sql
 stable security definer
 set search_path to ''
as $function$
  select json_build_object('bio', m.bio,
           'links', json_build_object('hardcover', m.hardcover_url, 'goodreads', m.goodreads_url),
           'favourites', private.favourites_json(m.id))
    from public.members m where m.id = public.current_member();
$function$;
revoke all on function public.my_profile() from public, anon, authenticated, service_role;
grant execute on function public.my_profile() to authenticated;
