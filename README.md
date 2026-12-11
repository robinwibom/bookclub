# Next Read

A small board for our book club. Anyone with the link can suggest books. Each member picks a name and a 4-digit PIN and ranks their top 3. Only the admin sees everyone's lists and the points, and starts the next book.

Live at **https://robinwibom.github.io/bookclub/**

## How it works

- Plain HTML, CSS and JavaScript with no build step. GitHub Pages serves the `main` branch.
- [Supabase](https://supabase.com) stores the books and rankings. Each browser signs in anonymously and invisibly. A name and PIN link that browser to a member, so a list follows the person to another phone or computer.
- The database rules do the enforcing. `supabase/schema.sql` sets up books and read marks: anyone can add, edit or remove books (removing only hides a book). `supabase/ranking.sql` adds members and rankings: a ranking holds at most 3 suggestions, members change only their own list, PINs are stored hashed and nobody can read them, five wrong PINs lock a name for 15 minutes, and only the admin can read other lists, see results, or start and finish a book.
- Points: 3 for a 1st place, 2 for 2nd, 1 for 3rd. Only complete lists count. Starting a book clears every list for the next round (the old lists are kept in `cleared_ranks`).
- Covers come from [Open Library](https://openlibrary.org).
- `.github/workflows/keepalive.yml` reads one row every 3 days so the free Supabase project never pauses.

## Settings

The site name, theme and Supabase project are in `config.js`. The publishable key in it is meant to be public.

## Admin

- Restore a removed book: in the Supabase table editor, open `books` and clear its `deleted_at` value.
- Make someone admin: in the SQL editor, run `update members set is_admin = true where lower(name) = lower('Robin');`
- Someone forgot their PIN: delete their member with `delete from members where lower(name) = lower('Name');`. Their list goes with it, and they can join again with the same name.

## Publishing a change

GitHub Pages lets browsers keep files for up to 10 minutes. `index.html` loads `style.css` and `app.js` with a `?v=` version, so bump that value in both places with every change and people get the new code as soon as `index.html` refreshes.
