-- More badge symbols for clubs (Lucide icons, see docs/third-party.md).
-- Run once in the Supabase SQL editor, after clubs.sql. Safe to run again.
-- Wave, key and mountain stay allowed so clubs that already use them keep working.
alter table public.clubs drop constraint if exists clubs_symbol_check;
alter table public.clubs add constraint clubs_symbol_check
  check (symbol in ('book', 'moon', 'cup', 'leaf', 'star', 'wave', 'key', 'mountain',
                    'bookmarked', 'bookmark', 'glasses', 'feather', 'sparkles', 'wand', 'rocket', 'telescope', 'swords', 'crown', 'ghost', 'heart', 'puzzle'));
