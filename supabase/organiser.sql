-- ---------- Organiser, and a separate Admin ----------
-- Step 2 of ADR 0002. A club's top role is now "organiser" (it was "admin"),
-- and "admin" means one person: the service owner, kept in service_admins.
-- Nothing changes in what anyone may do; only the names, and the new table.
--
-- Run this once, together with the app version that calls the new names
-- (organiser_results, role "organiser"). A browser tab opened before the
-- deploy keeps calling admin_results until it reloads.

-- ---------- the stored role ----------

alter table public.club_members drop constraint club_members_role_check;
alter table public.members drop constraint members_role_check;

update public.club_members set role = 'organiser' where role = 'admin';
update public.members set role = 'organiser' where role = 'admin';

alter table public.club_members
  add constraint club_members_role_check check (role in ('reader', 'moderator', 'organiser'));
alter table public.members
  add constraint members_role_check check (role in ('reader', 'moderator', 'organiser'));

-- Role changes already in History name the old role.
update public.history
   set detail = detail
     || case when detail->>'from' = 'admin' then jsonb_build_object('from', 'organiser') else '{}'::jsonb end
     || case when detail->>'to' = 'admin' then jsonb_build_object('to', 'organiser') else '{}'::jsonb end
 where action = 'role' and (detail->>'from' = 'admin' or detail->>'to' = 'admin');

-- ---------- the helpers ----------

-- Renaming keeps every grant, and every policy that calls them keeps working.
alter function public.is_admin(uuid) rename to is_organiser;
alter function public.admin_results(uuid) rename to organiser_results;

-- Every function that still says is_admin or 'admin' is re-created from its own
-- definition with the new names, so nothing else about it can drift. The
-- check at the end fails the whole migration if one is missed.
do $$
declare
  f record;
  def text;
begin
  for f in
    select p.oid
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.prokind = 'f'
       and pg_get_functiondef(p.oid) ~ 'is_admin|''admin''|admin_results'
  loop
    def := pg_get_functiondef(f.oid);
    def := replace(def, 'is_admin', 'is_organiser');
    def := replace(def, '''admin''', '''organiser''');
    def := replace(def, 'admin_results', 'organiser_results');
    execute def;
  end loop;

  if exists (
    select 1 from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.prokind = 'f'
       and pg_get_functiondef(p.oid) ~ 'is_admin|''admin''|admin_results'
  ) then
    raise exception 'A function still uses the old admin names';
  end if;
end
$$;

-- ---------- policy names ----------

alter policy "Members read their own ranking, the club's admins read all" on public.ranks
  rename to "Members read their own ranking, the club's organisers read all";
alter policy "Members read their own ratings, the club's admins read all" on public.ratings
  rename to "Members read their own ratings, the club's organisers read all";
alter policy "The club's admins read its history" on public.history
  rename to "The club's organisers read its history";
-- The three "Club admins ... club photos" policies on storage.objects keep their
-- names: that table belongs to Supabase's storage role, so only the dashboard
-- can rename them. They call can_manage_photo, which is rewritten above.

-- ---------- Admin: the service owner ----------

-- One row per admin, added by hand in the SQL editor, never by the app:
--   insert into public.service_admins (member_id)
--   select id from public.members where lower(btrim(name)) = lower('Robin');
create table public.service_admins (
  member_id uuid primary key references public.members(id) on delete cascade,
  added_at  timestamptz not null default now()
);
alter table public.service_admins enable row level security;
revoke all on public.service_admins from anon, authenticated;

-- Is the signed-in account an Admin? Not about any club: see is_organiser(club).
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.service_admins a where a.member_id = public.current_member());
$$;
revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;
