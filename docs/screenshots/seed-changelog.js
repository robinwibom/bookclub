// Adds what the changelog pictures need on top of seed.js's world: profile text, favourites, reactions,
// public clubs to find, and a series book with a pitch. Run seed.js first, then this. Local database only.
const { Pool } = require("pg");
const { books } = require("./catalogue");
const pool = new Pool({ host: process.env.NR_PGHOST || "/tmp/nr-demo", port: +(process.env.NR_PGPORT || 5544), user: "postgres", database: process.env.NR_PGDATABASE || "nr" });
const q = (sql, v) => pool.query(sql, v);
const NOW = new Date("2026-12-14T17:30:00Z");
const ago = (h) => new Date(NOW.getTime() - h * 3600e3).toISOString();

(async () => {
  const id = async (u) => (await q("select id from public.members where username=$1", [u])).rows[0].id;
  const [maya, tomas, priya, jonas, elin, sam, noor, ravi, ingrid, chidi, felix] = await Promise.all(["maya", "tomas", "priya", "jonas", "elin", "sam", "noor", "ravi", "ingrid", "chidi", "felix"].map(id));

  // Profiles
  const bios = {
    [priya]: "Crime on the train, long novels on holiday. Will argue about endings.",
    [tomas]: "Reads slowly, talks happily. Run the Tuesday group's meetings.",
    [maya]: "Started this club to read the books I kept putting off.",
  };
  for (const [m, bio] of Object.entries(bios)) await q("update public.members set bio=$2, hardcover_url=$3 where id=$1", [m, bio, "https://hardcover.app/@demo"]);
  const fav = [[priya, 1, "piranesi", "Read it twice in a week."], [priya, 2, "gentleman", "A hotel I would happily be stuck in."], [priya, 3, "circe", "The first book I pressed on everyone."]];
  fav.push([maya, 1, "pachinko", "Four generations in one book."], [maya, 2, "circe", "I reread it every winter."], [maya, 3, "smallthings", "Short, quiet and it stays with you."]);
  await q("delete from public.profile_favourites where member_id = any($1)", [[priya, maya]]);
  for (const [m, slot, key, note] of fav) {
    const b = books[key];
    await q("insert into public.profile_favourites (member_id, slot, title, author, cover_url, note) values ($1,$2,$3,$4,$5,$6)", [m, slot, b.title, b.author, `https://covers.openlibrary.org/b/id/${b.id}-L.jpg`, note]);
  }

  // A reactions board for the next Tuesday meeting
  const s = (await q("select s.id from public.sessions s join public.books b on b.id=s.book_id join public.clubs c on c.id=b.club_id where c.name like 'Tuesday%' and s.meets_at > $1 order by s.meets_at limit 1", [NOW.toISOString()])).rows[0].id;
  const notes = [
    [priya, "Stevens and the dignified silence. I'm in pieces.", false, 30], [jonas, "That conversation about the pantry door, though.", false, 26],
    [noor, "Whoa, this was amazing.", false, 20], [sam, "Can't wait to talk about the ending of this chapter.", true, 14],
    [tomas, "Slower than I expected, and I love it.", false, 9], [elin, "Miss Kenton deserved better.", true, 5],
  ];
  await q("delete from public.session_reactions where session_id=$1", [s]);
  for (const [m, text, spoiler, h] of notes) await q("insert into public.session_reactions (session_id, member_id, text, spoiler, created_at) values ($1,$2,$3,$4,$5)", [s, m, text, spoiler, ago(h)]);

  // Public clubs for Find a club (Maya is in none of these)
  const pub = [
    ["Fiction Fridays", "#8a4b3d", "book", "ffr1a2b3", ingrid, "A relaxed group in Gothenburg that reads one novel a month and meets over coffee."],
    ["Poetry & Pastries", "#b84f7a", "feather", "ppa4c5d6", chidi, "Short books, long chats. We read poetry, essays and the odd novella."],
    ["The Slow Readers Club", "#3d5a40", "leaf", "src7e8f9", felix, "No rush, no guilt. One book every two months, and everyone is welcome."],
  ];
  for (const [name, colour, symbol, code, by, about] of pub) {
    const cid = (await q("insert into public.clubs (slug, name, colour, symbol, invite_code, created_by, created_at, is_public, description) values ($1,$2,$3,$4,$5,$6,$7,true,$8) returning id",
      [name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), name, colour, symbol, code, by, ago(24 * 60), about])).rows[0].id;
    await q("insert into public.club_members (club_id, member_id, display_name, role, joined_at) values ($1,$2,$3,'organiser',$4)", [cid, by, name.split(" ")[0] === "Fiction" ? "Ingrid" : name.startsWith("Poetry") ? "Chidi" : "Felix", ago(24 * 60)]);
  }

  // Maya's own suggestion in Tuesday Night Readers: part of a series, with a pitch
  const club = (await q("select id from public.clubs where name like 'Tuesday%'")).rows[0].id;
  const b = books.manDied;
  await q(`insert into public.books (club_id, title, author, pages, description, cover_url, cover_color, hc_rating, hc_ratings_count, hc_url, added_by, status, created_at, pitch, series_name, series_position, series_books, genres)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'suggested',$12,$13,$14,2,5,$15)`,
    [club, b.title, b.author, b.pages, b.desc, `https://covers.openlibrary.org/b/id/${b.id}-L.jpg`, b.color, b.hc, b.hcCount, "https://hardcover.app/books/the-man-who-died-twice", maya, ago(2),
      "Cosy, clever and funny. A good one for a dark December.", "The Thursday Murder Club", ["Mystery", "Humour"]]);
  // A target page count for Tuesday Night Readers, a place for the next meeting, and a calendar subscription
  await q("update public.clubs set pages_min=200, pages_max=300 where id=$1", [club]);
  await q("update public.sessions set place=$2 where id=$1", [s, "Sara\u2019s flat, Storgatan 12"]);
  await q("insert into private.calendar_links (member_id, token, last_fetched_at) values ($1,$2,now()) on conflict (member_id) do update set last_fetched_at=now()", [maya, "demo-calendar-token"]);
  console.log("changelog extras added");
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
