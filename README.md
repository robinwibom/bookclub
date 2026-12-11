# Next Read

A small board for our book club: anyone with the link can suggest books and give up to 3 stars. The board ranks books by stars and updates live. We pick the book together in person.

Live at **https://robinwibom.github.io/bookclub/**

## How it works

- Plain HTML, CSS and JavaScript with no build step. GitHub Pages serves the `main` branch.
- [Supabase](https://supabase.com) stores the books and stars. Each browser signs in anonymously and invisibly, so nobody needs an account.
- The database rules in `supabase/schema.sql` do the enforcing: at most 3 stars per device, each device changes only its own stars, and anyone can add, edit or remove books (removing only hides a book).
- Covers come from [Open Library](https://openlibrary.org).
- `.github/workflows/keepalive.yml` reads one row every 3 days so the free Supabase project never pauses.

## Settings

The site name, tagline, star limit and Supabase project are in `config.js`. The publishable key in it is meant to be public.

## Admin

- Restore a removed book: in the Supabase table editor, open `books` and clear its `deleted_at` value.
- Reset all stars: in the SQL editor, run `delete from stars;`

## Publishing a change

GitHub Pages lets browsers keep files for up to 10 minutes. `index.html` loads `style.css` and `app.js` with a `?v=` version, so bump that value in both places with every change and people get the new code as soon as `index.html` refreshes.
