// Talking to Hardcover, shared by the hardcover-rating and book-from-link
// Edge Functions. Hardcover's rules: the token stays secret and is never used
// in browser code, which is why these lookups run here and not in app.js.
import { createClient } from "jsr:@supabase/supabase-js@2";

const HARDCOVER = "https://api.hardcover.app/v1/graphql";
// Hardcover's platform id for Goodreads, used by book_mappings.
const GOODREADS = 1;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
export const preflight = () => new Response("ok", { headers: cors });
export const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// A Supabase client that acts as whoever called the function.
export function callerClient(req: Request) {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
}

export async function hardcover(token: string, query: string, variables: Record<string, unknown>) {
  const res = await fetch(HARDCOVER, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      authorization: token.startsWith("Bearer ") ? token : `Bearer ${token}`,
      "user-agent": "next-read-book-club",
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`Hardcover answered ${res.status}`);
  const json = await res.json();
  if (json.errors?.length) throw new Error(json.errors[0].message);
  return json.data;
}

// One book, in the shape both functions use.
export type Found = {
  title: string;
  author: string | null;
  pages: number | null;
  slug: string | null;
  rating: number | null;
  ratings_count: number | null;
  cover: string | null;
  description: string | null;
};

// A page count worth showing: a whole number from 1 to 20,000 (the books.pages limit).
const pagesOf = (n: unknown) => (Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 20000 ? n as number : null);

// Hardcover's description as plain text: no markup, tidy blank lines, at most
// 5,000 characters (the books.description limit).
function plain(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const t = text.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")
    .replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!t) return null;
  return t.length <= 5000 ? t : t.slice(0, 4999).replace(/\s+\S*$/, "") + "…";
}

export const bookUrl = (slug: string | null) => (slug ? `https://hardcover.app/books/${slug}` : null);

// Only Hardcover's own image host, so the browser never loads a cover from anywhere else.
const coverOf = (url: unknown) =>
  typeof url === "string" && url.startsWith("https://assets.hardcover.app/") ? url : null;

const norm = (t: string) => t.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/* ---------- search by title and author ---------- */

type Hit = {
  id: string;
  title: string;
  author_names?: string[];
  pages?: number;
  rating?: number;
  ratings_count?: number;
  slug?: string;
  image?: { url?: string };
  description?: string;
};

async function search(token: string, q: string): Promise<Hit[]> {
  const data = await hardcover(token,
    `query Find($q: String!) { search(query: $q, query_type: "Book", per_page: 10, page: 1) { results } }`, { q });
  return (data?.search?.results?.hits ?? []).map((h: { document: Hit }) => h.document).filter((d: Hit) => d?.id);
}

const fromHit = (h: Hit): Found => ({
  title: h.title,
  author: h.author_names?.[0] ?? null,
  pages: pagesOf(h.pages),
  slug: h.slug ?? null,
  rating: typeof h.rating === "number" ? h.rating : null,
  ratings_count: Number.isInteger(h.ratings_count) ? h.ratings_count! : null,
  cover: coverOf(h.image?.url),
  description: plain(h.description),
});

// Searching "title author" ranks study guides named "Title by Author" first,
// so search by title and pick the hit whose author matches, preferring an
// exact title, then the edition with the most ratings. Search results already
// carry the rating, count and slug.
export async function bestMatch(token: string, title: string, author: string | null): Promise<Found | null> {
  const wantTitle = norm(title);
  const surname = author ? norm(author).split(" ").pop() ?? "" : "";
  // With an author, the author must match. Without one, only an exact title will do.
  const byAuthor = (h: Hit) => surname
    ? (h.author_names ?? []).some((a) => norm(a).split(" ").includes(surname))
    : norm(h.title) === wantTitle;
  const rank = (hits: Hit[]) => hits
    .filter(byAuthor)
    .sort((a, b) =>
      Number(norm(b.title) === wantTitle) - Number(norm(a.title) === wantTitle) ||
      (b.ratings_count ?? 0) - (a.ratings_count ?? 0))[0] ?? null;
  const hit = rank(await search(token, title)) ?? (author ? rank(await search(token, `${title} ${author}`)) : null);
  return hit ? fromHit(hit) : null;
}

/* ---------- a title still being typed ---------- */

// Letters apart, for forgiving a typo or two; two swapped letters count as one.
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const LEADING = /^(the|a|an) /;

// Enough typed to say which book is meant: one real word of 4+ letters
// beyond "The", "A" or "An".
export const enoughTyped = (typed: string) => norm(typed).replace(LEADING, "").replace(/ /g, "").length >= 4;

// The typed text is the start of the title (or the whole of it), allowing one
// slip in six letters, two at most.
function startsLike(title: string, typed: string): boolean {
  // "Dispossessed" finds "The Dispossessed", and the other way round.
  const t = norm(title).replace(LEADING, ""), q = norm(typed).replace(LEADING, "");
  if (!q) return false;
  if (t.startsWith(q)) return true;
  const allowed = Math.min(2, Math.floor(q.length / 6));
  if (!allowed) return false;
  // Compare with the title's start at a few lengths, as a slip can add or drop a letter.
  for (let n = q.length - allowed; n <= q.length + allowed; n++) {
    if (n > 0 && distance(q, t.slice(0, n)) <= allowed) return true;
  }
  return false;
}

// For "Suggest a book" while the title is typed. Hardcover's search already
// matches word starts and forgives typos; this keeps only a hit whose title
// begins like what was typed (and whose author matches, when one is typed),
// then takes the one most people have rated.
export async function typedMatch(token: string, typed: string, author: string | null): Promise<Found | null> {
  if (!enoughTyped(typed)) return null;
  const surname = author ? norm(author).split(" ").pop() ?? "" : "";
  const fits = (h: Hit) => startsLike(h.title, typed) &&
    (!surname || (h.author_names ?? []).some((a) => norm(a).split(" ").includes(surname)));
  const hit = (await search(token, author ? `${typed} ${author}` : typed))
    .filter(fits)
    .sort((a, b) => (b.ratings_count ?? 0) - (a.ratings_count ?? 0))[0];
  return hit ? fromHit(hit) : null;
}

/* ---------- exact lookups ---------- */

const BOOK = `title slug pages description rating ratings_count image { url } contributions(limit: 5) { contribution author { name } }`;

type Book = {
  title: string;
  slug: string | null;
  pages: number | null;
  rating: number | null;
  ratings_count: number | null;
  description: string | null;
  image: { url: string | null } | null;
  contributions: { contribution: string | null; author: { name: string } | null }[];
};

// The linked edition's own cover and page count, when the link names one.
type Edition = { image?: { url?: string | null } | null; pages?: number | null } | null | undefined;

function fromBook(b: Book, edition?: Edition): Found {
  // Plain authors have no contribution role; translators and illustrators do.
  const people = b.contributions ?? [];
  const writer = people.find((c) => !c.contribution || c.contribution === "Author") ?? people[0];
  return {
    title: b.title,
    author: writer?.author?.name ?? null,
    pages: pagesOf(edition?.pages) ?? pagesOf(b.pages),
    slug: b.slug,
    rating: typeof b.rating === "number" ? b.rating : null,
    ratings_count: Number.isInteger(b.ratings_count) ? b.ratings_count : null,
    cover: coverOf(edition?.image?.url) ?? coverOf(b.image?.url),
    description: plain(b.description),
  };
}

export async function bySlug(token: string, slug: string): Promise<Found | null> {
  const data = await hardcover(token,
    `query BySlug($slug: String!) { books(where: { slug: { _eq: $slug } }, limit: 1) { ${BOOK} } }`, { slug });
  const book = data?.books?.[0];
  return book ? fromBook(book) : null;
}

async function byEdition(token: string, id: number): Promise<Found | null> {
  const data = await hardcover(token,
    `query ByEdition($id: Int!) { editions(where: { id: { _eq: $id } }, limit: 1) { image { url } pages book { ${BOOK} } } }`, { id });
  const ed = data?.editions?.[0];
  return ed?.book ? fromBook(ed.book, ed) : null;
}

async function byGoodreadsId(token: string, id: string): Promise<Found | null> {
  const data = await hardcover(token,
    `query ByGoodreads($id: String!) {
      book_mappings(where: { platform_id: { _eq: ${GOODREADS} }, external_id: { _eq: $id } }, limit: 1) {
        edition { image { url } pages } book { ${BOOK} }
      }
    }`, { id });
  const m = data?.book_mappings?.[0];
  return m?.book ? fromBook(m.book, m.edition) : null;
}

/* ---------- links ---------- */

export type Link =
  | { kind: "hardcover"; slug: string; edition: number | null }
  | { kind: "goodreads"; id: string; title: string | null };

// hardcover.app/books/<slug>[/editions/<id>] and
// goodreads.com/[xx/]book/show/<id>[.Title_Words or -title-words].
export function parseLink(raw: string): Link | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  const host = u.hostname.replace(/^www\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  if (host === "hardcover.app" && parts[0] === "books" && parts[1]) {
    const edition = parts[2] === "editions" && /^\d+$/.test(parts[3] ?? "") ? Number(parts[3]) : null;
    return { kind: "hardcover", slug: decodeURIComponent(parts[1]), edition };
  }
  if (host.endsWith("goodreads.com")) {
    const i = parts.indexOf("show");
    const m = parts[i - 1] === "book" ? /^(\d+)(?:[.-](.+))?$/.exec(parts[i + 1] ?? "") : null;
    if (m) {
      const title = m[2] ? decodeURIComponent(m[2]).replace(/[_-]+/g, " ").trim() : null;
      return { kind: "goodreads", id: m[1], title: title || null };
    }
  }
  return null;
}

export async function lookUpLink(token: string, link: Link): Promise<Found | null> {
  // An edition or Goodreads id that can't be resolved falls back to the next way.
  if (link.kind === "hardcover") {
    const edition = link.edition ? await byEdition(token, link.edition).catch(() => null) : null;
    return edition ?? await bySlug(token, link.slug);
  }
  // Hardcover knows most Goodreads ids. If not this one, try the title in the URL.
  const mapped = await byGoodreadsId(token, link.id).catch((e) => (link.title ? null : Promise.reject(e)));
  return mapped ?? (link.title ? await bestMatch(token, link.title, null) : null);
}

// The slug in a stored hc_url, if it is a Hardcover book link.
export function slugOf(hcUrl: string | null): string | null {
  const link = hcUrl ? parseLink(hcUrl) : null;
  return link?.kind === "hardcover" ? link.slug : null;
}

/* ---------- series, genres and covers ---------- */

// Each of these runs as its own small query, so a field Hardcover renames only
// takes that one fact away (the book still shows without it) instead of the whole lookup.

export type Series = { name: string; position: number | null; books: number | null };

const asCount = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 1 && n <= 999 ? Math.round(n) : null);

type SeriesRow = { position?: number | null; series?: { name?: string | null; books_count?: number | null; primary_books_count?: number | null } | null };

// The series a book belongs to, and how many books it has. Hardcover's "primary" count leaves out
// novellas and box sets, so it is the one to show; a "series" of one book is not a series.
function seriesFrom(rows: SeriesRow[]): Series | null {
  const found = rows
    .map((r) => {
      const name = typeof r.series?.name === "string" ? r.series.name.trim().slice(0, 200) : "";
      const books = asCount(r.series?.primary_books_count) ?? asCount(r.series?.books_count);
      const pos = typeof r.position === "number" && r.position > 0 && r.position < 10000 ? Math.round(r.position * 100) / 100 : null;
      return { name, books, position: pos };
    })
    .filter((s) => s.name && (s.books ?? 2) >= 2);
  // The biggest series is the one people mean ("Discworld", not a publisher's imprint list).
  found.sort((a, b) => (b.books ?? 0) - (a.books ?? 0));
  return found[0] ?? null;
}

// Hardcover marks one series as the book's featured one ("The Stormlight Archive", not the
// "Cosmere" universe it also sits in). Without that, the biggest series is the best guess.
async function seriesOf(token: string, slug: string): Promise<Series | null> {
  const SERIES = "position series { name books_count primary_books_count }";
  const featured = await hardcover(token,
    `query Featured($slug: String!) { books(where: { slug: { _eq: $slug } }, limit: 1) { featured_book_series { ${SERIES} } } }`, { slug })
    .then((d) => { const f = d?.books?.[0]?.featured_book_series; return (Array.isArray(f) ? f[0] : f) as SeriesRow | null; })
    .catch(() => null);
  const one = featured ? seriesFrom([featured]) : null;
  if (one) return one;
  const data = await hardcover(token,
    `query Series($slug: String!) { books(where: { slug: { _eq: $slug } }, limit: 1) { book_series(limit: 5) { ${SERIES} } } }`, { slug });
  return seriesFrom(data?.books?.[0]?.book_series ?? []);
}

type Tag = { tag?: unknown; count?: unknown };

// The two genres most people have tagged the book with. cached_tags is
// { "Genre": [{ tag, count, … }], "Mood": [...], … }, listed most-tagged first; counts decide when
// they are there. "Fiction" says little next to a real genre, so it only stays when it is
// one of just two.
export function topGenres(cached: unknown, limit = 2): string[] {
  const list = (cached as { Genre?: Tag[] } | null)?.Genre;
  if (!Array.isArray(list)) return [];
  const named = list
    .map((t, i) => ({ name: typeof t?.tag === "string" ? t.tag.trim() : "", count: typeof t?.count === "number" ? t.count : 0, i }))
    .filter((t) => t.name && t.name.length <= 40);
  named.sort((a, b) => b.count - a.count || a.i - b.i);
  const seen = new Set<string>();
  const names = named.map((t) => t.name).filter((n) => (seen.has(n.toLowerCase()) ? false : (seen.add(n.toLowerCase()), true)));
  const rest = names.filter((n) => n.toLowerCase() !== "fiction");
  return (rest.length >= 2 ? rest : names).slice(0, limit);
}

async function genresOf(token: string, slug: string): Promise<string[]> {
  const data = await hardcover(token,
    `query Tags($slug: String!) { books(where: { slug: { _eq: $slug } }, limit: 1) { cached_tags } }`, { slug });
  return topGenres(data?.books?.[0]?.cached_tags);
}

// The covers of a book's editions, the ones more readers have first, without repeats.
export async function coversOf(token: string, slug: string, limit = 12): Promise<string[]> {
  const run = (order: string) => hardcover(token,
    `query Covers($slug: String!) { books(where: { slug: { _eq: $slug } }, limit: 1) {
      image { url }
      editions(where: { image_id: { _is_null: false } }${order}, limit: 60) { image { url } }
    } }`, { slug });
  // Ordering by readers is a nicety: if Hardcover has no such field, take them as they come.
  const data = await run(", order_by: { users_count: desc_nulls_last }").catch(() => run(""));
  const book = data?.books?.[0];
  const urls = [book?.image?.url, ...(book?.editions ?? []).map((e: { image?: { url?: string } }) => e?.image?.url)];
  return [...new Set(urls.map(coverOf).filter((u): u is string => !!u))].slice(0, limit);
}

export type Extras = { series: Series | null; genres: string[]; covers: string[] };

// What a lookup adds to a book. A part that fails comes back empty and is named in `missed`,
// so the caller can tell "no series" from "couldn't ask".
export async function extrasOf(token: string, slug: string, { covers = true } = {}): Promise<Extras & { missed: string[] }> {
  const missed: string[] = [];
  const settle = async <T>(name: string, run: () => Promise<T>, empty: T): Promise<T> => {
    try { return await run(); } catch { missed.push(name); return empty; }
  };
  const [series, genres, covs] = await Promise.all([
    settle("series", () => seriesOf(token, slug), null as Series | null),
    settle("genres", () => genresOf(token, slug), [] as string[]),
    covers ? settle("covers", () => coversOf(token, slug), [] as string[]) : Promise.resolve([] as string[]),
  ]);
  return { series, genres, covers: covs, missed };
}

/* ---------- the To be read search: authors, and an author's books ---------- */

// A book as the To be read search and the author page show it. Everything here is for looking at:
// what gets saved when it is added is only title, author, pages, description, cover and link.
export type Listed = {
  title: string;
  author: string | null;
  pages: number | null;
  rating: number | null;
  genre: string | null;
  cover_url: string | null;
  description: string | null;
  hc_url: string | null;
};

const oneDecimal = (n: unknown) => (typeof n === "number" && n > 0 && n <= 5 ? Math.round(n * 100) / 100 : null);

// The search index lists genres as plain names, most-tagged first. "Fiction" alone says little.
function firstGenre(genres: unknown): string | null {
  if (!Array.isArray(genres)) return null;
  const names = genres.filter((g): g is string => typeof g === "string" && !!g.trim() && g.length <= 40);
  return (names.find((g) => g.toLowerCase() !== "fiction") ?? names[0] ?? null);
}

type BookHit = Hit & { genres?: string[] };

// Books for the words typed, the ones most people have shelved first (Hardcover's own order).
export async function searchBooks(token: string, q: string, limit = 8): Promise<Listed[]> {
  const data = await hardcover(token,
    `query Find($q: String!) { search(query: $q, query_type: "Book", per_page: 15, page: 1) { results } }`, { q });
  const hits: BookHit[] = (data?.search?.results?.hits ?? []).map((h: { document: BookHit }) => h.document).filter((d: BookHit) => d?.id && d.title);
  const seen = new Set<string>();
  const out: Listed[] = [];
  for (const h of hits) {
    const key = `${norm(h.title)}|${norm(h.author_names?.[0] ?? "")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title: h.title,
      author: h.author_names?.[0] ?? null,
      pages: pagesOf(h.pages),
      rating: oneDecimal(h.rating),
      genre: firstGenre(h.genres),
      cover_url: coverOf(h.image?.url),
      description: plain(h.description),
      hc_url: bookUrl(h.slug ?? null),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export type AuthorCard = {
  name: string;
  slug: string;
  image: string | null;
  books_count: number | null;
  top_books: string[];
};

type AuthorHit = {
  name?: string; slug?: string; books_count?: number; books?: string[];
  alternate_names?: string[]; image?: { url?: string };
};

// Authors whose name holds every word typed ("ishiguro", "kazuo ishig"). Hardcover also matches an
// author by their book titles, which would put an author card under a title search, so those are dropped.
export async function searchAuthors(token: string, q: string, limit = 2): Promise<AuthorCard[]> {
  const words = norm(q).split(" ").filter(Boolean);
  if (!words.length) return [];
  const data = await hardcover(token,
    `query Authors($q: String!) { search(query: $q, query_type: "Author", per_page: 6, page: 1) { results } }`, { q });
  const hits: AuthorHit[] = (data?.search?.results?.hits ?? []).map((h: { document: AuthorHit }) => h.document);
  const named = (a: AuthorHit) => {
    const names = [a.name, ...(a.alternate_names ?? [])].filter((n): n is string => typeof n === "string").map(norm);
    // Each typed word starts a word of the name, so "ishig" finds "Kazuo Ishiguro".
    return names.some((n) => { const parts = n.split(" "); return words.every((w) => parts.some((p) => p.startsWith(w))); });
  };
  return hits
    .filter((a) => typeof a?.name === "string" && typeof a.slug === "string" && /^[\w-]+$/.test(a.slug) && named(a))
    .sort((a, b) => (b.books_count ?? 0) - (a.books_count ?? 0))
    .slice(0, limit)
    .map((a) => ({
      name: a.name!.slice(0, 200),
      slug: a.slug!,
      image: coverOf(a.image?.url),
      books_count: asCount(a.books_count),
      top_books: (a.books ?? []).filter((t) => typeof t === "string").slice(0, 3).map((t) => t.slice(0, 200)),
    }));
}

export type AuthorBook = Listed & { position: number | null };
export type AuthorSeries = { name: string; books: AuthorBook[] };
export type AuthorPage = {
  name: string;
  slug: string;
  image: string | null;
  books_count: number | null;
  hc_url: string;
  series: AuthorSeries[];
  standalone: AuthorBook[];
};

type Work = {
  title?: string; slug?: string; pages?: number; rating?: number; ratings_count?: number; description?: string;
  image?: { url?: string } | null; cached_tags?: unknown;
  featured_book_series?: SeriesRow | SeriesRow[] | null;
};

const WORK = (series: boolean) =>
  `title slug pages rating ratings_count description image { url } cached_tags${series
    ? " featured_book_series { position series { name books_count primary_books_count } }" : ""}`;

async function works(token: string, slug: string): Promise<Work[]> {
  const run = (order: string, series: boolean) => hardcover(token,
    `query Works($slug: String!) { contributions(where: { author: { slug: { _eq: $slug } } }${order}, limit: 150) {
      contribution book { ${WORK(series)} }
    } }`, { slug });
  // Each step asks for less, so a field Hardcover doesn't have takes away only its own part.
  const attempts = [
    () => run(", order_by: { book: { users_count: desc_nulls_last } }", true),
    () => run("", true),
    () => run(", order_by: { book: { users_count: desc_nulls_last } }", false),
    () => run("", false),
  ];
  let last: unknown;
  for (const attempt of attempts) {
    try {
      const rows = (await attempt())?.contributions ?? [];
      // Writers only: translators, illustrators and editors have a role.
      return rows.filter((r: { contribution?: string | null; book?: Work }) => r.book && (!r.contribution || r.contribution === "Author"))
        .map((r: { book: Work }) => r.book);
    } catch (e) { last = e; }
  }
  throw last;
}

// One author: who they are, their series (books in reading order) and the books outside any series,
// the most read first.
export async function authorPage(token: string, slug: string): Promise<AuthorPage | null> {
  const who = await hardcover(token,
    `query Who($slug: String!) { authors(where: { slug: { _eq: $slug } }, limit: 1) { name slug books_count image { url } } }`, { slug });
  const a = who?.authors?.[0];
  if (!a?.name) return null;
  const author = String(a.name).slice(0, 200);
  const list = await works(token, slug);

  const seen = new Set<string>();
  const groups = new Map<string, AuthorBook[]>();
  const standalone: AuthorBook[] = [];
  for (const w of list) {
    if (typeof w.title !== "string" || !w.title) continue;
    const key = norm(w.title);
    if (seen.has(key)) continue;
    // Box sets and stray entries with nothing to show for them are noise.
    const cover = coverOf(w.image?.url);
    if (!cover && !pagesOf(w.pages) && !(w.rating && w.rating > 0)) continue;
    seen.add(key);
    const row = Array.isArray(w.featured_book_series) ? w.featured_book_series[0] : w.featured_book_series;
    const s = row ? seriesFrom([row]) : null;
    const book: AuthorBook = {
      title: w.title.slice(0, 200),
      author,
      pages: pagesOf(w.pages),
      rating: oneDecimal(w.rating),
      genre: topGenres(w.cached_tags, 1)[0] ?? null,
      cover_url: cover,
      description: plain(w.description),
      hc_url: bookUrl(w.slug ?? null),
      position: s?.position ?? null,
    };
    if (s) groups.set(s.name, [...(groups.get(s.name) ?? []), book]);
    else standalone.push(book);
  }
  // A "series" with one of this author's books in it is just a book.
  const series: AuthorSeries[] = [];
  for (const [name, books] of groups) {
    if (books.length < 2) { standalone.push(...books); continue; }
    books.sort((x, y) => (x.position ?? 9999) - (y.position ?? 9999));
    series.push({ name, books: books.slice(0, 15) });
  }
  return {
    name: author,
    slug,
    image: coverOf(a.image?.url),
    books_count: asCount(a.books_count),
    hc_url: `https://hardcover.app/authors/${slug}`,
    series: series.slice(0, 12),
    standalone: standalone.slice(0, 30),
  };
}
