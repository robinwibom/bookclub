// Looks a read book up on Hardcover and stores its average rating, number of
// ratings and page link on the book, and its page count if it has none yet. Only a moderator or organiser of the book's club can call it.
// Needs the secret HARDCOVER_TOKEN (from hardcover.app, Settings, API).
import { createClient } from "jsr:@supabase/supabase-js@2";
import { bestMatch, bookUrl, bySlug, callerClient, preflight, reply, slugOf } from "../_shared/hardcover.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight();
  if (req.method !== "POST") return reply({ ok: false, error: "POST_ONLY" }, 405);

  const token = Deno.env.get("HARDCOVER_TOKEN");
  if (!token) return reply({ ok: false, error: "NO_TOKEN" });

  let bookId: string | undefined;
  try { ({ book_id: bookId } = await req.json()); } catch { /* checked below */ }
  if (!bookId) return reply({ ok: false, error: "NO_BOOK" }, 400);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: book } = await db.from("books").select("id,club_id,title,author,pages,hc_url").eq("id", bookId).maybeSingle();
  if (!book) return reply({ ok: false, error: "NO_BOOK" }, 404);

  // The same people who may move a book to Read: moderators and organisers of its club.
  const { data: allowed } = await callerClient(req).rpc("is_moderator", { p_club: book.club_id });
  if (allowed !== true) return reply({ ok: false, error: "NOT_ALLOWED" }, 403);

  try {
    // A book suggested from a link already names its Hardcover page: use that
    // exact book, and search by title and author when there is none (or it fails).
    const slug = slugOf(book.hc_url);
    const exact = slug ? await bySlug(token, slug).catch(() => null) : null;
    const hit = exact ?? await bestMatch(token, book.title, book.author);
    if (!hit) return reply({ ok: false, error: "NOT_FOUND" });
    const row: Record<string, unknown> = {
      hc_rating: hit.rating != null && (hit.ratings_count ?? 0) > 0 ? Math.round(hit.rating * 100) / 100 : null,
      hc_ratings_count: hit.ratings_count,
      hc_url: bookUrl(hit.slug),
    };
    // A page count typed by hand, or found from a pasted link, is kept.
    if (book.pages == null && hit.pages != null) row.pages = hit.pages;
    const { error } = await db.from("books").update(row).eq("id", book.id);
    if (error) throw error;
    return reply({ ok: true, ...row, title: hit.title ?? null });
  } catch (e) {
    return reply({ ok: false, error: "HARDCOVER_FAILED", detail: String((e as Error).message ?? e) }, 502);
  }
});
