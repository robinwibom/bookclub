-- ---------- Move a read book back ----------
-- For a book moved to Read by mistake. The member who finishes books can put
-- it back as the current read (only when nothing else is being read) or back
-- among the suggestions. Ratings already given stay where they are, so
-- finishing it again brings them back. Stars and top-3 lists cleared when the
-- book was chosen are not restored: that round has moved on.
-- Applied as the migration move_back.
create or replace function public.move_back(p_book uuid, p_to text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.books where id = p_book and status = 'read' and deleted_at is null) then
    raise exception 'NOT_READ' using errcode = 'P0001';
  end if;

  if p_to = 'reading' then
    if exists (select 1 from public.books where status = 'reading' and deleted_at is null) then
      raise exception 'ALREADY_READING' using errcode = 'P0001';
    end if;
    update public.books
       set status = 'reading', started_at = coalesce(started_at, now()), finished_at = null
     where id = p_book;
  elsif p_to = 'suggested' then
    update public.books
       set status = 'suggested', started_at = null, finished_at = null
     where id = p_book;
  else
    raise exception 'BAD_TARGET' using errcode = 'P0001';
  end if;
end;
$$;

revoke execute on function public.move_back(uuid, text) from public, anon;
grant execute on function public.move_back(uuid, text) to authenticated;
