# Third-party material

## supabase-js

`vendor/supabase.js` is [supabase-js](https://github.com/supabase/supabase-js) 2.120.0 and the
packages it is built from (auth, postgrest, realtime, storage, functions: MIT; tslib: 0BSD;
iceberg-js: MIT), bundled into one file. It lives in the repo so the page doesn't wait on a
third-party CDN, and so the module is fetched in parallel with `app.js`.

To update it, in an empty folder outside the repo:

```
npm i @supabase/supabase-js@latest esbuild
echo 'export { createClient } from "@supabase/supabase-js";' > entry.js
npx esbuild entry.js --bundle --format=esm --minify --target=es2020 --legal-comments=none \
  --banner:js='/* @supabase/supabase-js X.Y.Z and its dependencies (MIT; tslib 0BSD), bundled for the browser. See docs/third-party.md. */' \
  --outfile=vendor/supabase.js
```

Then change the version in `?v=` where `app.js` imports it and in the `modulepreload` link in
`index.html`, so browsers fetch the new file.

## posthog-js

`vendor/posthog.js` is [posthog-js](https://github.com/PostHog/posthog-js) 1.464.1 (Apache-2.0 and MIT), bundled into one
file the same way as supabase-js. `analytics.js` loads it lazily once the page has settled, and only when a
project key is set in `config.js`. See `docs/analytics.md`.

To update it, in an empty folder outside the repo:

```
npm i posthog-js@latest esbuild
echo 'import posthog from "posthog-js"; export default posthog;' > entry.js
npx esbuild entry.js --bundle --format=esm --minify --target=es2020 --legal-comments=none \
  --banner:js='/* posthog-js X.Y.Z (Apache-2.0 / MIT), bundled for the browser. See docs/third-party.md. */' \
  --outfile=vendor/posthog.js
```

Then change the version in `?v=` where `analytics.js` imports it.

## Hardcover

The outside rating on a Read book comes from [Hardcover](https://hardcover.app) through the
`hardcover-rating` Edge Function. The app shows only the aggregate (the average and how many
rated it), labelled **Hardcover** and linked to the book's Hardcover page; nothing else of theirs
is stored apart from the page link, the description and the cover URL of books found through
them. The API token stays a secret in the function; the browser never sees it.

Every book also carries a plain link to Hardcover (**View on Hardcover**) on the suggestion sheet,
the book screen and the read sheet. A book with a saved page link opens that exact page; any other
opens Hardcover's search for its title and author (**Find on Hardcover**). No token or request is
involved: it is only a link the person taps.

Hardcover's terms, as noted in the plan (issue #49), allow aggregate data when it is labelled as
theirs. That is from the plan, not something re-checked in the terms for this change: before
the app is opened to more clubs, ask Hardcover for permission and for higher rate limits, and keep
their answer here.

## Open Library

When Hardcover can't answer a title search (its token was reset, it is down, it has no such book, or
it has the book without a cover), the Suggest form asks [Open Library](https://openlibrary.org) from the browser
for the exact title's cover, author and page count. Open Library asks for no key. Covers load from
`covers.openlibrary.org`. Pasting a Goodreads or Hardcover link needs Hardcover's token; without it the form
says so and the title can still be typed.

## Lucide icons

The club badge symbols are [Lucide](https://lucide.dev) icons, copied into
`SYMBOLS` in `app.js` as path data. The stored key and the Lucide icon it comes from:
book (`book-open`), moon, cup (`coffee`), leaf, star, bookmarked (`book-marked`), bookmark, glasses, feather, sparkles,
wand (`wand-sparkles`), rocket, telescope, swords, crown, ghost, heart, puzzle.

ISC License. Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022
as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide
Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
