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
