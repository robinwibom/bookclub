-- The invite page greets a newcomer with who is already in the club: the first few members'
-- names and avatars, oldest first. Hidden members never show. Everything else is as before.
create or replace function public.club_preview(p_code text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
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
                where m.member_id = public.current_member() order by m.joined_at desc limit 1),
    'faces', coalesce((select jsonb_agg(jsonb_build_object('id', f.member_id, 'name', f.display_name,
                                                           'colour', f.avatar_colour, 'photo', f.avatar_url) order by f.joined_at)
                       from (select m.member_id, m.display_name, m.joined_at, a.avatar_colour, a.avatar_url
                             from public.club_members m join public.members a on a.id = m.member_id
                             where m.club_id = c.id and not m.hidden
                             order by m.joined_at limit 5) f), '[]'::jsonb)))::json;
end;
$$;

revoke all on function public.club_preview(text) from public, anon, authenticated, service_role;
grant execute on function public.club_preview(text) to authenticated;
