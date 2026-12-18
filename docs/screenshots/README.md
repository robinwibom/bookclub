# README screenshots

The pictures in the main README come from a made-up world: 16 people, 3 clubs, 5 meetings' worth of reading, ratings and a To be read list. It is built in a throwaway local Postgres, **never in the live Supabase project**, so no real account or club is touched.

- `setup-db.sh` makes the local database from `supabase/migrations/20261213000000_baseline.sql` and the later files, with small stand-ins (`prelude.sql`) for what Supabase provides: roles, `auth`, Vault, cron and storage.
- `seed.js` fills it. The people, clubs and books are in `catalogue.js` and at the top of `seed.js`. Every PIN is `1234`.
- `shim.js` answers the page's calls to Supabase (sign-in, table reads and `rpc`) from that database, so the real, unchanged `app.js` runs against it. `harness.js` serves the site, points the browser at the shim, draws the book covers (`covers.js`) and pins the clock to Monday 14 December 2026, 18:30, so dates read "Tomorrow".
- `capture.js` takes the five screens at 390 x 844 (2x), rounds them and writes `docs/readme/*.webp`.

To redo the pictures after the app changes (needs the Postgres 16 server binaries, Node, Playwright with Chromium, and Python with Pillow):

```
cd docs/screenshots
npm install pg --no-save
./setup-db.sh          # once; PGBIN, NR_PGHOST and NR_PGPORT change where Postgres lives
node seed.js           # whenever you want a fresh world
node capture.js
```

The covers are drawn here, not real: the book pictures need a network the sandbox doesn't have, and the generated ones keep the pictures the same from run to run. A new file in `supabase/` is picked up by `setup-db.sh` automatically, as long as it runs on a plain Postgres.

## The changelog pictures

`changelog.html` shows phone screens of new features, in `docs/changelog/*.webp`. They come from the same world, with a few extras on top (profile text and favourites, reactions, public clubs to find, a series book with a pitch, a page-count target, a meeting place and a calendar subscription). The author search answers from a made-up shelf, since Hardcover can't be reached from here:

```
node seed.js && node seed-changelog.js
node capture-changelog.js            # all of them, or name some: node capture-changelog.js reactions,meeting
```

The picture names are used by `changelog.html`, so keep them when a screen changes.

## The same world on the live site

`live/add-demo.sql` puts the same people, clubs and books in the live Supabase project, so the app looks alive. It was run once on 14 December 2026. Everything in it is tagged: usernames start with `demo.`, club slugs with `demo-`. It sets no cover pictures (the app draws a plain cover) and gives every demo account a random PIN that nobody knows; to sign in as one, use the Admin screen's temporary PIN.

`live/remove-demo.sql` takes all of it out again and nothing else: the foreign keys cascade, so the memberships, books, picks, ratings, meetings and To be read lists go with the accounts and clubs. Run it before a real person picks a `demo.` username or `demo-` club name, which can't happen through the app today but is worth a glance at the Admin screen first.
