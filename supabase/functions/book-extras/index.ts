// The series, the two top genres and the other covers of a book on Hardcover. Anyone signed in can call it.
// Needs the secret HARDCOVER_TOKEN, shared with the other Hardcover functions.
//
// Two ways to ask:
//   { hc_url, title, author }  For the Suggest and Edit form. Reads only and saves nothing. The Hardcover page
//                              names the book; with none, title and author are searched for.
//   { book_id }                For a book already in a club the caller is in: looks it up once (facts_at) and
//                              saves the series and genres on the book, which is how books suggested before
//                              this existed get theirs. Never overwrites what a person typed: a book whose
//                              series or genres are already filled in keeps them. A book with no Hardcover
//                              page yet also gets its page link, and its description and page count if it
//                              has none, so it opens like a book that was suggested from a link.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { bestMatch, bookUrl, callerClient, extrasOf, preflight, reply, slugOf } from "../_shared/hardcover.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight();
  if (req.method !== "POST") return reply({ ok: false, error: "POST_ONLY" }, 405);

  const caller = callerClient(req);
  const { data: { user } } = await caller.auth.getUser();
  if (!user) return reply({ ok: false, error: "NOT_SIGNED_IN" }, 401);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* checked below */ }
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);

  const token = Deno.env.get("HARDCOVER_TOKEN");
  if (!token) return reply({ ok: false, error: "NO_TOKEN" });

  const db = typeof body.book_id === "string"
    ? createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!)
    : null;
  let book: { id: string; club_id: string; title: string; author: string | null; hc_url: string | null;
    series_name: string | null; genres: string[] | null; facts_at: string | null;
    description: string | null; pages: number | null } | null = null;
  if (db) {
    const { data } = await db.from("books")
      .select("id,club_id,title,author,hc_url,series_name,genres,facts_at,description,pages").eq("id", body.book_id as string).maybeSingle();
    if (!data) return reply({ ok: false, error: "NO_BOOK" }, 404);
    const { data: member } = await caller.rpc("is_club_member", { p_club: data.club_id });
    if (member !== true) return reply({ ok: false, error: "NOT_ALLOWED" }, 403);
    // Asked before and it has its page: nothing new to find.
    if (data.facts_at && data.hc_url) return reply({ ok: true, done: true });
    book = data;
  }

  const hcUrl = book ? book.hc_url : text(body.hc_url, 500);
  const title = book ? book.title : text(body.title, 200);
  const author = book ? book.author : text(body.author, 200);

  try {
    let slug = slugOf(hcUrl);
    const match = !slug && title ? await bestMatch(token, title, author) : null;
    if (match) slug = match.slug;
    if (!slug) {
      // Nothing to look up on Hardcover: remember that, so the book isn't asked about again.
      if (db && book) await db.from("books").update({ facts_at: new Date().toISOString() }).eq("id", book.id);
      return reply({ ok: false, error: "NOT_FOUND" });
    }
    const found = await extrasOf(token, slug, { covers: !book });

    if (db && book) {
      // Only when every part could be asked: a part that failed would be remembered as empty.
      if (found.missed.length) return reply({ ok: false, error: "HARDCOVER_FAILED", detail: `missed ${found.missed.join(", ")}` }, 502);
      const row: Record<string, unknown> = { facts_at: new Date().toISOString() };
      if (!book.hc_url && match?.slug) {
        row.hc_url = bookUrl(match.slug);
        if (!book.description && match.description) row.description = match.description;
        if (book.pages == null && match.pages != null) row.pages = match.pages;
      }
      if (!book.series_name && found.series) {
        row.series_name = found.series.name;
        row.series_position = found.series.position;
        row.series_books = found.series.books;
      }
      if (!(book.genres?.length) && found.genres.length) row.genres = found.genres;
      const { error } = await db.from("books").update(row).eq("id", book.id);
      if (error) throw error;
      return reply({ ok: true, hc_url: row.hc_url ?? null, description: row.description ?? null, pages: row.pages ?? null, series: found.series, genres: found.genres });
    }

    return reply({ ok: true, hc_url: bookUrl(slug), series: found.series, genres: found.genres, covers: found.covers, missed: found.missed });
  } catch (e) {
    return reply({ ok: false, error: "HARDCOVER_FAILED", detail: String((e as Error).message ?? e) }, 502);
  }
});
