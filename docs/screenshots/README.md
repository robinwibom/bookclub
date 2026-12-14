# README screenshots

The pictures in the main README come from a made-up world: 16 people, 3 clubs, 5 meetings' worth of reading, ratings and a To be read list. It is built in a throwaway local Postgres, **never in the live Supabase project**, so no real account or club is touched.

- `setup-db.sh` makes the local database from `supabase/2026-12-13-baseline.sql` and the later files, with small stand-ins (`prelude.sql`) for what Supabase provides: roles, `auth`, Vault, cron and storage.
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
