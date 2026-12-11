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
    const found = await hardcover(token,
      `query Find($q: String!) { search(query: $q, query_type: "Book", per_page: 5, page: 1) { results } }`,
      { q: [book.title, book.author].filter(Boolean).join(" ") });
    const hit = found?.search?.results?.hits?.[0]?.document;
    if (!hit?.id) return reply({ ok: false, error: "NOT_FOUND" });

    const detail = await hardcover(token,
      `query Book($id: Int!) { books(where: { id: { _eq: $id } }, limit: 1) { rating ratings_count slug } }`,
      { id: Number(hit.id) });
    const b = detail?.books?.[0] ?? hit;
    const rating = typeof b.rating === "number" ? Math.round(b.rating * 100) / 100 : null;
    const row = {
      hc_rating: rating,
      hc_ratings_count: Number.isInteger(b.ratings_count) ? b.ratings_count : null,
      hc_url: b.slug ? `https://hardcover.app/books/${b.slug}` : null,
    };
    const { error } = await db.from("books").update(row).eq("id", book.id);
    if (error) throw error;
    return reply({ ok: true, ...row, title: hit.title ?? null });
  } catch (e) {
    return reply({ ok: false, error: "HARDCOVER_FAILED", detail: String((e as Error).message ?? e) }, 502);
  }
});
