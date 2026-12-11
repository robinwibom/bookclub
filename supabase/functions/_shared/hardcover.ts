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
