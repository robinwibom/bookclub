// The calendar subscription: https://<project>.supabase.co/functions/v1/calendar/<token>.ics
// or, for one club only, https://<project>.supabase.co/functions/v1/calendar/<token>/<club-slug>.ics
//
// Serves every meeting of the clubs the link's owner is in (or just that club's), as a calendar a phone or computer keeps
// checking. A moved meeting changes in their calendar and a cancelled one disappears, with nothing
// for the person to do. Whoever holds the link sees the meetings, so it is private; the person makes
// a new one (and the old one stops) from Subscribe to all meetings in the app.
//
// Calendar apps can't sign in, so deploy it without the JWT check:
//   supabase functions deploy calendar --no-verify-jwt
// The token is the only key. calendar_feed() (supabase/migrations/20261214000300_calendar-feed.sql) knows what to
// hand out for it. No secrets are needed beyond the ones every function gets.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { icsFile, meetingEvent } from "../_shared/ics.js";

// Where "Open in the app" in an event points.
const SITE = Deno.env.get("SITE_URL") ?? "https://merlyreads.com/";
const REFRESH = "PT1H"; // how often a calendar app is asked to look again; Apple follows it, Google decides for itself

const plain = (body: string, status: number) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

type Row = {
  id: string; book_id: string; book: string; club: string; slug: string;
  meets_at: string; unit: string; from_n: number | null; to_n: number; ask: string; place: string | null; tasks: { text: string }[]; updated_at: string;
};

Deno.serve(async (req) => {
  if (req.method !== "GET" && req.method !== "HEAD") return plain("Method not allowed", 405);
  const m = /\/([0-9a-f]{48})(?:\/([a-z0-9-]{1,80}))?(?:\.ics)?\/?$/.exec(new URL(req.url).pathname);
  const token = m?.[1], club = m?.[2] ?? null;
  if (!token) return plain("Not found", 404);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!);
  const { data, error } = await db.rpc("calendar_feed", club ? { p_token: token, p_club: club } : { p_token: token });
  if (error) return plain("Couldn't load the calendar. Try again later.", 502);
  if (data === null) return plain("This calendar link doesn't work any more. Make a new one in Merly.", 404);

  // calendar_feed answers one book's meetings after another, in order; the page and the file need each book's list.
  const rows = data as Row[];
  const byBook = new Map<string, Row[]>();
  for (const r of rows) byBook.set(r.book_id, [...(byBook.get(r.book_id) ?? []), r]);
  const events = rows.map((m) => {
    const list = byBook.get(m.book_id)!;
    return meetingEvent(m, list.indexOf(m), list, {
      book: m.book, club: m.club, url: `${SITE}?club=${encodeURIComponent(m.slug)}`,
    });
  });

  return new Response(req.method === "HEAD" ? null : icsFile(events, { name: club && rows[0] ? `Merly: ${rows[0].club}` : "Merly meetings", refresh: REFRESH }), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="next-read.ics"',
      // Short, so a changed time isn't held back by a cache in between.
      "Cache-Control": "private, max-age=300",
    },
  });
});
