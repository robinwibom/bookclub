-- ---------- Cover colour ----------
-- The colour picked from a book's cover by the cover-color Edge Function,
-- used as the Reading now card's background. "none" means the cover has no
-- colour to give. Changing the cover clears it, so it is picked again.
-- Applied as the migration cover_color.
alter table public.books
  add column cover_color text check (cover_color is null or cover_color ~ '^(#[0-9a-f]{6}|none)$');

create or replace function public.clear_cover_color() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.cover_url is distinct from old.cover_url then new.cover_color := null; end if;
  return new;
end $$;

create trigger books_clear_cover_color before update of cover_url on public.books
  for each row execute function public.clear_cover_color();
