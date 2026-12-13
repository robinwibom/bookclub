// Picks the colour of a book's cover and stores it on the book (cover_color),
// so the Reading now card can take that colour. It runs here and not in the
// browser because Hardcover's images can't be read from a web page.
// The app calls it once for a book whose cover has no colour yet; changing
// the cover clears the colour again (trigger books_clear_cover_color).
import { createClient } from "jsr:@supabase/supabase-js@2";
import { decode } from "https://deno.land/x/imagescript@1.3.0/mod.ts";
import { preflight, reply } from "../_shared/hardcover.ts";
import { cardColour } from "./colour.ts";

const COVER = /^https:\/\/(covers\.openlibrary\.org|assets\.hardcover\.app)\//;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight();
  if (req.method !== "POST") return reply({ ok: false, error: "POST_ONLY" }, 405);

  let bookId: string | undefined;
  try { ({ book_id: bookId } = await req.json()); } catch { /* checked below */ }
  if (!bookId) return reply({ ok: false, error: "NO_BOOK" }, 400);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: book } = await db.from("books").select("id,cover_url,cover_color").eq("id", bookId).maybeSingle();
  if (!book) return reply({ ok: false, error: "NO_BOOK" }, 404);
  if (book.cover_color) return reply({ ok: true, cover_color: book.cover_color });
  if (!book.cover_url || !COVER.test(book.cover_url)) return reply({ ok: false, error: "NO_COVER" });

  try {
    const res = await fetch(book.cover_url);
    if (!res.ok) throw new Error(`Cover answered ${res.status}`);
    const img = await decode(new Uint8Array(await res.arrayBuffer()));
    img.resize(24, 36);
    // "none": the cover has no colour to give (all black, white or grey), so
    // the card keeps its plain colour and the app doesn't ask again.
    const colour = cardColour(img.bitmap) ?? "none";
    // Only if the cover is still the one we looked at.
    const { error } = await db.from("books").update({ cover_color: colour })
      .eq("id", book.id).eq("cover_url", book.cover_url).is("cover_color", null);
    if (error) throw error;
    return reply({ ok: true, cover_color: colour });
  } catch (e) {
    return reply({ ok: false, error: "COVER_FAILED", detail: String((e as Error).message ?? e) }, 502);
  }
});
