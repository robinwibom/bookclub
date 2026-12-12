-- Nobody can put a book they suggested into their own top 3. Applied as the
-- migration own_books, together with top_candidates.sql (create or replace),
-- whose scoring now skips own-book picks and asks each member for three books
-- they didn't suggest (or as many as there are).
-- A book is someone's own when any device linked to them added it
-- (books.added_by is the device's anonymous user id).

create or replace function public.owns_book(p_member uuid, p_added_by uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.member_devices d where d.member_id = p_member and d.user_id = p_added_by);
$$;
revoke execute on function public.owns_book(uuid, uuid) from public, anon, authenticated;

-- Who this browser is, or null. own_books: suggestions this member added.
create or replace function public.whoami()
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('id', m.id, 'name', m.name, 'is_admin', m.is_admin,
    'own_books', coalesce((select json_agg(b.id) from public.books b
      where b.status = 'suggested' and b.deleted_at is null and public.owns_book(m.id, b.added_by)), '[]'::json))
  from public.members m where m.id = public.current_member();
$$;

-- Save this member's top 3, in order. Up to 3 different suggestions, none their own.
create or replace function public.set_ranking(p_books uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.current_member();
  n int := coalesce(array_length(p_books, 1), 0);
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  if n > 3 then raise exception 'TOO_MANY' using errcode = 'P0001'; end if;
  if n <> (select count(distinct b) from unnest(p_books) b) then raise exception 'DUPLICATE' using errcode = 'P0001'; end if;
  if exists (
    select 1 from unnest(p_books) b
    where not exists (select 1 from public.books k where k.id = b and k.status = 'suggested' and k.deleted_at is null)
  ) then raise exception 'NOT_SUGGESTION' using errcode = 'P0001'; end if;
  if exists (
    select 1 from unnest(p_books) b join public.books k on k.id = b where public.owns_book(me, k.added_by)
  ) then raise exception 'OWN_BOOK' using errcode = 'P0001'; end if;
  delete from public.ranks where member_id = me;
  insert into public.ranks (member_id, position, book_id)
  select me, ord, b from unnest(p_books) with ordinality as t(b, ord);
end;
$$;
