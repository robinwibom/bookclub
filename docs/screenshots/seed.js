// Fills the local copy of the database with a believable little world.
const path = require("path");
const { Pool } = require("pg");
const { books, people } = require("./catalogue");

const pool = new Pool({ host: process.env.NR_PGHOST || "/tmp/nr-demo", port: +(process.env.NR_PGPORT || 5544), user: "postgres", database: process.env.NR_PGDATABASE || "nr" });
const q = (sql, v) => pool.query(sql, v);

const NOW = new Date("2026-12-14T17:30:00Z"); // Monday evening, Stockholm
const day = (d, h = 18, m = 0) => { const t = new Date(Date.UTC(2026, 11, 14, h, m)); t.setUTCDate(t.getUTCDate() + d); return t.toISOString(); };
const ago = (d, h = 12) => day(-d, h);

const clubs = [
  {
    key: "tuesday", name: "Tuesday Night Readers", colour: "#22577a", symbol: "moon", code: "tnr4kd2m",
    members: { maya: "organiser", tomas: "moderator", priya: "reader", jonas: "reader", elin: "reader", sam: "reader", noor: "reader", ravi: "reader" },
    reading: { book: "remains", by: "tomas", startedAgo: 22,
      sessions: [
        { at: ago(20, 18), from: 1, to: 86, ask: "none" },
        { at: ago(6, 18), from: 87, to: 172, ask: "quote" },
        { at: day(1, 18), from: 173, to: 215, ask: "quote", tasks: [{ who: "priya", text: "Open with a one-minute recap" }, { who: null, text: "Mark one line you disagree with" }] },
        { at: day(15, 18), from: 216, to: 258, ask: "none", tasks: [{ who: "priya", text: "Bring one question for the group" }] },
      ] },
    suggestions: { piranesi: "tomas", station: "priya", secret: "jonas", klara: "elin", pachinko: "sam", gentleman: "noor", tomorrow: "ravi" },
    ranks: {
      maya: ["piranesi", "pachinko", "station"], tomas: ["pachinko", "gentleman", "piranesi"], priya: ["piranesi", "tomorrow", "klara"],
      jonas: ["secret", "piranesi", "pachinko"], elin: ["piranesi", "klara", "gentleman"], sam: ["pachinko", "station", "tomorrow"],
      noor: ["gentleman", "pachinko", "piranesi"], ravi: ["tomorrow", "station", "pachinko"],
    },
    read: [
      { book: "smallthings", by: "elin", finished: ago(48), ratings: { maya: 4.5, tomas: 4, priya: 4, jonas: 3.5, elin: 5, sam: 4, noor: 4.5, ravi: 3.5 } },
      { book: "murderclub", by: "ravi", finished: ago(84), ratings: { maya: 4, tomas: 3.5, priya: 4.5, jonas: 3, elin: 3.5, sam: 4, noor: 4, ravi: 4.5 } },
      { book: "neverlet", by: "noor", finished: ago(130), ratings: { maya: 5, tomas: 4.5, priya: 4, jonas: 4.5, elin: 4.5, sam: 3.5, noor: 5, ravi: 4 } },
      { book: "normal", by: "sam", finished: ago(176), ratings: { maya: 3.5, tomas: 3, priya: 4, jonas: 3.5, elin: 4, sam: 4.5, noor: 3.5, ravi: 3 } },
    ],
  },
  {
    key: "scifi", name: "Sunday Sci-Fi Society", colour: "#4a4e69", symbol: "rocket", code: "sfs9w3xq",
    members: { ravi: "organiser", maya: "reader", oskar: "moderator", hanna: "reader", lucia: "reader", ben: "reader", zoe: "reader" },
    reading: { book: "hailmary", by: "oskar", startedAgo: 15,
      sessions: [
        { at: ago(8, 17), from: 1, to: 160, ask: "none" },
        { at: day(6, 17), from: 161, to: 320, ask: "quote" },
        { at: day(20, 17), from: 321, to: 476, ask: "none" },
      ] },
    suggestions: { dune: "hanna", leftHand: "lucia", children: "ben", threebody: "zoe", hyperion: "oskar" },
    ranks: {
      maya: ["children", "leftHand", "dune"], ravi: ["dune", "children", "hyperion"], oskar: ["hyperion", "dune", "children"],
      hanna: ["dune", "leftHand", "threebody"], lucia: ["leftHand", "children", "dune"], ben: ["children", "threebody", "dune"], zoe: ["threebody", "children", "leftHand"],
    },
    read: [
      { book: "martian", by: "ben", finished: ago(40), ratings: { maya: 4.5, ravi: 4, oskar: 4.5, hanna: 4, lucia: 3.5, ben: 5, zoe: 4 } },
      { book: "ancillary", by: "lucia", finished: ago(95), ratings: { maya: 3.5, ravi: 4, oskar: 3, hanna: 4, lucia: 5, ben: 3, zoe: 3.5 } },
      { book: "kindred", by: "zoe", finished: ago(150), ratings: { maya: 5, ravi: 4.5, oskar: 4.5, hanna: 5, lucia: 4.5, ben: 4, zoe: 5 } },
    ],
  },
  {
    key: "whodunit", name: "Wine & Whodunits", colour: "#6b3a5b", symbol: "cup", code: "wwh7c5na",
    members: { ingrid: "organiser", maya: "moderator", chidi: "reader", felix: "reader", priya: "reader", elin: "reader", sam: "reader" },
    reading: { book: "evelyn", by: "chidi", startedAgo: 9,
      sessions: [
        { at: day(3, 18), from: 1, to: 150, ask: "none" },
        { at: day(17, 18), from: 151, to: 300, ask: "none" },
        { at: day(31, 18), from: 301, to: 432, ask: "none" },
      ] },
    suggestions: { rebecca: "ingrid", kingdom: "felix", gonegirl: "priya", guestlist: "elin", magpie: "sam" },
    ranks: {
      maya: ["rebecca", "magpie", "gonegirl"], ingrid: ["rebecca", "guestlist", "magpie"], chidi: ["magpie", "rebecca", "kingdom"],
      felix: ["kingdom", "gonegirl", "rebecca"], priya: ["gonegirl", "rebecca", "magpie"], elin: ["guestlist", "kingdom", "rebecca"], sam: ["magpie", "gonegirl", "guestlist"],
    },
    read: [
      { book: "rosie", by: "elin", finished: ago(55), ratings: { maya: 4, ingrid: 4, chidi: 3.5, felix: 3, priya: 4, elin: 4.5, sam: 3.5 } },
      { book: "verity", by: "priya", finished: ago(110), ratings: { maya: 3.5, ingrid: 3, chidi: 4, felix: 4.5, priya: 4, elin: 3.5, sam: 4 } },
    ],
  },
];

const tbr = [["tbr1", 1], ["tbr2", 3], ["tbr3", 4], ["tbr4", 7], ["tbr5", 12], ["tbr6", 16], ["tbr7", 20]];
const coverUrl = (b) => `https://covers.openlibrary.org/b/id/${b.id}-L.jpg`;
const hcUrl = (b) => `https://hardcover.app/books/${b.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;

(async () => {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set session_replication_role = replica"); // history and the one-suggestion rule are not needed for demo rows
    await c.query("truncate public.members, public.clubs, auth.users cascade");
    const member = {}; const user = {};
    for (const [key, p] of Object.entries(people)) {
      const u = (await c.query("insert into auth.users (is_anonymous) values (true) returning id")).rows[0].id;
      const id = (await c.query(
        `insert into public.members (username, pin_hash, pin_peppered, avatar_colour, created_at)
         values ($1, private.hash_pin('1234'), true, $2, $3) returning id`, [key, p.colour, ago(200)])).rows[0].id;
      await c.query("insert into public.member_devices (user_id, member_id) values ($1, $2)", [u, id]);
      member[key] = id; user[key] = u;
    }
    const bookId = {};
    const addBook = async (clubId, key, by, status, extra = {}) => {
      const b = books[key];
      const id = (await c.query(
        `insert into public.books (club_id, title, author, pages, description, cover_url, cover_color, hc_rating, hc_ratings_count, hc_url,
           added_by, status, created_at, started_at, finished_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
        [clubId, b.title, b.author, b.pages, b.desc, coverUrl(b), b.color, b.hcRating ?? b.hc, b.hcCount, hcUrl(b), user[by], status,
          extra.created ?? ago(30), extra.started ?? null, extra.finished ?? null])).rows[0].id;
      bookId[clubId + key] = id; return id;
    };
    let joinedDays = 190;
    for (const club of clubs) {
      const clubId = (await c.query(
        `insert into public.clubs (slug, name, colour, symbol, invite_code, created_by, created_at)
         values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [club.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), club.name, club.colour, club.symbol, club.code,
          member[Object.keys(club.members)[0]], ago(joinedDays)])).rows[0].id;
      let n = 0;
      for (const [who, role] of Object.entries(club.members)) {
        await c.query(`insert into public.club_members (club_id, member_id, display_name, role, joined_at) values ($1,$2,$3,$4,$5)`,
          [clubId, member[who], people[who].name, role, ago(joinedDays - n++ * 3)]);
      }
      // the shelf, oldest first
      for (const r of [...club.read].reverse()) {
        const id = await addBook(clubId, r.book, r.by, "read", { created: ago(300), started: ago(300), finished: r.finished });
        for (const [who, score] of Object.entries(r.ratings))
          await c.query("insert into public.ratings (member_id, book_id, score, skipped, updated_at) values ($1,$2,$3,false,$4)", [member[who], id, score, r.finished]);
      }
      const rid = await addBook(clubId, club.reading.book, club.reading.by, "reading", { created: ago(40), started: ago(club.reading.startedAgo) });
      for (const s of club.reading.sessions) {
        const sid = (await c.query(
          `insert into public.sessions (book_id, meets_at, unit, from_n, to_n, ask, created_by)
           values ($1,$2,'pages',$3,$4,$5,$6) returning id`,
          [rid, s.at, s.from, s.to, s.ask, member[club.reading.by]])).rows[0].id;
        for (const [pos, t] of (s.tasks || []).entries())
          await c.query("insert into public.session_tasks (session_id, member_id, text, position) values ($1,$2,$3,$4)", [sid, t.who ? member[t.who] : null, t.text, pos]);
        const going = Object.keys(club.members).filter((_, i) => (i + s.from) % 5 !== 0);
        for (const who of Object.keys(club.members))
          if (new Date(s.at) > new Date("2026-12-10")) await c.query("insert into public.session_rsvps (session_id, member_id, going) values ($1,$2,$3)", [sid, member[who], going.includes(who)]);
        s.id = sid;
      }
      let k = 0;
      for (const [key, by] of Object.entries(club.suggestions)) await addBook(clubId, key, by, "suggested", { created: ago(20 - k++ * 2) });
      for (const [who, picks] of Object.entries(club.ranks))
        for (const [i, key] of picks.entries())
          await c.query("insert into public.ranks (member_id, position, book_id, club_id) values ($1,$2,$3,$4)", [member[who], i + 1, bookId[clubId + key], clubId]);
      club.id = clubId; club.reading.bookId = rid;
      joinedDays -= 25;
    }
    // Quotes from the meeting before last, and a few already in for the next one.
    const tue = clubs[0];
    const past = tue.reading.sessions[1];
    const quotes = [
      ["tomas", "I gave what I had to give.", 112], ["priya", "What is the point in worrying oneself too much about what one could or couldn't have done?", 143],
      ["jonas", "The evening is the best part of the day.", 150], ["elin", "Dignity has to do with a butler's ability not to abandon the professional being he inhabits.", 42],
    ];
    for (const [who, text, page] of quotes) await c.query("insert into public.session_quotes (session_id, member_id, text, page) values ($1,$2,$3,$4)", [past.id, member[who], text, page]);
    const next = tue.reading.sessions[2];
    await c.query("insert into public.session_quotes (session_id, member_id, text, page) values ($1,$2,$3,$4)", [next.id, member.maya, "It is sometimes the case that one is better off not knowing.", 181]);
    // Maya's own list
    for (const [key, ageDays] of tbr) {
      const b = books[key];
      await c.query(`insert into public.tbr_books (member_id, title, author, pages, description, cover_url, hc_url, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [member.maya, b.title, b.author, b.pages, b.desc, coverUrl(b), hcUrl(b), ago(ageDays)]);
    }
    // Read lists: what a few people have read. The ones a club has suggested show as read for them.
    const readLists = {
      maya: [["circe", 2], ["secret", 5], ["smallthings", 9], ["verity", 14], ["pachinko", 30]],
      tomas: [["piranesi", 3], ["klara", 8], ["gentleman", 20], ["circe", 40], ["martian", 55], ["dune", 70], ["hailmary", 90]],
      priya: [["station", 4], ["normal", 11], ["murderclub", 25]],
      jonas: [["secret", 6], ["tomorrow", 18]],
    };
    for (const [who, list] of Object.entries(readLists))
      for (const [key, ageDays] of list) {
        const b = books[key];
        await c.query(`insert into public.read_list_books (member_id, title, author, pages, description, cover_url, hc_url, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [member[who], b.title, b.author, b.pages, b.desc, coverUrl(b), hcUrl(b), ago(ageDays)]);
      }
    await c.query("select public.fill_read_marks(null, null, null)");
    await c.query("commit");
    console.log("seeded", { members: Object.keys(member).length, userMaya: user.maya });
    require("fs").writeFileSync(path.join(__dirname, ".maya.json"), JSON.stringify({ user: user.maya, member: member.maya, clubs: clubs.map((x) => ({ key: x.key, id: x.id, code: x.code })) }));
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); await pool.end(); }
})().catch((e) => { console.error(e); process.exit(1); });
