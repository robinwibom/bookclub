// Finds the book a title (and maybe an author) being typed into "Suggest a book"
// most likely means, for the form's "Is this the one?" question. Anyone signed in
// can call it. It only reads from Hardcover and saves nothing.
// Needs the secret HARDCOVER_TOKEN, shared with the other Hardcover functions.
import { bookUrl, callerClient, preflight, reply, typedMatch } from "../_shared/hardcover.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight();
  if (req.method !== "POST") return reply({ ok: false, error: "POST_ONLY" }, 405);

  const { data: { user } } = await callerClient(req).auth.getUser();
  if (!user) return reply({ ok: false, error: "NOT_SIGNED_IN" }, 401);

  let title: unknown, author: unknown;
  try { ({ title, author } = await req.json()); } catch { /* checked below */ }
  if (typeof title !== "string" || !title.trim() || title.length > 200) return reply({ ok: false, error: "NO_TITLE" }, 400);
  const by = typeof author === "string" && author.trim() && author.length <= 200 ? author.trim() : null;

  const token = Deno.env.get("HARDCOVER_TOKEN");
  if (!token) return reply({ ok: false, error: "NO_TOKEN" });

  try {
    const found = await typedMatch(token, title.trim(), by);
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
