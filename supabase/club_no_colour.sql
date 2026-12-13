-- A club can have no colour (null), so its photo badge or banner isn't tinted.
-- Run once in the Supabase SQL editor, after clubs.sql. Safe to run again.
-- Existing clubs keep the colour they have; only the club settings page sets null.
alter table public.clubs alter column colour drop not null;
