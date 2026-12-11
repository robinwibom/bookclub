// Turns a pasted Goodreads or Hardcover link into a title, author, page count, cover,
// description and Hardcover page, for the "Suggest a book" form. Anyone signed in can call it,
// as anyone can suggest a book. It only reads from Hardcover and saves nothing.
// Needs the secret HARDCOVER_TOKEN, shared with hardcover-rating.
import { bookUrl, callerClient, lookUpLink, parseLink, preflight, reply } from "../_shared/hardcover.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight();
  if (req.method !== "POST") return reply({ ok: false, error: "POST_ONLY" }, 405);

  const { data: { user } } = await callerClient(req).auth.getUser();
  if (!user) return reply({ ok: false, error: "NOT_SIGNED_IN" }, 401);

  let url: unknown;
  try { ({ url } = await req.json()); } catch { /* checked below */ }
  const link = typeof url === "string" && url.length <= 500 ? parseLink(url) : null;
  if (!link) return reply({ ok: false, error: "NOT_A_BOOK_LINK" }, 400);

  const token = Deno.env.get("HARDCOVER_TOKEN");
  if (!token) return reply({ ok: false, error: "NO_TOKEN" });

  try {
    const found = await lookUpLink(token, link);
    if (!found) return reply({ ok: false, error: "NOT_FOUND" });
    return reply({
      ok: true,
      title: found.title,
      author: found.author,
      pages: found.pages,
      cover_url: found.cover,
      description: found.description,
      hc_url: bookUrl(found.slug),
    });
  } catch (e) {
    return reply({ ok: false, error: "HARDCOVER_FAILED", detail: String((e as Error).message ?? e) }, 502);
  }
});
