-- A person can choose "no colour" for their profile picture: with a photo it means no outline,
-- without one the letter sits on plain charcoal. It is saved as the text 'none' in avatar_colour.
-- null still means "never chose", and the app picks a colour from the account id.
-- Apps that don't know 'none' yet read it as "never chose", so the order of rollout doesn't matter.

alter table public.members drop constraint if exists members_avatar_colour_check;
alter table public.members add constraint members_avatar_colour_check
  check (avatar_colour ~ '^#[0-9a-f]{6}$' or avatar_colour = 'none');

create or replace function public.set_avatar(p_colour text, p_photo_url text)
 returns json
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  me uuid := public.current_member();
begin
  if me is null then return json_build_object('ok', false, 'error', 'NO_MEMBER'); end if;
  if p_colour is not null and p_colour <> 'none' and p_colour !~ '^#[0-9a-f]{6}$' then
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

revoke all on function public.set_avatar(text, text) from public, anon, authenticated, service_role;
grant execute on function public.set_avatar(text, text) to authenticated;
