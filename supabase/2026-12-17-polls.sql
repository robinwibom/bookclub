-- Club polls: a question with 2 to 8 answers that a club votes on ("How often should we meet?").
--
--   polls          one row per poll: the question, whether people may pick several answers (multi), whether
--                  the result names who voted for what (show_voters, fixed when the poll is made), an optional
--                  closing day (closes_at is the end of that day, Stockholm time) and closed_at, set when a
--                  moderator or organiser closes it early.
--   poll_options   its answers, in order.
--   poll_votes     one row per person per chosen answer.
--
-- Moderators and organisers make and close polls; everyone in the club votes, and can change their vote until
-- the poll closes. Counts (and names, when the poll shows them) are held back until you have voted or the
-- poll is closed, so the others can't sway you. A club can have 5 open polls at a time.
--
-- The tables can't be read or written directly: everything goes through the functions below. Leaving a club,
-- being removed from it or deleting the account takes a person's votes with them.

create table public.polls (
  id uuid default gen_random_uuid() not null,
  club_id uuid not null,
  question text not null,
  multi boolean default false not null,
  show_voters boolean default false not null,
  closes_at timestamp with time zone,
  closed_at timestamp with time zone,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint polls_pkey primary key (id),
  constraint polls_club_id_fkey foreign key (club_id) references public.clubs(id) on delete cascade,
  constraint polls_created_by_fkey foreign key (created_by) references public.members(id) on delete set null,
  constraint polls_question_check check (char_length(btrim(question)) between 1 and 120)
);
create index polls_club_idx on public.polls (club_id, created_at desc);

create table public.poll_options (
  id uuid default gen_random_uuid() not null,
  poll_id uuid not null,
  position integer not null,
  label text not null,
  constraint poll_options_pkey primary key (id),
  constraint poll_options_poll_id_fkey foreign key (poll_id) references public.polls(id) on delete cascade,
  constraint poll_options_label_check check (char_length(btrim(label)) between 1 and 60)
);
create index poll_options_poll_idx on public.poll_options (poll_id, position);

create table public.poll_votes (
  option_id uuid not null,
  member_id uuid not null,
  poll_id uuid not null,
  voted_at timestamp with time zone default now() not null,
  constraint poll_votes_pkey primary key (option_id, member_id),
  constraint poll_votes_option_id_fkey foreign key (option_id) references public.poll_options(id) on delete cascade,
  constraint poll_votes_member_id_fkey foreign key (member_id) references public.members(id) on delete cascade,
  constraint poll_votes_poll_id_fkey foreign key (poll_id) references public.polls(id) on delete cascade
);
create index poll_votes_poll_idx on public.poll_votes (poll_id, member_id);

alter table public.polls enable row level security;
alter table public.poll_options enable row level security;
alter table public.poll_votes enable row level security;
revoke all on table public.polls, public.poll_options, public.poll_votes from public, anon, authenticated, service_role;
grant references, trigger, truncate on table public.polls, public.poll_options, public.poll_votes to service_role;

-- Is this poll still taking votes?
create or replace function private.poll_is_open(p public.polls)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p.closed_at is null and (p.closes_at is null or now() < p.closes_at);
$$;

revoke all on function private.poll_is_open(public.polls) from public, anon, authenticated, service_role;

-- A club's polls, newest first, for its members. A poll holds back its counts until you have voted or it is
-- closed ('results' is null until then); 'names' is filled only for a poll that shows who voted.
create or replace function public.club_polls(p_club uuid)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.is_club_member(p_club) then coalesce((
    select json_agg(json_build_object(
      'id', p.id,
      'question', p.question,
      'multi', p.multi,
      'show_voters', p.show_voters,
      'closes_at', p.closes_at,
      'closed_at', case when private.poll_is_open(p) then null else coalesce(p.closed_at, p.closes_at - interval '1 minute') end,
      'open', private.poll_is_open(p),
      'created_at', p.created_at,
      'made_by_me', p.created_by = public.current_member(),
      'voters', (select count(distinct v.member_id) from public.poll_votes v where v.poll_id = p.id),
      'members', (select count(*) from public.club_members cm where cm.club_id = p.club_id and not cm.hidden),
      'mine', coalesce((select json_agg(v.option_id) from public.poll_votes v
                         where v.poll_id = p.id and v.member_id = public.current_member()), '[]'::json),
      'options', (
        select json_agg(json_build_object(
          'id', o.id, 'label', o.label,
          'count', case when private.poll_is_open(p) and not exists (
                            select 1 from public.poll_votes v where v.poll_id = p.id and v.member_id = public.current_member())
                        then null else (select count(*) from public.poll_votes v where v.option_id = o.id) end,
          'names', case when p.show_voters and (not private.poll_is_open(p) or exists (
                            select 1 from public.poll_votes v where v.poll_id = p.id and v.member_id = public.current_member()))
                        then coalesce((select json_agg(cm.display_name order by cm.display_name)
                                         from public.poll_votes v
                                         join public.club_members cm on cm.club_id = p.club_id and cm.member_id = v.member_id
                                        where v.option_id = o.id), '[]'::json) end
        ) order by o.position)
        from public.poll_options o where o.poll_id = p.id)
    ) order by private.poll_is_open(p) desc, p.created_at desc)
    from public.polls p where p.club_id = p_club), '[]'::json) end;
$$;

revoke all on function public.club_polls(uuid) from public, anon, authenticated, service_role;
grant execute on function public.club_polls(uuid) to authenticated;

-- Make a poll. p_closes_on is the last day it takes votes (Stockholm time), or null to stay open until closed.
create or replace function public.create_poll(p_club uuid, p_question text, p_options text[], p_multi boolean,
                                              p_show_voters boolean, p_closes_on date)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  q text := btrim(coalesce(p_question, ''));
  opts text[];
  made uuid;
  i integer;
begin
  if me is null or not public.is_club_member(p_club) or not public.is_moderator(p_club) then
    return json_build_object('ok', false, 'error', 'NOT_ALLOWED');
  end if;
  if char_length(q) < 1 or char_length(q) > 120 then return json_build_object('ok', false, 'error', 'BAD_QUESTION'); end if;
  select coalesce(array_agg(btrim(o)), '{}') into opts from unnest(coalesce(p_options, '{}')) o where btrim(o) <> '';
  if coalesce(array_length(opts, 1), 0) < 2 or array_length(opts, 1) > 8 then
    return json_build_object('ok', false, 'error', 'BAD_OPTIONS');
  end if;
  if exists (select 1 from unnest(opts) o where char_length(o) > 60) then return json_build_object('ok', false, 'error', 'BAD_OPTIONS'); end if;
  if (select count(distinct lower(o)) from unnest(opts) o) < array_length(opts, 1) then
    return json_build_object('ok', false, 'error', 'DUPLICATE_OPTIONS');
  end if;
  if p_closes_on is not null and p_closes_on < (now() at time zone 'Europe/Stockholm')::date then
    return json_build_object('ok', false, 'error', 'BAD_DATE');
  end if;
  if (select count(*) from public.polls p where p.club_id = p_club and private.poll_is_open(p)) >= 5 then
    return json_build_object('ok', false, 'error', 'TOO_MANY');
  end if;
  insert into public.polls (club_id, question, multi, show_voters, closes_at, created_by)
  values (p_club, q, coalesce(p_multi, false), coalesce(p_show_voters, false),
          case when p_closes_on is null then null else ((p_closes_on + 1)::timestamp at time zone 'Europe/Stockholm') end, me)
  returning id into made;
  for i in 1 .. array_length(opts, 1) loop
    insert into public.poll_options (poll_id, position, label) values (made, i, opts[i]);
  end loop;
  return json_build_object('ok', true, 'id', made);
end;
$$;

revoke all on function public.create_poll(uuid, text, text[], boolean, boolean, date) from public, anon, authenticated, service_role;
grant execute on function public.create_poll(uuid, text, text[], boolean, boolean, date) to authenticated;

-- Vote, or change your vote: your answers become exactly p_options (one answer, unless the poll is multiple choice).
create or replace function public.vote_poll(p_poll uuid, p_options uuid[])
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  p public.polls;
  picked uuid[];
begin
  select * into p from public.polls where id = p_poll;
  if me is null or p.id is null or not public.is_club_member(p.club_id) then
    return json_build_object('ok', false, 'error', 'NOT_ALLOWED');
  end if;
  if not private.poll_is_open(p) then return json_build_object('ok', false, 'error', 'CLOSED'); end if;
  select coalesce(array_agg(distinct o.id), '{}') into picked
    from public.poll_options o where o.poll_id = p.id and o.id = any (coalesce(p_options, '{}'));
  if coalesce(array_length(picked, 1), 0) < 1 or array_length(picked, 1) <> (select count(distinct x) from unnest(p_options) x)
     or (not p.multi and array_length(picked, 1) > 1) then
    return json_build_object('ok', false, 'error', 'BAD_VOTE');
  end if;
  delete from public.poll_votes where poll_id = p.id and member_id = me and not (option_id = any (picked));
  insert into public.poll_votes (option_id, member_id, poll_id)
    select x, me, p.id from unnest(picked) x on conflict do nothing;
  return json_build_object('ok', true);
end;
$$;

revoke all on function public.vote_poll(uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.vote_poll(uuid, uuid[]) to authenticated;

-- Close a poll now (a moderator or organiser). Its result is shown to everyone from then on.
create or replace function public.close_poll(p_poll uuid)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.polls;
begin
  select * into p from public.polls where id = p_poll;
  if p.id is null or not public.is_club_member(p.club_id) or not public.is_moderator(p.club_id) then
    return json_build_object('ok', false, 'error', 'NOT_ALLOWED');
  end if;
  update public.polls set closed_at = now() where id = p.id and closed_at is null and private.poll_is_open(polls);
  return json_build_object('ok', true);
end;
$$;

revoke all on function public.close_poll(uuid) from public, anon, authenticated, service_role;
grant execute on function public.close_poll(uuid) to authenticated;

-- Delete a poll and its votes: its maker, or an organiser.
create or replace function public.remove_poll(p_poll uuid)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.polls;
begin
  select * into p from public.polls where id = p_poll;
  if p.id is null then return json_build_object('ok', true); end if;
  if not public.is_club_member(p.club_id) or not (public.is_organiser(p.club_id)
       or (p.created_by = public.current_member() and public.is_moderator(p.club_id))) then
    return json_build_object('ok', false, 'error', 'NOT_ALLOWED');
  end if;
  delete from public.polls where id = p.id;
  return json_build_object('ok', true);
end;
$$;

revoke all on function public.remove_poll(uuid) from public, anon, authenticated, service_role;
grant execute on function public.remove_poll(uuid) to authenticated;

-- A person's votes go when their membership does (leaving, being removed, deleting the account).
create or replace function private.erase_poll_votes_in_club()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.poll_votes v using public.polls p
   where p.id = v.poll_id and p.club_id = old.club_id and v.member_id = old.member_id;
  return old;
end;
$$;

revoke all on function private.erase_poll_votes_in_club() from public, anon, authenticated, service_role;

create trigger club_members_erase_poll_votes after delete on public.club_members
  for each row execute function private.erase_poll_votes_in_club();
