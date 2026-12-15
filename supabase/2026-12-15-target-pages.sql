-- A club's target page count, for clubs that aim for books of a certain length (say 200 to 300 pages).
--
--   pages_min / pages_max   the range, each optional (null means no limit on that side). 1 to 20000, and the
--                           lowest can't be above the highest. It never blocks anything: the app only colours the
--                           page count of a suggestion that falls outside it (amber when it's close, red when it's far).
--
-- Organisers set it with set_club_pages (Club settings, Rules). Members get it from my_clubs.

alter table public.clubs
  add column pages_min integer,
  add column pages_max integer;

alter table public.clubs
  add constraint clubs_pages_min_check check (pages_min between 1 and 20000),
  add constraint clubs_pages_max_check check (pages_max between 1 and 20000),
  add constraint clubs_pages_order_check check (pages_min is null or pages_max is null or pages_min <= pages_max);

create or replace function public.set_club_pages(p_club uuid, p_min integer, p_max integer)
returns json
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_organiser(p_club) then return json_build_object('ok', false, 'error', 'NOT_ALLOWED'); end if;
  update public.clubs set pages_min = p_min, pages_max = p_max where id = p_club;
  perform public.log_history('club_changed', null, '{}'::jsonb, p_club);
  return json_build_object('ok', true);
exception when check_violation then
  return json_build_object('ok', false, 'error', 'BAD_PAGES');
end;
$$;

revoke all on function public.set_club_pages(uuid, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.set_club_pages(uuid, integer, integer) to authenticated;

-- my_clubs, with the range next to the other rules.
create or replace function public.my_clubs()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object('account', public.current_member(),
    'profile', (select json_build_object('colour', m.avatar_colour, 'photo', m.avatar_url)
                from public.members m where m.id = public.current_member()),
    'clubs', coalesce((select json_agg(
        (public.club_json(c)::jsonb || jsonb_build_object('name_here', m.display_name, 'role', m.role,
                                                          'suspended', c.suspended_at is not null,
                                                          'max_suggestions', c.max_suggestions,
                                                          'show_suggester', c.show_suggester,
                                                          'show_top3', c.show_top3,
                                                          'top_n', c.top_n,
                                                          'places', private.club_places(c.id),
                                                          'is_public', c.is_public,
                                                          'pages_min', c.pages_min,
                                                          'pages_max', c.pages_max))::json
        order by m.joined_at)
      from public.club_members m join public.clubs c on c.id = m.club_id
      where m.member_id = public.current_member()), '[]'::json));
$$;
