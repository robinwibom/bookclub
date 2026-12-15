// The To be read search, from Hardcover: authors and books for the words typed, and one author's page
// (their series and other books). Anyone signed in can call it. It only reads from Hardcover and saves nothing.
// Needs the secret HARDCOVER_TOKEN, shared with the other Hardcover functions.
//
//   { q }       Authors whose name matches, and books (with rating, page count and one genre).
//   { author }  An author's slug (from the answer above): their series, in reading order, and their other books.
//
// If this fails, the app falls back to Open Library for the books and shows no author card.
import { authorPage, callerClient, preflight, reply, searchAuthors, searchBooks } from "../_shared/hardcover.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight();
  if (req.method !== "POST") return reply({ ok: false, error: "POST_ONLY" }, 405);

  const { data: { user } } = await callerClient(req).auth.getUser();
  if (!user) return reply({ ok: false, error: "NOT_SIGNED_IN" }, 401);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* checked below */ }

  const token = Deno.env.get("HARDCOVER_TOKEN");
  if (!token) return reply({ ok: false, error: "NO_TOKEN" });

  try {
    if (typeof body.author === "string") {
      if (!/^[\w-]{1,120}$/.test(body.author)) return reply({ ok: false, error: "NO_AUTHOR" }, 400);
      const page = await authorPage(token, body.author);
      return page ? reply({ ok: true, ...page }) : reply({ ok: false, error: "NOT_FOUND" });
    }
    const q = typeof body.q === "string" ? body.q.trim() : "";
    if (q.length < 2 || q.length > 200) return reply({ ok: false, error: "NO_QUERY" }, 400);
    // The authors are a bonus: if only that half fails, the books still come back.
    const [books, authors] = await Promise.all([searchBooks(token, q), searchAuthors(token, q).catch(() => [])]);
    return reply({ ok: true, authors, books });
  } catch (e) {
    return reply({ ok: false, error: "HARDCOVER_FAILED", detail: String((e as Error).message ?? e) }, 502);
  }
});
