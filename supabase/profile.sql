-- ---------- Profile: a colour and a photo for each person ----------
-- Needs clubs.sql and organiser.sql first (it calls is_organiser), and limits_reports.sql (my_clubs reports suspended clubs). Run it once in the Supabase SQL editor; safe to run again.
-- Applied to the live database on 2026-12-13.
--
-- The colour and the photo belong to the account, so they follow a person into
-- every club. No colour chosen yet (null) means the app picks one from the id.
--
-- Photos are small by design. The app cuts a square from the middle, shrinks it
-- to 256 px and saves a JPEG of about 20 to 40 KB; the bucket refuses anything
-- over 256 KB. Each account has exactly one file, `<account id>/avatar.jpg`,
-- replaced in place, so a person can never hold more than one photo.
--
-- Deleting an account must remove that file too. Do it through the Storage API
-- (`storage.from('profile-photos').remove([id + '/avatar.jpg'])`), not with SQL
-- on storage.objects, which would leave the file itself behind.

alter table public.members
  add column if not exists avatar_colour text check (avatar_colour ~ '^#[0-9a-f]{6}$'),
  add column if not exists avatar_url text;

-- The photo must be this account's own file in the profile-photos bucket.
alter table public.members drop constraint if exists members_avatar_url_check;
alter table public.members add constraint members_avatar_url_check check (
  avatar_url is null or avatar_url ~ (
    '^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/profile-photos/' || id::text || '/avatar\.jpg\?v=[0-9]+$'));

-- ---------- photo storage ----------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-photos', 'profile-photos', true, 262144, array['image/jpeg'])
on conflict (id) do nothing;

-- Only you can write your own file. Reading goes through the public URL.
drop policy if exists "Add own profile photo" on storage.objects;
create policy "Add own profile photo" on storage.objects for insert to authenticated
  with check (bucket_id = 'profile-photos' and name = (select public.current_member())::text || '/avatar.jpg');
drop policy if exists "See own profile photo" on storage.objects;
create policy "See own profile photo" on storage.objects for select to authenticated
  using (bucket_id = 'profile-photos' and name = (select public.current_member())::text || '/avatar.jpg');
drop policy if exists "Replace own profile photo" on storage.objects;
create policy "Replace own profile photo" on storage.objects for update to authenticated
  using (bucket_id = 'profile-photos' and name = (select public.current_member())::text || '/avatar.jpg')
  with check (bucket_id = 'profile-photos' and name = (select public.current_member())::text || '/avatar.jpg');
drop policy if exists "Remove own profile photo" on storage.objects;
create policy "Remove own profile photo" on storage.objects for delete to authenticated
  using (bucket_id = 'profile-photos' and name = (select public.current_member())::text || '/avatar.jpg');

-- ---------- saving ----------

-- Colour and photo in one call. A null colour goes back to the default, a null
-- photo removes the photo.
create or replace function public.set_avatar(p_colour text, p_photo_url text)
returns json language plpgsql security definer set search_path = '' as $$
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
$$;
revoke execute on function public.set_avatar(text, text) from public, anon;
grant execute on function public.set_avatar(text, text) to authenticated;

-- ---------- showing ----------

-- Your own colour and photo come with the account.
create or replace function public.my_clubs()
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('account', public.current_member(),
    'profile', (select json_build_object('colour', m.avatar_colour, 'photo', m.avatar_url)
                from public.members m where m.id = public.current_member()),
    'clubs', coalesce((select json_agg(
        (public.club_json(c)::jsonb || jsonb_build_object('name_here', m.display_name, 'role', m.role,
                                                          'suspended', c.suspended_at is not null))::json
        order by m.joined_at)
      from public.club_members m join public.clubs c on c.id = m.club_id
      where m.member_id = public.current_member()), '[]'::json));
$$;

-- Members (for everyone in the club; "locked" only for organisers) and the people in Top candidates show them too.
create or replace function public.list_members(p_club uuid)
returns json language plpgsql stable security definer set search_path = '' as $$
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
$$;

create or replace function public.organiser_results(p_club uuid)
returns json language plpgsql stable security definer set search_path = '' as $$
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
$$;
