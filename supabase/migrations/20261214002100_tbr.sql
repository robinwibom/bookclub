-- A personal TBR (to be read) list: books a person wants to read, kept on the account, so it follows
-- them into every club. Only the owner can see it. When suggesting a book to a club, they can pick
-- one from it.
--
-- The list holds the same details a suggestion does (title, author, pages, description, cover, link),
-- so picking one fills in the Suggest form. Writes go through the two functions below; the table
-- itself can only be read, and only your own rows.

create table public.tbr_books (
  id uuid default gen_random_uuid() not null,
  member_id uuid not null,
  title text not null,
  author text,
  pages integer,
  description text,
  cover_url text,
  link text,
  hc_url text,
  created_at timestamp with time zone default now() not null,
  constraint tbr_books_pkey primary key (id),
  constraint tbr_books_member_id_fkey foreign key (member_id) references public.members(id) on delete cascade,
  constraint tbr_books_title_check check (char_length(btrim(title)) between 1 and 200),
  constraint tbr_books_author_check check (author is null or char_length(author) <= 200),
  constraint tbr_books_pages_check check (pages is null or (pages >= 1 and pages <= 20000)),
  constraint tbr_books_description_check check (description is null or char_length(description) <= 5000),
  constraint tbr_books_cover_url_check check (cover_url is null or (char_length(cover_url) <= 500 and cover_url ~ '^https://(covers\.openlibrary\.org|assets\.hardcover\.app)/')),
  constraint tbr_books_link_check check (link is null or (link ~ '^https://' and char_length(link) <= 500)),
  constraint tbr_books_hc_url_check check (hc_url is null or (hc_url ~ '^https://hardcover\.app/' and char_length(hc_url) <= 500))
);

-- The same book once per person, ignoring capitals and spaces at the ends.
create unique index tbr_books_one_each on public.tbr_books (member_id, lower(btrim(title)), lower(btrim(coalesce(author, ''))));
create index tbr_books_member_idx on public.tbr_books (member_id, created_at desc);

alter table public.tbr_books enable row level security;
create policy "Members read their own TBR" on public.tbr_books as permissive for select to authenticated
  using (member_id = (select public.current_member()));

revoke all on table public.tbr_books from public, anon, authenticated, service_role;
grant select on table public.tbr_books to authenticated;
grant references, trigger, truncate on table public.tbr_books to service_role;

-- Put a book on your TBR. Asking again for a book that is already there changes nothing and
-- answers with the one that is. A list holds at most 500 books.
create or replace function public.add_to_tbr(
  p_title text, p_author text, p_pages integer, p_description text,
  p_cover_url text, p_link text, p_hc_url text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.current_member();
  found uuid;
begin
  if me is null then raise exception 'NO_MEMBER' using errcode = 'P0001'; end if;
  select id into found from public.tbr_books
   where member_id = me and lower(btrim(title)) = lower(btrim(p_title))
     and lower(btrim(coalesce(author, ''))) = lower(btrim(coalesce(p_author, '')));
  if found is not null then return found; end if;
  if (select count(*) from public.tbr_books where member_id = me) >= 500 then
    raise exception 'TOO_MANY' using errcode = 'P0001';
  end if;
  insert into public.tbr_books (member_id, title, author, pages, description, cover_url, link, hc_url)
  values (me, btrim(p_title), nullif(btrim(p_author), ''), p_pages, nullif(btrim(p_description), ''),
          p_cover_url, p_link, p_hc_url)
  returning id into found;
  return found;
end;
$$;

revoke all on function public.add_to_tbr(text, text, integer, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.add_to_tbr(text, text, integer, text, text, text, text) to authenticated;

-- Take a book off your TBR. Someone else's book, or one that is already gone, changes nothing.
create or replace function public.remove_from_tbr(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.tbr_books where id = p_id and member_id = public.current_member();
end;
$$;

revoke all on function public.remove_from_tbr(uuid) from public, anon, authenticated, service_role;
grant execute on function public.remove_from_tbr(uuid) to authenticated;
