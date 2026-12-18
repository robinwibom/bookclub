-- One suggestion at a time per person in a club.
--
-- A member can have one book among a club's suggestions. Once it is read, started or removed (or the
-- member removes it themselves), they can suggest another. "A member" is the account, so a second
-- phone or computer signed in to the same account counts too (member_devices, like owns_book).
--
-- A rule on adding only: a book moved back to the suggestions (move_back) is not blocked, and people
-- who already have more than one suggestion keep them. Only a new suggestion is refused, with the
-- error ALREADY_SUGGESTED, which the app turns into a short message.

create or replace function public.books_one_suggestion_each()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid;
begin
  if new.status is distinct from 'suggested' or new.deleted_at is not null then return new; end if;
  select d.member_id into me from public.member_devices d where d.user_id = new.added_by;
  if me is null then return new; end if;
  if exists (
    select 1 from public.books b
    where b.club_id = new.club_id and b.status = 'suggested' and b.deleted_at is null
      and public.owns_book(me, b.added_by)
  ) then
    raise exception 'ALREADY_SUGGESTED' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.books_one_suggestion_each() from public, anon, authenticated, service_role;

drop trigger if exists books_one_suggestion_each on public.books;
create trigger books_one_suggestion_each
  before insert on public.books
  for each row execute function public.books_one_suggestion_each();
