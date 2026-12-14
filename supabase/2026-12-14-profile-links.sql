-- A person can add links to their own Hardcover and Goodreads profiles, and Profile shows them.
-- Only the account itself can read them (members has row level security and no client grants;
-- my_clubs returns them as part of your own profile). Deleting the account removes them with the row.
-- The app leaves the Links section out until my_clubs returns `links`, so the order of rollout doesn't matter.

alter table public.members add column if not exists hardcover_url text;
alter table public.members add column if not exists goodreads_url text;

alter table public.members drop constraint if exists members_hardcover_url_check;
alter table public.members add constraint members_hardcover_url_check
  check (hardcover_url is null or (length(hardcover_url) <= 200 and hardcover_url ~ '^https://(www\.)?hardcover\.app/[^\s]+$'));
alter table public.members drop constraint if exists members_goodreads_url_check;
alter table public.members add constraint members_goodreads_url_check
  check (goodreads_url is null or (length(goodreads_url) <= 200 and goodreads_url ~ '^https://(www\.)?goodreads\.com/[^\s]+$'));

create or replace function public.set_profile_links(p_hardcover text, p_goodreads text)
 returns json
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  me uuid := public.current_member();
  hc text := nullif(btrim(coalesce(p_hardcover, '')), '');
  gr text := nullif(btrim(coalesce(p_goodreads, '')), '');
begin
  if me is null then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  begin
    update public.members set hardcover_url = hc, goodreads_url = gr where id = me;
  exception when check_violation then
    return json_build_object('ok', false, 'error', 'BAD_LINK');
  end;
  return json_build_object('ok', true, 'links', json_build_object('hardcover', hc, 'goodreads', gr));
end;
$function$;

revoke all on function public.set_profile_links(text, text) from public, anon, authenticated, service_role;
grant execute on function public.set_profile_links(text, text) to authenticated;

create or replace function public.my_clubs()
 returns json
 language sql
 stable security definer
 set search_path to ''
as $function$
  select json_build_object('account', public.current_member(),
    'profile', (select json_build_object('colour', m.avatar_colour, 'photo', m.avatar_url,
                  'links', json_build_object('hardcover', m.hardcover_url, 'goodreads', m.goodreads_url))
                from public.members m where m.id = public.current_member()),
    'clubs', coalesce((select json_agg(
        (public.club_json(c)::jsonb || jsonb_build_object('name_here', m.display_name, 'role', m.role,
                                                          'suspended', c.suspended_at is not null))::json
        order by m.joined_at)
      from public.club_members m join public.clubs c on c.id = m.club_id
      where m.member_id = public.current_member()), '[]'::json));
$function$;
