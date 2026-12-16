-- Icon vote: a temporary poll on the start page where everyone with an account helps pick the app's new icon.
--
-- Each person picks up to three of nine icons, in order, like their top 3 books. Points are the same as for
-- books: 10 for a first pick, 8 for a second, 5 for a third. The score shown is points as a share of the most
-- an icon could get (everyone who voted putting it first), 0-100. Ties go to the icon with more first picks.
--
-- `icon_votes` is not readable directly: `icon_vote` returns your own picks and the totals, and
-- `set_icon_vote` replaces your picks. Drop the table and both functions when the vote is over.

create table public.icon_votes (
  member_id uuid not null,
  position smallint not null,
  icon text not null,
  created_at timestamp with time zone default now() not null,
  constraint icon_votes_pkey primary key (member_id, position),
  constraint icon_votes_member_icon_key unique (member_id, icon),
  -- The account's votes go with the account.
  constraint icon_votes_member_id_fkey foreign key (member_id) references public.members(id) on delete cascade,
  constraint icon_votes_position_check check (position between 1 and 3),
  constraint icon_votes_icon_check check (icon in ('k1', 'k2', 'k3', 'h1y', 'h2y', 'j1y', 'h1d', 'h2d', 'j1d'))
);

alter table public.icon_votes enable row level security;
revoke all on table public.icon_votes from public, anon, authenticated, service_role;
grant references, trigger, truncate on table public.icon_votes to service_role;

-- Your picks in order, how many people have voted, and each icon's points, first picks and 0-100 score.
create function public.icon_vote()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  with me as (select public.current_member() as id),
  counted as (
    select v.icon, case v.position when 1 then 10 when 2 then 8 else 5 end as pts, v.position
    from public.icon_votes v
  ),
  voters as (select count(distinct member_id) as n from public.icon_votes),
  icons as (select unnest(array['k1', 'k2', 'k3', 'h1y', 'h2y', 'j1y', 'h1d', 'h2d', 'j1d']) as icon)
  select case when (select id from me) is null then null else json_build_object(
    'mine', coalesce((select json_agg(v.icon order by v.position) from public.icon_votes v where v.member_id = (select id from me)), '[]'::json),
    'voters', (select n from voters),
    'results', (select json_agg(json_build_object(
        'icon', i.icon,
        'points', coalesce((select sum(c.pts) from counted c where c.icon = i.icon), 0),
        'firsts', (select count(*) from counted c where c.icon = i.icon and c.position = 1),
        'score', case when (select n from voters) = 0 then 0
                      else round(100.0 * coalesce((select sum(c.pts) from counted c where c.icon = i.icon), 0) / ((select n from voters) * 10)) end))
      from icons i)) end;
$$;

-- Replace your picks with `p_icons`, in order (up to three, no repeats). An empty list takes your vote back.
create function public.set_icon_vote(p_icons text[])
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  picks text[] := coalesce(p_icons, '{}');
  n int := coalesce(array_length(picks, 1), 0);
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if n > 3 then raise exception 'TOO_MANY' using errcode = 'P0001'; end if;
  if n <> (select count(distinct p) from unnest(picks) p) then raise exception 'DUPLICATE' using errcode = 'P0001'; end if;
  if exists (select 1 from unnest(picks) p where p not in ('k1', 'k2', 'k3', 'h1y', 'h2y', 'j1y', 'h1d', 'h2d', 'j1d')) then
    raise exception 'BAD_ICON' using errcode = 'P0001';
  end if;
  delete from public.icon_votes where member_id = me;
  insert into public.icon_votes (member_id, position, icon)
  select me, ord, p from unnest(picks) with ordinality as t(p, ord);
  return public.icon_vote();
end;
$$;

revoke all on function public.icon_vote() from public, anon, authenticated, service_role;
grant execute on function public.icon_vote() to authenticated;
revoke all on function public.set_icon_vote(text[]) from public, anon, authenticated, service_role;
grant execute on function public.set_icon_vote(text[]) to authenticated;
