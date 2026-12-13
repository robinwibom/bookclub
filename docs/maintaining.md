# Maintainer notes

Moved out of the README, which is now written for club members. The text below is unchanged.

## How it works

- Plain HTML, CSS and JavaScript with no build step. GitHub Pages serves the `main` branch.
- [Supabase](https://supabase.com) stores the books and rankings. Each browser signs in anonymously and invisibly. A name and PIN link that browser to a member, so a list follows the person to another phone or computer.
- The database rules do the enforcing. `supabase/schema.sql` sets up books and read marks: anyone can add, edit or remove books (removing only hides a book). `supabase/ranking.sql` adds members and rankings: a ranking holds at most 3 suggestions, members change only their own list, PINs are stored hashed and nobody can read them, five wrong PINs lock a name for 15 minutes, and only the admin can read other lists, see results, or start and finish a book.
- Clubs: `supabase/clubs.sql` (needs `roles.sql` and `sessions.sql` first) adds `clubs` and `club_members` (your name and role per club), puts a `club_id` on books, picks and history, and makes every rule and function club-aware. A browser's account is the old member row; sign in on a new phone with your name in any of your clubs and your PIN. A club's colour can be left empty (`supabase/club_no_colour.sql`), so a photo isn't tinted. Club photos (badge and banner) go to the public `club-photos` storage bucket, under the club's own folder, which only its organisers can write to. See `docs/adr/0001-multiple-clubs.md`.
- Profiles: each account has a colour and an optional photo (`supabase/profile.sql`, run after `clubs.sql`). Your Profile on Your clubs has Add/Change photo, Remove, and eight colour swatches that save as you tap them. With no colour chosen, the app picks one from the account id. The app cuts a square from the middle of the photo, shrinks it to 256 px and uploads a JPEG of about 30 KB to the public `profile-photos` bucket (256 KB hard limit), always as `<account id>/avatar.jpg`, replaced in place, so an account never holds more than one file. Avatars show on Your clubs, in Profile, in Members and in Top candidates. **Deleting an account must also remove that file through the Storage API** (`remove(['<id>/avatar.jpg'])`); deleting `storage.objects` rows in SQL leaves the file behind.
- Points: 3 for a 1st place, 2 for 2nd, 1 for 3rd. Only complete lists count. Starting a book clears every list for the next round (the old lists are kept in `cleared_ranks`).
- Covers come from [Open Library](https://openlibrary.org), looked up from the title.
- The Suggest form has one field, "Title or link". Type a title and it searches for the book (`book-search`); paste a Goodreads or Hardcover link into the same field and the title, author, page count, cover and description fill in from [Hardcover](https://hardcover.app). "Can't find it? Add details manually" opens the author, pages and description fields. Suggest stays disabled until a book is picked (Yes, use it, or an imported link) or manual details are in. Cards show the start of the description, and the book's sheet shows it in full under "About the book". It can be typed or edited by hand too. The `book-from-link` Edge Function does the lookup (Hardcover's token can't be used in the browser). A Goodreads link is matched through Hardcover's own Goodreads ids. The Hardcover page it finds is saved on the book, so the rating lookup at Read uses that exact book. `supabase/covers.sql` lets covers come from Hardcover's image host. Cards show the page count next to the author (`supabase/pages.sql`). The rating lookup at Read fills it in too when a book has none, and it can be typed in the form.
- Ratings: members rate books on the Read shelf from 0 to 5 in half steps. Rating is two steps: pick your stars (drag to the far left for 0), then press Vote. Only after you vote (or say you didn't read it) do your score, the group average (Group) and the Hardcover rating (Other) appear side by side, so the others can't sway yours. You can change your stars afterwards and press Update, or take your rating back with Remove next to your score, which hides the other scores again. When a book moves to Read, everyone with a name gets a "What did you think?" screen once per visit until they rate it or say they didn't read it. Everyone sees the group average; who gave what is visible only to the member and the club's organisers. `supabase/ratings.sql` holds the tables and rules.
- The outside rating comes from [Hardcover](https://hardcover.app). When a moderator or organiser moves a book to Read, the `hardcover-rating` Edge Function (`supabase/functions/hardcover-rating/`, sharing `supabase/functions/_shared/hardcover.ts` with `book-from-link`) looks it up and stores Hardcover's average, count and link on the book. Anyone can correct it in the book's Edit form.
- Meetings: the book being read is split into meetings, each with a date, how far to read (pages or chapters) and an optional ask: everyone brings a quote, or one member has a task. The Reading now card shows the path through the book with the stretch to read now in gold, and the date turns into Tomorrow and Tonight as it nears. Moderators and organisers plan meetings from the card's sheet, where tapping a piece of the path shows that meeting; readers answer the ask. The coming meeting's quotes stay hidden (you see your own) until a moderator shows them at the meeting; past meetings' quotes are open to everyone. `supabase/sessions.sql` holds the tables and functions (needs `roles.sql` first).
- `.github/workflows/keepalive.yml` reads one row every 3 days so the free Supabase project never pauses.

## Settings

The site name, theme and Supabase project are in `config.js`. The publishable key in it is meant to be public.

## Admin

- Restore a removed book: in the Supabase table editor, open `books` and clear its `deleted_at` value.
- Roles: Reader, Moderator and Organiser are per club (an organiser changes them under Members). Admin is not a club role; it is the service owner, kept in `service_admins` (`supabase/organiser.sql`, ADR 0002). Make yourself Admin once, in the SQL editor: `insert into public.service_admins (member_id) select id from public.members where lower(btrim(name)) = lower('Robin');`
- Someone forgot their PIN: delete their member with `delete from members where lower(name) = lower('Name');`. Their list goes with it, and they can join again with the same name.

- Connect Hardcover (once a year, as its tokens expire): sign in at hardcover.app, copy the API token from Settings, then in the Supabase dashboard open Edge Functions, Secrets, and save it as `HARDCOVER_TOKEN`. Until then, books move to Read without a Hardcover rating, and it can be typed in with Edit. Pasted links can't be imported either, so type the title and add the details manually.

## Publishing a change

Deploy an Edge Function together with `supabase/functions/_shared/`, which both functions import.


GitHub Pages lets browsers keep files for up to 10 minutes. `index.html` loads `style.css` and `app.js` with a `?v=` version, so bump that value everywhere it appears in `index.html` (the stylesheet, the `app.js` script and its `modulepreload` link) with every change and people get the new code as soon as `index.html` refreshes. `vendor/supabase.js` has its own version in its `?v=`; see `docs/third-party.md`.
