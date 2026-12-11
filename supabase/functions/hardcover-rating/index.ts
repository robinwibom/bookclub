// Looks a read book up on Hardcover and stores its average rating, number of
// ratings and page link on the book. Only the club admin can call it.
// Needs the secret HARDCOVER_TOKEN (from hardcover.app, Settings, API).
// Hardcover's rules: the token stays secret and is never used in browser code,
// which is why this runs here and not in app.js.
import { createClient } from "jsr:@supabase/supabase-js@2";

const HARDCOVER = "https://api.hardcover.app/v1/graphql";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function hardcover(token: string, query: string, variables: Record<string, unknown>) {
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

type Hit = { id: string; title: string; author_names?: string[]; rating?: number; ratings_count?: number; slug?: string };

const norm = (t: string) => t.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

async function search(token: string, q: string): Promise<Hit[]> {
  const data = await hardcover(token,
    `query Find($q: String!) { search(query: $q, query_type: "Book", per_page: 10, page: 1) { results } }`, { q });
  return (data?.search?.results?.hits ?? []).map((h: { document: Hit }) => h.document).filter((d: Hit) => d?.id);
}

// Searching "title author" ranks study guides named "Title by Author" first,
// so search by title and pick the hit whose author matches, preferring an
// exact title, then the edition with the most ratings. Search results already
// carry the rating, count and slug.
async function bestMatch(token: string, title: string, author: string | null): Promise<Hit | null> {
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
  return rank(await search(token, title)) ?? (author ? rank(await search(token, `${title} ${author}`)) : null);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ ok: false, error: "POST_ONLY" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const asUser = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: isAdmin } = await asUser.rpc("is_admin");
  if (isAdmin !== true) return reply({ ok: false, error: "NOT_ADMIN" }, 403);

  const token = Deno.env.get("HARDCOVER_TOKEN");
  if (!token) return reply({ ok: false, error: "NO_TOKEN" });

  let bookId: string | undefined;
  try { ({ book_id: bookId } = await req.json()); } catch { /* checked below */ }
  if (!bookId) return reply({ ok: false, error: "NO_BOOK" }, 400);

  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: book } = await db.from("books").select("id,title,author").eq("id", bookId).maybeSingle();
  if (!book) return reply({ ok: false, error: "NO_BOOK" }, 404);

  try {
    const hit = await bestMatch(token, book.title, book.author);
    if (!hit) return reply({ ok: false, error: "NOT_FOUND" });
    const row = {
      hc_rating: typeof hit.rating === "number" && (hit.ratings_count ?? 0) > 0 ? Math.round(hit.rating * 100) / 100 : null,
      hc_ratings_count: Number.isInteger(hit.ratings_count) ? hit.ratings_count : null,
      hc_url: hit.slug ? `https://hardcover.app/books/${hit.slug}` : null,
    };
    const { error } = await db.from("books").update(row).eq("id", book.id);
    if (error) throw error;
    return reply({ ok: true, ...row, title: hit.title ?? null });
  } catch (e) {
    return reply({ ok: false, error: "HARDCOVER_FAILED", detail: String((e as Error).message ?? e) }, 502);
  }
});
