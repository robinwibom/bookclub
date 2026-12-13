-- New club badge symbols and colours (Lucide icons, see docs/third-party.md).
-- Run once in the Supabase SQL editor, after clubs.sql. Safe to run again.
--
-- Retired: the symbols wave, key and mountain, and the colour #2f4858 (dark slate blue).
-- Clubs that used them move to the nearest thing that is still offered:
--   wave -> feather, key -> puzzle, mountain -> telescope, #2f4858 -> #22577a (blue).
alter table public.clubs drop constraint if exists clubs_symbol_check;

update public.clubs set symbol = case symbol
  when 'wave' then 'feather'
  when 'key' then 'puzzle'
  when 'mountain' then 'telescope'
end
where symbol in ('wave', 'key', 'mountain');

update public.clubs set colour = '#22577a' where colour = '#2f4858';

alter table public.clubs add constraint clubs_symbol_check
  check (symbol in ('book', 'moon', 'cup', 'leaf', 'star', 'bookmarked', 'bookmark', 'glasses', 'feather', 'sparkles', 'wand',
                    'rocket', 'telescope', 'swords', 'puzzle', 'crown', 'ghost', 'heart'));
