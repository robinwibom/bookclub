import { createClient } from "./vendor/supabase.js?v=2.120.0";
import { CONFIG } from "./config.js";
import { startAnalytics, track, identify, forget, isOff, setOff } from "./analytics.js?v=20261217-0610";
import { meetFrom, meetRange as meetRangeText, meetingEvent, icsFile } from "./ics.js?v=20261217-1000";

// How many places a list has, and the other settings a club's organisers choose (Club settings).
// Clubs saved before the settings existed have none: they read as the old fixed rules.
// `places` is what is in use now: the choice (`top_n`) when the club has room for five, otherwise three.
const topN = () => state.club?.places || 3;
const topWord = () => `top ${topN()}`;
const topCount = () => (topN() === 5 ? "five" : "three");
const maxSuggestions = () => state.club?.max_suggestions || 1;
const byId = (id) => document.getElementById(id);
// The form card moves in and out of the board, so look inside it when it's detached.
const formCard = byId("form-card");
const $ = (id) => byId(id) || formCard.querySelector(`#${CSS.escape(id)}`);

const db = createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true },
});

// The placeholder cards the page ships with. Entering a club puts them back, so the
// sections hold their shape until the books arrive instead of collapsing to nothing.
const skeletons = Object.fromEntries(["reading", "board"].map((id) => [id, [...byId(id).children]]));

const state = {
  me: null,          // this browser's anonymous user id
  account: null,     // this browser's account id, once it has joined or started a club
  isAdmin: undefined,  // whether this account is the service admin, asked once for Profile
  adminUntil: 0,       // until when the Admin screen stays open after the PIN was re-entered (ms)
  pinChecked: false,   // whether a temporary PIN has been looked for since this account appeared
  username: undefined, // your own username, loaded once for Profile (null: none yet)
  stats: undefined,    // your reading stats for Profile (my_reading_stats); undefined: not loaded yet, null: not available
  profile: { colour: null, photo: null }, // your own avatar: a chosen colour (null: picked from your id) and a photo URL
  tbr: null,         // your TBR list (null until it is loaded)
  readList: null,    // your Read list (null until it is loaded)
  clubs: [],         // every club this account is in (my_clubs), with your name and role there
  club: null,        // the club open now, or null on Your clubs
  member: null,      // { id, name, role, own_books } once this browser has a name
  ranking: [],       // this member's top list (3 or 5 places), book ids in order
  suggesters: new Map(), // book id -> who suggested it, for clubs that show it
  canWrite: false,
  books: [],
  marks: [],
  editingId: null,
  formOpen: false,
  armedDelete: null,
  sheetId: null,
  sheetSolo: false,  // the card was opened from the Top 3 screen, so it doesn't flip between suggestions
  cardBook: null,    // a book card for a book that isn't one of this club's: from your TBR or your Profile
  pending: new Set(),
  scores: new Map(),    // book id -> { average, ratings }, the club's score
  myRatings: new Map(), // book id -> { score, skipped }, this member's own
  meetings: [],         // the current book's meetings, oldest first (book_sessions)
  lookback: null,       // a read book's screen is open: { id, stash }, stash being the current book's meetings put aside
  polls: [],            // the club's polls, open ones first (club_polls)
  memberCount: 0,       // everyone with a name, for "3 of 6" quotes
  meetView: null,       // inside the reading sheet: { kind: "plan" | "quote", id }
};

/* ---------- small helpers ---------- */

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

function isHttps(url) {
  try { return new URL(url).protocol === "https:"; } catch { return false; }
}

// Every book links to Hardcover. A book that came from a link or a lookup has its exact page;
// any other opens Hardcover's search for its title and author.
function hardcoverLink(book) {
  const exact = typeof book.hc_url === "string" && /^https:\/\/hardcover\.app\//.test(book.hc_url);
  const href = exact ? book.hc_url
    : `https://hardcover.app/search?q=${encodeURIComponent([book.title, book.author].filter(Boolean).join(" "))}`;
  return { href, text: exact ? "View on Hardcover" : "Find on Hardcover" };
}
const hardcoverNode = (book, cls) => {
  const { href, text } = hardcoverLink(book);
  return el("a", { class: cls, href, target: "_blank", rel: "noopener noreferrer", text });
};

// Covers come from Open Library, or from Hardcover for books suggested from a link.
function isCoverUrl(url) {
  return typeof url === "string" &&
    (url.startsWith("https://covers.openlibrary.org/") || url.startsWith("https://assets.hardcover.app/"));
}

let toastTimer;
function toast(text, action) {
  const t = $("toast");
  $("toast-text").textContent = text;
  const btn = $("toast-action");
  if (action) {
    btn.textContent = action.label;
    btn.hidden = false;
    btn.onclick = () => { t.hidden = true; action.run(); };
  } else {
    btn.hidden = true;
    btn.onclick = null;
  }
  t.hidden = false;
  // Above an open sheet, not behind it: the toast joins the sheet (everything outside a modal dialog can't be tapped,
  // and Undo has to be) and, as a popover, sits in the top layer over it.
  const host = [...document.querySelectorAll("dialog:modal")].pop() || document.body;
  if (t.matches(":popover-open")) t.hidePopover();
  if (t.parentElement !== host) host.append(t);
  t.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 6000 : 3500);
}

// The sheet that held the toast closed: the toast goes back to the page, and stays up for the rest of its time.
document.addEventListener("close", (e) => {
  const t = $("toast");
  if (e.target === t.parentElement) { document.body.append(t); if (!t.hidden) t.showPopover(); }
}, true);

function notice(text) {
  const n = $("notice");
  n.textContent = text || "";
  n.hidden = !text;
}

/* ---------- extension points ---------- */

// Keys that work anywhere on the page: one entry per key, so features add
// their own without editing a shared handler. Typing in a field never triggers them,
// except Escape.
const KEYS = new Map();
function onKey(key, fn) {
  const list = KEYS.get(key) || [];
  list.push(fn);
  KEYS.set(key, list);
}
document.addEventListener("keydown", (e) => {
  const typing = e.target.closest?.("input, textarea, select, [contenteditable]");
  if (typing && e.key !== "Escape") return;
  for (const fn of KEYS.get(e.key) || []) fn(e);
});

// Called at the end of every render, after the cards are placed.
const afterRender = [];

/* ---------- data ---------- */

// Everything in this app belongs to one club: the one open now.
const clubId = () => state.club?.id || null;

/* ---------- last-seen copy ---------- */

// The clubs and the open club's books are kept on this device, so a return visit paints
// at once from the last copy while the fresh one is fetched, instead of waiting on four
// calls in a row. The fresh answer replaces it, and the screen only changes if it differs.
// Kept per signed-in browser; Log out clears it. The database still decides what you can do.
const CACHE_KEY = "nr-last-seen";
const CACHE_VERSION = 1;
const CACHE_CLUBS = 4; // clubs whose books are kept, most recent first
let cacheBox = null;
let cacheTimer = 0;

function lastSeen() {
  if (cacheBox && cacheBox.user === state.me) return cacheBox;
  cacheBox = null;
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (c && c.v === CACHE_VERSION && c.user === state.me && state.me) cacheBox = c;
  } catch { /* nothing stored, or not readable: start fresh */ }
  return cacheBox || (cacheBox = { v: CACHE_VERSION, user: state.me, clubs: null, byClub: {}, recent: [] });
}
function saveLastSeen() {
  if (!state.me) return;
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(lastSeen())); } catch { /* full or private mode: just no copy */ }
  }, 400);
}
function forgetLastSeen() {
  clearTimeout(cacheTimer);
  cacheBox = null;
  try { localStorage.removeItem(CACHE_KEY); } catch { /* nothing to clear */ }
}
function rememberClubs(data) {
  if (!state.me) return;
  lastSeen().clubs = data;
  saveLastSeen();
}
// The open club as drawn now.
function rememberClub() {
  const id = clubId();
  if (!id || !state.me) return;
  const box = lastSeen();
  box.byClub[id] = {
    books: state.books, marks: state.marks, member: state.member, ranking: state.ranking,
    scores: [...state.scores], myRatings: [...state.myRatings], meetings: nowMeetings(), memberCount: state.memberCount,
  };
  box.recent = [id, ...box.recent.filter((x) => x !== id)];
  for (const old of box.recent.splice(CACHE_CLUBS)) delete box.byClub[old];
  saveLastSeen();
}
function forgetClub(id) {
  const box = lastSeen();
  delete box.byClub[id];
  box.recent = box.recent.filter((x) => x !== id);
  saveLastSeen();
}
// Put the last copy of the open club on screen. False if there isn't one.
function showLastSeenClub() {
  const c = lastSeen().byClub[clubId()];
  if (!c || !Array.isArray(c.books)) return false;
  state.books = c.books;
  state.marks = c.marks || [];
  state.member = c.member || null;
  state.ranking = c.ranking || [];
  state.scores = new Map(c.scores || []);
  state.myRatings = new Map(c.myRatings || []);
  state.meetings = c.meetings || [];
  state.memberCount = c.memberCount || 0;
  warmCovers();
  fromCache = true;
  render();
  fromCache = false;
  return true;
}


// The columns of a book the page reads. Series, genres and cover style (supabase/migrations/20261214000200_book-facts.sql)
// are asked for too, and left out if the database doesn't have them yet, so the page works
// whether the SQL or the update goes live first.
const BOOK_COLS = "id,title,author,pages,description,pitch,link,cover_url,cover_color,added_by,created_at,status,started_at,finished_at,hc_rating,hc_ratings_count,hc_url";
const BOOK_FACT_COLS = "series_name,series_position,series_books,genres,cover_style,facts_at";
let factsReady = true;
async function loadBooks(club) {
  const query = (cols) => db.from("books").select(cols).eq("club_id", club).is("deleted_at", null).order("created_at", { ascending: true });
  if (factsReady) {
    const res = await query(`${BOOK_COLS},${BOOK_FACT_COLS}`);
    // 42703: the column doesn't exist (yet).
    if (!res.error || res.error.code !== "42703") return res;
    factsReady = false;
  }
  return query(BOOK_COLS);
}

async function load() {
  if (!state.club) { await loadClubs(); return; }
  const club = clubId();
  const [booksRes, marksRes, whoRes, ranksRes, scoresRes, ratingsRes, namesRes] = await Promise.all([
    loadBooks(club),
    db.from("read_marks").select("device_id,book_id"),
    state.canWrite ? db.rpc("whoami", { p_club: club }) : Promise.resolve({ data: null }),
    state.canWrite ? db.from("ranks").select("member_id,position,book_id").eq("club_id", club).order("position") : Promise.resolve({ data: [] }),
    db.rpc("book_scores"),
    state.canWrite ? db.from("ratings").select("member_id,book_id,score,skipped") : Promise.resolve({ data: [] }),
    // Who suggested what, only asked for in clubs that show it.
    state.canWrite && state.club.show_suggester ? db.rpc("suggesters", { p_club: club }) : Promise.resolve({ data: [] }),
  ]);
  const failed = booksRes.error || marksRes.error;
  if (failed) throw failed;
  // Left this club while it loaded: drop the answer.
  if (clubId() !== club) return;
  state.books = booksRes.data;
  warmCovers();
  // Read marks, scores and ratings come for all your clubs; keep this club's.
  const here = new Set(state.books.map((b) => b.id));
  state.marks = marksRes.data.filter((m) => here.has(m.book_id));
  state.member = whoRes.data || null;
  // Names are extra, like scores: a failed ask leaves the cards without them.
  state.suggesters = new Map((namesRes.data || []).map((r) => [r.book_id, r.name]));
  // No longer in this club (someone removed you): back to Your clubs.
  if (state.canWrite && !whoRes.error && !state.member) {
    toast(`You're no longer in ${state.club.name}`);
    forgetClub(club);
    state.clubs = state.clubs.filter((c) => c.id !== club);
    goHome();
    return;
  }
  // An organiser can read everyone's rows; keep only this member's own list.
  if (!rankSaving) {
    state.ranking = state.member
      ? (ranksRes.data || []).filter((r) => r.member_id === state.member.id).map((r) => r.book_id)
      : [];
  }
  // Scores are extra: if they fail to load, the board still shows.
  state.scores = new Map((scoresRes.data || []).map((r) => [r.book_id, { average: Number(r.average), ratings: r.ratings }]));
  if (!ratingSaving) {
    state.myRatings = new Map((state.member ? ratingsRes.data || [] : [])
      .filter((r) => r.member_id === state.member.id && here.has(r.book_id))
      .map((r) => [r.book_id, { score: r.score == null ? null : Number(r.score), skipped: r.skipped }]));
  }
  await loadMeetings();
  await loadPolls();
  // The echo of your own change, a tab coming back to the front, a reload with
  // nothing new: the screen already shows this, so leave it alone. Rebuilding
  // it would restart covers and cut animations off halfway.
  const changed = stateSig() !== renderedSig;
  if (changed) render();
  // The rating prompt waits for the fresh answer, so it never rests on the last copy.
  if (changed || !freshSeen) maybePromptRating();
  maybeAskTrim();
  freshSeen = true;
}
let freshSeen = false; // this club's fresh data has arrived at least once

// What the screen is drawn from, to tell a reload that changes nothing from one that does.
let renderedSig = null;
const stateSig = () => JSON.stringify([
  state.club, state.canWrite, state.books, state.marks, state.member, state.ranking, [...state.suggesters],
  [...state.scores], [...state.myRatings], state.meetings, state.memberCount, state.polls,
]);

// The meetings of the book being read. Extra, like scores: the board still
// shows if they fail to load.
async function loadMeetings() {
  const now = current();
  if (!now) { putMeetings([]); return; }
  const { data, error } = await db.rpc("book_sessions", { p_book: now.id });
  if (error || !data) return;
  putMeetings(data.sessions || []);
  state.memberCount = data.members || 0;
  await loadMeetingPages(now.id);
  await loadMeetingPlaces(now.id);
}
// While a read book is being looked back on, state.meetings holds its meetings and the current
// book's wait in the stash, so a refresh lands in the stash and the club page behind stays right.
function putMeetings(list) {
  if (state.lookback) state.lookback.stash = list; else state.meetings = list;
}
const nowMeetings = () => (state.lookback ? state.lookback.stash : state.meetings);
// Where each meeting is (supabase/migrations/20261215000500_meeting-place.sql), read from the table like the pages.
// Left out if the column isn't there yet.
let placeReady = true;
async function loadMeetingPlaces(bookId) {
  const list = meetingsFor(bookId);
  if (!placeReady || !list.length) return;
  const { data, error } = await db.from("sessions").select("id,place").eq("book_id", bookId);
  if (error) { if (error.code === "42703") placeReady = false; return; }
  const byId = new Map(data.map((r) => [r.id, r.place]));
  for (const m of list) m.place = byId.get(m.id) || null;
}
// A map search for a place, which opens the maps app on a phone.
const mapsUrl = (place) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
// The pages a chapters meeting reads (supabase/migrations/20261214000500_meeting-pages.sql), read from the table so
// book_sessions stays as it is. Left out if the columns aren't there yet.
let pagesReady = true;
// The meetings held for a book id: the current book's, or the read book's being looked back on.
const meetingsFor = (bookId) => (state.lookback && state.lookback.id === bookId ? state.meetings : nowMeetings());
async function loadMeetingPages(bookId) {
  const list = meetingsFor(bookId);
  if (!pagesReady || !list.some((m) => m.unit === "chapters")) return;
  const { data, error } = await db.from("sessions").select("id,from_page,to_page").eq("book_id", bookId);
  if (error) { if (error.code === "42703") pagesReady = false; return; }
  const byId = new Map(data.map((r) => [r.id, r]));
  for (const m of list) Object.assign(m, { from_page: byId.get(m.id)?.from_page ?? null, to_page: byId.get(m.id)?.to_page ?? null });
}

let reloadTimer;
function scheduleReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    load().catch(() => notice("Couldn't refresh the list. Reload the page to try again."));
  }, 250);
}

// Live changes for the club that's open, or for your clubs' tiles on Your clubs.
// The database only sends rows you may read; books and picks are also filtered by club.
let channel = null;
let watchedClub;
function subscribe() {
  const club = clubId();
  if (channel && watchedClub === club) return;
  if (channel) db.removeChannel(channel);
  watchedClub = club;
  const only = club ? { filter: `club_id=eq.${club}` } : {};
  channel = db.channel(club ? `club-${club}` : "clubs")
    .on("postgres_changes", { event: "*", schema: "public", table: "books", ...only }, scheduleReload)
    .on("postgres_changes", { event: "*", schema: "public", table: "clubs" }, () => {
      scheduleReload();
      // A club's settings (top 3 or top 5, suggestions each...) reach everyone who has it open.
      if (state.club) loadClubs().catch(() => {});
    });
  if (club) {
    channel
      .on("postgres_changes", { event: "*", schema: "public", table: "ranks", ...only }, scheduleReload)
      .on("postgres_changes", { event: "*", schema: "public", table: "read_marks" }, scheduleReload)
      .on("postgres_changes", { event: "*", schema: "public", table: "ratings" }, scheduleReload)
      .on("postgres_changes", { event: "*", schema: "public", table: "sessions" }, scheduleReload);
  }
  channel.subscribe();
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") scheduleReload();
});

/* ---------- derived ---------- */

const suggestions = () => state.books.filter((b) => b.status === "suggested");
// Suggestions of earlier rounds: starting a book moves the others here. Anyone can bring one back.
const pastSuggestions = () => state.books
  .filter((b) => b.status === "past")
  .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
const current = () => state.books.find((b) => b.status === "reading") || null;
// The book the book and meeting screens show: a read book being looked back on, or the one being read.
const screenBook = () => (state.lookback ? state.books.find((b) => b.id === state.lookback.id) || null : current());
const finished = () => state.books
  .filter((b) => b.status === "read")
  .sort((a, b) => (b.finished_at || "").localeCompare(a.finished_at || ""));

// A book you suggested yourself, from this device or another one under your name.
const isMine = (book) => book.added_by === state.me || !!state.member?.own_books?.includes(book.id);
// Roles: reader (everyone), moderator (runs the current book, tidies
// suggestions), organiser (also sees who picked what, Members and History).
// The database checks every one of these; the app only hides what won't work.
const role = () => state.member?.role || "reader";
const isModerator = () => role() === "moderator" || role() === "organiser";
const isOrganiser = () => role() === "organiser";
// Your own book, or any book for a moderator.
const canEdit = (book) => state.canWrite && (isMine(book) || isModerator());
// A few open suggestions each (one, unless the club says more): your books among the suggestions.
// Another can be suggested once one is read, started or removed. The database enforces it too.
const mySuggestions = () => suggestions().filter(isMine);
// Whether you've used all the suggestions the club allows each person (Club settings).
const suggestionsUsedUp = () => mySuggestions().length >= maxSuggestions();
const suggestionLimitText = () => (maxSuggestions() === 1
  ? "You've already suggested a book. Remove it to suggest another."
  : `You've already suggested ${SUGGESTION_WORDS[maxSuggestions()].toLowerCase()} books. Remove one to suggest another.`);
// The same limit, said for Bring back: "this one" on the book's sheet, "one" in the toast.
const bringBackLimitText = (what) => (maxSuggestions() === 1
  ? `You've already suggested a book. Remove it to bring ${what} back.`
  : `You've already suggested ${SUGGESTION_WORDS[maxSuggestions()].toLowerCase()} books. Remove one to bring ${what} back.`);
/* Fewer suggestions each than you have: the club's organiser lowered the number. You are asked which of
   yours to remove, one at a time, until you are back within it. Nothing is removed for you. "Not now"
   closes it until the page is opened again (or the number changes). */
const trimEl = byId("trim");
const trimmedLater = new Set();
const trimKey = () => `${clubId()}:${maxSuggestions()}`;
let trimAutoClosed = false;
const excessSuggestions = () => Math.max(0, mySuggestions().length - maxSuggestions());
function maybeAskTrim() {
  if (!state.canWrite || !state.member || !state.club) return;
  if (excessSuggestions() === 0) {
    if (trimEl.open) { trimAutoClosed = true; trimEl.close(); }
    return;
  }
  if (trimEl.open) { renderTrim(); return; }
  // Waits for a quiet moment: another dialog or sheet being open comes first.
  if (trimmedLater.has(trimKey()) || document.querySelector("dialog[open]")) return;
  renderTrim();
  trimEl.returnValue = "";
  trimEl.showModal();
}
function renderTrim() {
  const most = maxSuggestions();
  byId("trim-text").textContent = `${state.club.name} now only allows ${most} ${most === 1 ? "suggestion" : "suggestions"} each, and you currently have ${mySuggestions().length}.`;
  byId("trim-title").textContent = excessSuggestions() === 1 ? "Remove a suggestion" : "Remove suggestions";
  byId("trim-more").textContent = `Remove ${excessSuggestions()} more`;
  byId("trim-list").replaceChildren(...mySuggestions().map((book) =>
    el("li", { class: "pool-row" },
      bookCover(book, "cover cover-sm", `trim-${book.id}`),
      el("span", { class: "slot-text" },
        el("span", { class: "slot-title", text: book.title }),
        book.author ? el("span", { class: "slot-author", text: book.author }) : null),
      el("button", { class: "btn btn-sm trim-remove", type: "button", "data-key": `trim-${book.id}`, "aria-label": `Remove ${book.title}`,
        onclick: async (e) => { e.currentTarget.disabled = true; await removeBook(book); maybeAskTrim(); } }, "Remove"))));
}
trimEl.addEventListener("close", () => {
  if (!trimAutoClosed) trimmedLater.add(trimKey());
  trimAutoClosed = false;
});
const SUGGESTION_WORDS = ["", "One", "Two", "Three", "Four", "Five"];
// Suggestions you can put in your top 3: everyone's but your own.
const rankable = () => suggestions().filter((b) => !isMine(b));

// This member's list, keeping only books that are still suggestions.
function myRanking() {
  const open = new Set(rankable().map((b) => b.id));
  return state.ranking.filter((id) => open.has(id)).slice(0, topN());
}
// How many books make a full list: three, or fewer if there aren't three to pick from.
const needed = () => Math.min(topN(), rankable().length);

function tallies() {
  const rankOf = new Map(myRanking().map((id, i) => [id, i + 1]));
  const readers = new Map();
  const iRead = new Set();
  for (const m of state.marks) {
    readers.set(m.book_id, (readers.get(m.book_id) || 0) + 1);
    if (m.device_id === state.me) iRead.add(m.book_id);
  }
  return { rankOf, readers, iRead };
}

const monthYear = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric" });
const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const fmt = (f, iso) => (iso ? f.format(new Date(iso)) : "");

/* ---------- rendering ---------- */

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
let firstPaint = true;
let fromCache = false;  // this draw is the last copy of the club, already settled in with the page
let readingClub = null; // Reading now only eases in for the club already on screen
let prevCounts = new Map();

function render() {
  pageStale = false;
  // The first cards of a club replace the placeholders in place: no fade up from empty.
  const fromSkeleton = $("board").hasAttribute("aria-busy");
  const arriving = fromSkeleton && !fromCache;
  $("loading").hidden = true;
  $("reading").removeAttribute("aria-busy");
  $("board").removeAttribute("aria-busy");
  const { rankOf, readers } = tallies();

  renderHeader();
  renderTopbar();
  renderPolls();

  const containers = [$("reading"), $("board"), $("shelf")];

  // Remember where every card was and which control had focus, so cards can
  // slide to their new place (also between sections) and focus is kept.
  const before = new Map();
  for (const c of containers) for (const node of c.children) before.set(node.dataset.id, node.getBoundingClientRect());
  const focusKey = document.activeElement?.dataset?.key;

  // Reading now. A new club with nothing suggested yet shows only Suggestions;
  // Reading now eases in once there is a book to choose.
  const now = current();
  const readingSection = $("reading-section");
  const hideReading = !now && suggestions().length === 0;
  const sameClub = readingClub === clubId();
  readingClub = clubId();
  if (readingSection.hidden && !hideReading && sameClub && !firstPaint && !reduceMotion.matches) {
    readingSection.animate({ opacity: [0, 1], transform: ["translateY(8px)", "none"] }, { duration: 320, easing: CALM });
  }
  readingSection.hidden = hideReading;
  placeNodes($("reading"), now
    ? [state.formOpen && state.editingId === now.id ? formCard : readingCard(now)]
    : [chooseCard()]);

  // Suggestions in the order chosen above the board. Rankings stay private, so they never set the order.
  const all = sortSuggestions(suggestions());
  const sorted = findFilter(all);
  const nodes = sorted.map((book) =>
    state.formOpen && state.editingId === book.id ? formCard : cardFor(book, rankOf.get(book.id) || 0, readers.get(book.id) || 0));
  const shown = new Set(all.map((b) => b.id));
  for (const id of cardCache.keys()) if (!shown.has(id)) cardCache.delete(id);
  if (state.formOpen && !state.editingId) nodes.unshift(formCard);
  else if (state.canWrite && !findQuery) nodes.unshift(addCard());
  placeNodes($("board"), nodes);

  // Read shelf, newest first
  const done = finished();
  $("shelf-section").hidden = done.length === 0;
  $("shelf-count").textContent = String(done.length);
  placeNodes($("shelf"), done.map((b) => (state.formOpen && state.editingId === b.id ? formCard : readTile(b))));

  if (focusKey) document.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  renderPast();
  if (!fromSkeleton) for (const c of containers) animateNodes(c, before, rankOf);
  else if (arriving) arriveIn();
  prevCounts = rankOf;
  firstPaint = false;
  if (sheet.open) renderSheet();
  if (meetingEl.open) renderMeeting();
  if (bookEl.open) renderBookScreen();
  if (rankSheet.open) renderRankSheet();
  for (const fn of afterRender) fn();
  renderedSig = stateSig();
  rememberClub();
  pruneCovers();
}

function renderHeader() {
  renderClubHead();
}

// The bar at the bottom: your slots (three or five) at a glance, and the way into the ranking sheet.
function renderTopbar() {
  const show = state.canWrite && rankable().length > 0;
  $("topbar").hidden = !show;
  document.body.classList.toggle("has-topbar", show);
  // The bar sits over Suggest and Cancel while you fill the form in, so it steps aside.
  document.body.classList.toggle("form-open", state.formOpen);
  if (!show) return;
  const list = myRanking();
  const need = needed();
  // A slot that holds the same book as before stays the same element: redrawing the
  // bar for a change elsewhere must not blink the covers in it.
  const slots = $("topbar-slots");
  const places = topN();
  slots.classList.toggle("five", places === 5);
  const next = Array.from({ length: places }, (_, i) => {
    const book = state.books.find((b) => b.id === list[i]);
    const sig = book ? `${book.id}|${book.cover_url}|${book.title}` : "";
    const kept = slots.children[i];
    if (kept && kept.dataset.sig === sig) return kept;
    const node = el("span", { class: "mini-slot" + (book ? " filled" : ""), "data-sig": sig },
      book ? bookCover(book, "cover cover-mini", `mini-${book.id}`) : null,
      el("span", { class: "mini-num", text: String(i + 1) }));
    return node;
  });
  if (slots.children.length !== places) slots.replaceChildren(...next);
  else next.forEach((node, i) => { if (slots.children[i] !== node) slots.children[i].replaceWith(node); });
  const left = need - list.length;
  $("topbar-sub").textContent = !state.member ? `Rank your ${topCount()} favourites`
    : left > 0 ? `Pick ${left} more` : "Done. Drag to reorder";
}

// A club's first paint: what replaced the placeholders rises in one soft sequence, top to bottom.
// Only what is on screen takes part, and the space was reserved, so nothing moves once it is there.
function arriveIn() {
  const seen = (n) => n.getBoundingClientRect().top < innerHeight;
  const parts = [...$("reading").children, ...$("board").children, $("shelf-section"), $("topbar")]
    .filter((n) => !n.hidden && n.dataset.id !== "form" && seen(n));
  const to = reduceMotion.matches ? "none" : "translateY(10px)";
  parts.forEach((n, i) => {
    n.animate([{ opacity: 0, transform: to }, { opacity: 1, transform: "none" }],
      { duration: reduceMotion.matches ? 200 : 380, delay: Math.min(i, 6) * 55, easing: CALM, fill: "backwards" });
  });
}

// Put nodes in order without detaching the form card, so typing never loses focus.
function placeNodes(container, nodes) {
  const keep = new Set(nodes);
  for (const child of [...container.children]) if (!keep.has(child)) child.remove();
  let cursor = container.firstChild;
  for (const node of nodes) {
    if (node === cursor) cursor = cursor.nextSibling;
    else container.insertBefore(node, cursor);
  }
}

// An empty moment: a line-art icon, a short title, at most one sentence, and the one way forward.
// Drawn on the same 16 grid as ICONS. `action` is { label, onclick, key }.
const EMPTY_ICONS = {
  book: "M3 2.5h7.5A2 2 0 0112.5 4.5v9H5A2 2 0 013 11.5zM3 11.5a2 2 0 012-2h7.5M6 5.5h3.5",
  read: "M3 2.5h7.5A2 2 0 0112.5 4.5v9H5A2 2 0 013 11.5zM3 11.5a2 2 0 012-2h7.5M5.8 6.2l1.4 1.4 2.5-2.8",
  search: "M7 12a5 5 0 100-10 5 5 0 000 10zM10.7 10.7l3 3",
  suggest: "M2.5 13.5v-9a1.5 1.5 0 011.5-1.5h8a1.5 1.5 0 011.5 1.5v6a1.5 1.5 0 01-1.5 1.5H6zM8 5.5v3.5M6.25 7.25h3.5",
  list: "M5 4h8M5 8h8M5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01",
};
function emptyState(icon, title, text, action, settle = false) {
  return el("div", { class: "empty-state" + (settle ? " settled" : "") },
    el("span", { class: "empty-icon" }, svgIcon(EMPTY_ICONS[icon], 30, 1.1)),
    el("p", { class: "empty-title", text: title }),
    text ? el("p", { class: "empty-text", text }) : null,
    action ? el("button", { class: "empty-act", type: "button", "data-key": action.key, onclick: action.onclick, text: action.label }) : null);
}

function addCard() {
  // Already suggested: the card stays, quiet, and says why there is no plus.
  if (suggestionsUsedUp()) {
    const most = maxSuggestions();
    return el("div", { class: "add-card add-card-used", "data-id": "add", "data-key": "add" },
      el("span", { class: "used-title", text: most === 1 ? "One suggestion each" : `${SUGGESTION_WORDS[most]} suggestions each` }),
      el("span", { class: "used-note", text: most === 1 ? "Remove yours to suggest another." : "Remove one of yours to suggest another." }),
    );
  }
  // A club with nothing suggested and nothing being read: a warm invitation in place of the bare dashed card.
  if (!suggestions().length && !current()) {
    const e = emptyState("suggest", "Nothing suggested yet", null, { label: "Suggest a book", key: "add", onclick: () => openForm() }, true);
    e.dataset.id = "add";
    e.classList.add("empty-club");
    return e;
  }
  return el("button", {
    class: "add-card", type: "button", "data-id": "add", "data-key": "add",
    onclick: () => openForm(),
  },
    el("span", { class: "plus", "aria-hidden": "true", text: "+" }),
    el("span", { text: "Suggest a book" }),
  );
}

function animateNodes(container, before, ranks) {
  if (reduceMotion.matches) return;
  // Cards well away from the screen, before and after, have nothing to show: a long
  // list would otherwise start hundreds of animations nobody sees.
  const near = (r) => r.bottom > -innerHeight && r.top < innerHeight * 2;
  [...container.children].forEach((node, i) => {
    const id = node.dataset.id;
    if (id === "form") return;
    const old = before.get(id);
    if (old && !firstPaint && !near(old) && !near(node.getBoundingClientRect())) return;
    if (firstPaint) {
      // Short stagger on first load only.
      node.animate(
        [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }],
        { duration: 260, delay: Math.min(i, 8) * 40, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "backwards" },
      );
    } else if (old) {
      // Slide from the old position to the new one.
      const rect = node.getBoundingClientRect();
      const dx = old.left - rect.left;
      const dy = old.top - rect.top;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        node.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
          { duration: 300, easing: "cubic-bezier(0.77, 0, 0.175, 1)" },
        );
      }
    } else {
      node.animate(
        [{ opacity: 0, transform: "scale(0.97)" }, { opacity: 1, transform: "none" }],
        { duration: 220, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
      );
    }
    // Crossfade the number when a book's count changes.
    const count = node.querySelector(".count");
    if (!firstPaint && count && (prevCounts.get(id) || 0) !== (ranks.get(id) || 0)) {
      count.animate(
        [{ opacity: 0, filter: "blur(2px)", transform: "translateY(3px)" }, { opacity: 1, filter: "blur(0)", transform: "none" }],
        { duration: 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
      );
    }
  });
}

// A redraw rebuilds every card, but the cover keeps its picture: with a scope the
// same cover element is handed back, so nothing blinks while the image loads again.
// The scope says where it sits (one place per book), so it is never used twice.
const coverKeep = new Map();
function pruneCovers() {
  if (coverKeep.size < 60) return;
  for (const [k, n] of coverKeep) if (!n.isConnected) coverKeep.delete(k);
}
// The first covers are fetched ahead, so the top of the list and a sheet opened from it
// already have their pictures. The rest wait for lazy loading: a club with a few hundred
// books would otherwise start hundreds of downloads at once, ahead of the covers on screen.
const WARM_COVERS = 14;
const warmed = new Set();
function warmCovers() {
  const first = [current(), ...sortSuggestions(suggestions()), ...finished()].filter(Boolean);
  for (const b of first.slice(0, WARM_COVERS)) {
    if (!isCoverUrl(b.cover_url) || warmed.has(b.cover_url)) continue;
    warmed.add(b.cover_url);
    const img = new Image();
    img.decoding = "async";
    img.src = b.cover_url;
    img.decode?.().catch(() => {});
  }
}

// A book with no cover picture can use one of five drawn covers (the book's cover_style, 1 to 5), made
// from its title and author.
const COVER_STYLES = 5;
function drawnCover(book, cls) {
  // A long word or a long title gets smaller type (--s, a share of the full size), so it fits the cover
  // instead of breaking mid-word. The sizes themselves scale with the cover's width (see style.css).
  const longest = Math.max(1, ...book.title.split(/\s+/).map((w) => w.length));
  const size = Math.max(0.55, Math.min(1, 8 / longest, 1 - (book.title.length - 12) * 0.0095));
  return el("div", { class: `${cls} drawn drawn-${book.cover_style}`, "aria-hidden": "true" },
    el("div", { class: "drawn-in", style: `--s: ${size.toFixed(2)}` },
      el("span", { class: "drawn-title", text: book.title }),
      book.author ? el("em", { class: "drawn-author", text: book.author }) : null));
}
const hasDrawnCover = (book) => !!book && !isCoverUrl(book.cover_url) && book.cover_style >= 1 && book.cover_style <= COVER_STYLES;
// The cover of a book, from the book itself so a drawn cover can be told too.
const bookCover = (book, cls = "cover", scope = null) => coverNode(book.cover_url, book.title, cls, scope, book);

function coverNode(url, title, cls = "cover", scope = null, book = null) {
  if (hasDrawnCover(book ? { ...book, cover_url: url } : null)) return drawnCover(book, cls);
  const key = scope && isCoverUrl(url) ? `${scope}|${url}|${cls}` : null;
  const kept = key && coverKeep.get(key);
  if (kept) {
    kept.querySelector("img")?.setAttribute("alt", `Cover of ${title}`);
    return kept;
  }
  if (isCoverUrl(url)) {
    // Lazy only for the long lists; the sheets and the bar are already on screen.
    const eager = scope && /^(sheet|mini)-/.test(scope);
    const img = el("img", { src: url, alt: `Cover of ${title}`, decoding: "async", ...(eager ? {} : { loading: "lazy" }) });
    const wrap = el("div", { class: cls + " has-img" }, img);
    // A cover still on its way fades in when it lands, instead of popping.
    if (!eager && !img.complete) {
      wrap.classList.add("cover-wait");
      img.addEventListener("load", () => wrap.classList.remove("cover-wait"), { once: true });
    }
    if (key) coverKeep.set(key, wrap);
    img.addEventListener("error", () => {
      wrap.classList.remove("has-img");
      wrap.replaceChildren(el("span", { text: title }));
    });
    return wrap;
  }
  return el("div", { class: cls, "aria-hidden": "true" }, el("span", { text: title }));
}

// "Author · 320 pages", or whichever of the two the book has.
const pagesText = (n) => (n ? `${n.toLocaleString("en-US")} ${n === 1 ? "page" : "pages"}` : null);
// The club's target page count (Club settings, Rules): pages_min and pages_max, either may be empty. A book outside
// it gets its page count coloured: "near" up to PAGES_FAR pages off, "far" beyond that. It never blocks anything.
const PAGES_FAR = 150;
function pageFit(pages, club = state.club) {
  const n = Number(pages), lo = club?.pages_min ?? null, hi = club?.pages_max ?? null;
  if (!(n > 0) || (lo == null && hi == null)) return null;
  const under = lo != null && n < lo, over = hi != null && n > hi;
  const off = under ? lo - n : over ? n - hi : 0;
  return { side: under ? "under" : over ? "over" : "within", level: !off ? null : off > PAGES_FAR ? "far" : "near" };
}
const pageFitClass = (pages) => { const f = pageFit(pages); return f?.level ? ` pg-${f.level}` : ""; };
const pageRangeText = (club = state.club) => {
  const lo = club?.pages_min, hi = club?.pages_max;
  return lo != null && hi != null ? `${lo} to ${hi}` : hi != null ? `${hi} maximum` : lo != null ? `${lo} minimum` : "";
};
// The page count is one unit: a narrow line breaks at the " · ", never inside "304 pages".
function authorLine(book) {
  const pages = pagesText(book.pages);
  if (!book.author && !pages) return null;
  return el("p", { class: "author" },
    book.author ? el("span", { class: "author-name", text: book.author }) : null,
    book.author && pages ? " " : null,
    book.author && pages ? el("span", { class: "sep", text: "·" }) : null,
    book.author && pages ? " " : null,
    pages ? el("span", { class: "pages" + pageFitClass(book.pages), text: pages }) : null);
}

// "Book 2 of 10 · The Stormlight Archive": which series the book is in, and how many books it has. Hardcover
// is the source; a book with neither a series nor a count says nothing.
const bookNo = (n) => (Number.isInteger(+n) ? String(Math.round(n)) : String(+n));
function seriesText(book) {
  if (!book.series_name) return null;
  const n = book.series_position != null ? Number(book.series_position) : null;
  const of = book.series_books ? Number(book.series_books) : null;
  if (n != null && of && n <= of) return `Book ${bookNo(n)} of ${of} · ${book.series_name}`;
  if (n != null) return `Book ${bookNo(n)} · ${book.series_name}`;
  return of ? `${book.series_name} · ${of} books` : book.series_name;
}
const seriesLine = (book, cls = "series-line") => {
  const text = seriesText(book);
  if (!text) return null;
  // The series name opens the author's page at that series; the rest ("Book 2 of 10 · ") stays plain.
  const at = book.author ? text.indexOf(book.series_name) : -1;
  if (at < 0) return el("p", { class: cls, text });
  const link = el("button", { class: "au-lnk se-lnk", type: "button", "aria-haspopup": "dialog", "aria-label": `${book.series_name}: the series on ${book.author}'s page` },
    el("span", { text: book.series_name }));
  link.addEventListener("click", (e) => { e.stopPropagation(); openAuthorNamed(book.author, book.series_name); });
  return el("p", { class: cls }, text.slice(0, at), link, text.slice(at + book.series_name.length));
};
// The two genres most people tag the book with, as quiet tags.
function genreTags(book, cls = "genres") {
  const list = Array.isArray(book.genres) ? book.genres.filter((g) => typeof g === "string" && g).slice(0, 2) : [];
  return list.length ? el("ul", { class: cls, "aria-label": "Genres" }, ...list.map((g) => el("li", { text: g }))) : null;
}

// Books suggested before series and genres existed get them the first time they are opened:
// the book-extras Edge Function asks Hardcover once and saves the answer on the book. A book with no
// Hardcover page yet also gets that link, so it opens with "View on Hardcover" like the others.
const factsAsked = new Set();
async function ensureFacts(book) {
  if (!book || !factsReady || (book.facts_at && book.hc_url) || !state.canWrite || factsAsked.has(book.id)) return;
  factsAsked.add(book.id);
  const { data } = await db.functions.invoke("book-extras", { body: { book_id: book.id } });
  if (!data?.ok) return;
  const mine = state.books.find((b) => b.id === book.id);
  if (!mine) return;
  if (data.done) return;
  mine.facts_at ||= new Date().toISOString();
  if (data.hc_url) mine.hc_url = data.hc_url;
  if (data.description) mine.description = data.description;
  if (data.pages != null) mine.pages = data.pages;
  if (data.series) Object.assign(mine, { series_name: data.series.name, series_position: data.series.position, series_books: data.series.books });
  if (data.genres?.length) mine.genres = data.genres;
  render();
  if (state.sheetId === book.id) renderSheet();
  if (bookEl.open) renderBookScreen();
}

// "Suggested by Anna", on clubs that show who suggested what. Nothing when the club doesn't.
function suggesterLine(book) {
  const name = state.suggesters.get(book.id);
  return name ? el("p", { class: "suggester", text: `Suggested by ${name}` }) : null;
}

// Cards show the start of the description, clamped to a few lines.
function bookText(book, { pitch = true } = {}) {
  return [
    el("h3", { text: book.title }),
    authorLine(book),
    pitch && book.description ? el("p", { class: "pitch", text: book.description }) : null,
  ];
}

// A card that hasn't changed is the same element on the next redraw, so the browser
// keeps its remembered height (see content-visibility on .board > .book). A new
// element reads as one card high until it is seen, and the page jumps under you
// every time a tap redraws the board. The rank badge is the one part that changes
// on its own, so it is updated in place.
const cardCache = new Map();
function cardFor(book, rank, readCount) {
  const sig = JSON.stringify([book, readCount, state.canWrite, isMine(book), state.suggesters.get(book.id) || null, topN(), state.club?.pages_min ?? null, state.club?.pages_max ?? null]);
  const hit = cardCache.get(book.id);
  if (hit?.sig === sig) {
    syncRank(hit.node, book, rank);
    return hit.node;
  }
  const node = card(book, rank, readCount);
  cardCache.set(book.id, { sig, node });
  return node;
}

function syncRank(node, book, rank) {
  const btn = node.querySelector(".rank-btn");
  if (!btn || Number(btn.dataset.rank || 0) === rank) return;
  btn.dataset.rank = rank || "";
  btn.classList.toggle("ranked", !!rank);
  btn.title = rank ? `Number ${rank} in your ${topWord()}` : `Add to your ${topWord()}`;
  btn.setAttribute("aria-label", rank ? `Number ${rank} in your ${topWord()}: ${book.title}. Open your ${topWord()}.` : `Add ${book.title} to your ${topWord()}`);
  btn.querySelector(".count").textContent = rank ? String(rank) : "+";
}

function card(book, rank, readCount) {
  // The whole card opens the details sheet. The rank button sits
  // above that layer, so tapping it never opens the sheet.
  const openBtn = el("button", {
    class: "card-open", type: "button", "data-key": `open-${book.id}`,
    "aria-label": `Open ${book.title}`, "aria-haspopup": "dialog",
    onclick: () => openSheet(book.id),
  });

  // Your own suggestion has no add button: a quiet tag sits where it would be.
  const rankBtn = state.canWrite && isMine(book)
    ? el("span", { class: "own-tag", title: "Your suggestion" }, "Yours")
    : state.canWrite
    ? el("button", {
        class: "rank-btn" + (rank ? " ranked" : ""),
        type: "button",
        "data-key": `rank-${book.id}`,
        "data-rank": rank || "",
        "aria-label": rank ? `Number ${rank} in your ${topWord()}: ${book.title}. Open your ${topWord()}.` : `Add ${book.title} to your ${topWord()}`,
        title: rank ? `Number ${rank} in your ${topWord()}` : `Add to your ${topWord()}`,
        // Reads the badge as it is now: the card outlives the rank it was drawn with.
        onclick: (e) => (e.currentTarget.dataset.rank ? openRankSheet() : addToRanking(book.id)),
      }, el("span", { class: "count", text: rank ? String(rank) : "+" }))
    : null;

  const node = el("article", { class: "book" + (readCount > 0 ? " has-readers" : "") + (book.title.length > 22 ? " long-title" : ""), "data-id": book.id },
    openBtn,
    coverWithReaders(book, readCount, "cover", null, "card"),
    el("div", { class: "book-body" },
      el("h3", { class: "fit-title", text: book.title }),
      authorLine(book),
      suggesterLine(book),
      // The suggester's pitch says why to pick it, so it stands in for the blurb while the book is a suggestion.
      book.pitch ? pitchNote(book) : book.description ? el("p", { class: "pitch", text: book.description }) : null,
      genreTags(book, "genres card-genres"),
    ),
    rankBtn,
    swipeMark(),
  );
  cardGestures(node, book);
  return node;
}

// Why the suggester thinks the club should read it. Shown only while the book is a suggestion.
const pitchNote = (book) => el("div", { class: "pitch-note" }, el("span", { class: "pitch-label", text: "Pitch" }), el("p", { class: "pitch-text", text: book.pitch }));

const readByText = (n) => `Read by ${n} ${n === 1 ? "person" : "people"}`;

// "Read by" sits on the cover, which never changes size, so it can appear and
// disappear without moving anything around it.
function coverWithReaders(book, readCount, cls, reveal = null, scope = null) {
  const rise = reveal ? " " + reveal : "";
  return el("div", { class: "cover-wrap" },
    bookCover(book, cls, scope && `${scope}-${book.id}`),
    ...(readCount > 0
      ? [
          // A blurred copy of the cover, not backdrop-filter: a backdrop blur drops out
          // while anything around it fades (flipping between books), then pops back.
          el("span", { class: "read-fade" + rise, "aria-hidden": "true" }, bookCover(book, cls, scope && `${scope}-fade-${book.id}`)),
          el("span", { class: "read-band" + rise, title: readByText(readCount) }, bookIcon(12), el("span", { text: `Read by ${readCount}` })),
        ]
      : []),
  );
}

const SVG_NS = "http://www.w3.org/2000/svg";
function bookIcon(size = 17) {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  for (const d of ["M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z", "M4 20.5A2.5 2.5 0 0 0 6.5 23H20", "M9 10.5l2 2 4-4"]) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

/* ---------- details sheet ---------- */

// Opening a sheet moves focus into it, for keyboard users. After a tap that
// would only draw a focus ring on something the person never selected:
// iPhone Safari treats focus from a script as keyboard focus, so the handle at
// the top of every sheet looked selected. These two helpers move focus only
// when the last thing the person did was press a key.
let lastInputWasKey = false;
addEventListener("keydown", () => { lastInputWasKey = true; }, true);
addEventListener("pointerdown", () => { lastInputWasKey = false; }, true);
const focusForKeyboard = (node) => { if (lastInputWasKey) node?.focus({ preventScroll: true }); };

// The on-screen keyboard on phones. Android Chrome and iPhone Safari both leave
// the page's layout size alone and let the keyboard cover the bottom of it, so a
// sheet sitting at the bottom, a full-screen page or a centred dialog ends up with
// its input under the keys. While a text field has focus and the keyboard is up, we
// hand the CSS the part of the screen that is still visible (--vvt: where it starts,
// --kb: how much is covered) and it fits the open dialog into that; then the field
// is scrolled into view inside whatever scrolls it.
const kbRoot = document.documentElement;
const kbView = window.visualViewport;
const EDITABLE = 'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="button"]):not([type="submit"]), textarea, [contenteditable=""], [contenteditable="true"]';
let kbBase = innerHeight; // the window's height with no keyboard up
function syncKeyboard() {
  if (!kbView) return;
  const field = document.activeElement?.matches?.(EDITABLE) ? document.activeElement : null;
  if (!field) { kbBase = Math.max(innerHeight, kbView.height); }
  // A pinch zoom also shrinks the visual viewport, so it only counts at normal scale.
  const covered = field && kbView.scale < 1.05 && kbBase - kbView.height > 120;
  kbRoot.classList.toggle("kb-open", !!covered);
  kbRoot.style.setProperty("--vvt", covered ? `${Math.round(kbView.offsetTop)}px` : "0px");
  kbRoot.style.setProperty("--kb", covered ? `${Math.max(0, Math.round(innerHeight - kbView.height - kbView.offsetTop))}px` : "0px");
  return covered ? field : null;
}
let kbScrollTimer = 0;
function keepFieldInView(delay = 0) {
  clearTimeout(kbScrollTimer);
  kbScrollTimer = setTimeout(() => {
    const field = syncKeyboard();
    if (field) liftField(field);
  }, delay);
}
// Glides the field, with its label, to just under the top of what the keyboard leaves visible,
// so the keys never cover what is being typed or what comes next. Whatever scrolls (the page,
// a sheet, a full screen) is scrolled; the CSS below adds the room it needs to get that far.
function liftField(field) {
  const group = field.closest("label, .fb-note-wrap, .form-card") || field;
  let sc = field.parentElement;
  while (sc && sc !== document.body && sc !== kbRoot) {
    const o = getComputedStyle(sc).overflowY;
    if ((o === "auto" || o === "scroll") && sc.scrollHeight > sc.clientHeight + 1) break;
    sc = sc.parentElement;
  }
  const page = !sc || sc === document.body || sc === kbRoot;
  const top = page ? (kbView?.offsetTop || 0) + 84 : sc.getBoundingClientRect().top + 14;
  const delta = group.getBoundingClientRect().top - top;
  if (Math.abs(delta) < 4) return;
  (page ? window : sc).scrollBy({ top: delta, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
}
if (kbView) {
  kbView.addEventListener("resize", () => keepFieldInView(0));
  kbView.addEventListener("scroll", syncKeyboard);
  addEventListener("orientationchange", () => { kbBase = 0; setTimeout(syncKeyboard, 400); });
  // The keyboard slides up over about 300 ms after focus; look again once it is there.
  document.addEventListener("focusin", (e) => { if (e.target.matches?.(EDITABLE)) { syncKeyboard(); keepFieldInView(350); } });
  document.addEventListener("focusout", () => setTimeout(syncKeyboard, 0));
}

// A bottom sheet on phones and a centred panel on larger screens: the book
// details, your top 3 and the organiser results all use it. Swipe down, tap
// outside, press Escape or the handle to close.
function bottomSheet(dialog, gripId, closeId, onClosed, onClosing, canClose) {
  let closeTimer;
  dialog.tabIndex = -1; // so focus can rest on the sheet itself (see show)
  const api = {
    get open() { return dialog.open; },
    show() {
      clearTimeout(closeTimer);
      dialog.classList.remove("closing");
      dialog.style.removeProperty("transform");
      if (!dialog.open) {
        dialog.showModal();
        // showModal() focuses the first control, which is the handle at the top.
        // After a tap, park focus on the sheet itself so nothing looks selected.
        if (!lastInputWasKey) dialog.focus({ preventScroll: true });
      }
    },
    close() {
      if (!dialog.open || dialog.classList.contains("closing")) return;
      if (canClose && !canClose()) return; // asked first: unsaved changes
      onClosing?.();
      dialog.classList.add("closing");
      dialog.style.removeProperty("transform");
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        dialog.close();
        // Keep `closing` on until the next show(): removing it here makes the
        // backdrop and sheet transition back in while the closed dialog is still
        // held in the top layer (overlay/display allow-discrete).
        onClosed?.();
      }, reduceMotion.matches ? 0 : 220);
    },
  };
  dialog.addEventListener("cancel", (e) => { e.preventDefault(); api.close(); });
  dialog.addEventListener("click", (e) => {
    // A click on the backdrop lands on the dialog itself, outside its box.
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) api.close();
  });
  byId(closeId).addEventListener("click", () => api.close());
  // Drag the sheet down to close it. A quick flick is enough. The grip always
  // takes the finger; on a phone so does the rest of the sheet whenever its
  // content is already at the top, so you never have to aim for the handle.
  const isPhone = () => matchMedia("(max-width: 719px)").matches;
  let start = null;
  const grab = (y) => {
    start = { y, t: performance.now() };
    dialog.classList.add("dragging");
  };
  const follow = (y) => {
    const dy = y - start.y;
    // Past the top it moves less the further you pull, instead of stopping dead.
    dialog.style.transform = `translateY(${dy >= 0 ? dy : -Math.sqrt(-dy) * 2}px)`;
  };
  const release = (y, cancelled) => {
    if (!start) return;
    const dy = y - start.y;
    const velocity = Math.abs(dy) / Math.max(1, performance.now() - start.t);
    start = null;
    dialog.classList.remove("dragging");
    if (!cancelled && (dy > 120 || (dy > 10 && velocity > 0.11))) api.close();
    // A flick that was held back (or too small) puts the sheet back.
    if (dialog.open && !dialog.classList.contains("closing")) dialog.style.removeProperty("transform");
  };
  const grip = byId(gripId);
  grip.addEventListener("pointerdown", (e) => {
    if (!isPhone() || e.target.closest("button, .sheet-more")) return;
    grab(e.clientY);
    grip.setPointerCapture(e.pointerId);
  });
  grip.addEventListener("pointermove", (e) => { if (start) follow(e.clientY); });
  grip.addEventListener("pointerup", (e) => release(e.clientY, false));
  grip.addEventListener("pointercancel", (e) => release(e.clientY, true));

  // Anywhere else on the sheet, with touch events: the browser would otherwise
  // take a downward pan for scrolling the page behind. Once the finger has
  // clearly gone down while the sheet's own content sits at its top, the sheet
  // claims the gesture (preventDefault) and follows it; sideways swipes,
  // scrolling the content and controls that drag (sliders, reorder handles) are left alone.
  let touch = null; // { id, x, y, claimed }
  const takesOwnDrag = (target) => {
    for (let n = target; n && n !== dialog; n = n.parentElement) {
      if (n === grip || n.matches("input, textarea, select, .hold")) return true;
      const cs = getComputedStyle(n);
      if (cs.touchAction === "none") return true;
      // Content that is scrolled down scrolls back up first.
      if (/(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1 && n.scrollTop > 0) return true;
    }
    return false;
  };
  dialog.addEventListener("touchstart", (e) => {
    touch = null;
    if (e.touches.length !== 1 || !isPhone() || dialog.classList.contains("closing") || takesOwnDrag(e.target)) return;
    const t = e.touches[0];
    touch = { id: t.identifier, x: t.clientX, y: t.clientY, claimed: false };
  }, { passive: true });
  dialog.addEventListener("touchmove", (e) => {
    if (!touch) return;
    const t = [...e.touches].find((x) => x.identifier === touch.id);
    if (!t) return;
    if (!touch.claimed) {
      const dx = t.clientX - touch.x, dy = t.clientY - touch.y;
      if (Math.hypot(dx, dy) < 8) return;
      // Up or sideways: not ours. The content scrolls, or the sheet's own swipe takes it.
      if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) { touch = null; return; }
      touch.claimed = true;
      grab(t.clientY);
    }
    if (e.cancelable) e.preventDefault();
    follow(t.clientY);
  }, { passive: false });
  const touchEnd = (e) => {
    if (!touch) return;
    const t = [...e.changedTouches].find((x) => x.identifier === touch.id);
    if (!t) return;
    const claimed = touch.claimed;
    touch = null;
    if (claimed) release(t.clientY, e.type === "touchcancel");
  };
  dialog.addEventListener("touchend", touchEnd);
  dialog.addEventListener("touchcancel", touchEnd);
  return api;
}

const sheet = bottomSheet(byId("sheet"), "sheet-grip", "sheet-close", () => {
  const id = state.sheetId;
  // Closing the rating prompt without rating counts as "Later": it stays away until the next visit.
  if (state.sheetPrompt && id && !state.myRatings.has(id)) rememberLater(id);
  state.sheetId = null;
  state.cardBook = null;
  state.sheetPrompt = false;
  stopFinishHold();
  sheetMenuOpen = false;
  setSheetMore(null);
  finishDone = false;
  state.meetView = null;
  // Back to the control that opened the card, or to the card of the book it had flipped to.
  const back = cardReturn && cardReturn.id === id ? cardReturn.key : `open-${id || ""}`;
  cardReturn = null;
  document.querySelector(`[data-key="${CSS.escape(back || "")}"]`)?.focus({ preventScroll: true });
});
const sheetEl = byId("sheet");
// Which control opened the card (and for which book), so closing it hands the focus back there.
let cardReturn = null;

// The corner "⋯" lives in the sheet's header, not in the content. The content
// slides when you flip between books, and a transformed parent would carry the
// button along with it. Here it stays put beside the close button.
const sheetMoreSlot = el("div", { class: "sheet-more-slot" });
byId("sheet-grip").append(sheetMoreSlot);
const setSheetMore = (node) => sheetMoreSlot.replaceChildren(...(node ? [node] : []));

// solo: opened from the Top 3 screen, where the arrows between suggestions would follow the
// board's order instead of the list the person tapped in.
function openSheet(id, { prompt = false, solo = false, rate = false } = {}) {
  // The book being read has a screen of its own, not a sheet. So has a read book, except to
  // rate it: the screen opens the sheet for that, and the "just finished" prompt comes as a sheet.
  const opened = state.books.find((b) => b.id === id);
  if (opened?.status === "reading") { openBookScreen(); return; }
  if (opened?.status === "read" && !prompt && !rate) { openLookback(opened); return; }
  cardReturn = { key: document.activeElement?.dataset?.key || null, id };
  state.sheetId = id;
  state.sheetSolo = solo;
  state.cardBook = null;
  state.meetView = null;
  state.sheetPrompt = prompt;
  sheetMenuOpen = false;
  revealPending = null;
  readersReveal = "rise";
  sheetEl.style.removeProperty("--browse-h");
  renderSheet();
  sheet.show();
  fitBrowseHeight();
  fitAbout();
  focusForKeyboard(sheetEl.querySelector('[data-key="sheet-rank"], [data-key="rate-stars"], [data-key="finish-hold"]'));
  ensureFacts(state.books.find((b) => b.id === id));
}
const closeSheet = () => sheet.close();

// The same card for a book that is not one of this club's: a row of your To be read list, or
// your top rated book on Profile. It has the cover, the facts and the description, and one
// button: on or off your TBR.
function openBookCard(book) {
  // A card opened from an author's page must sit above it: one already open below it is put away first.
  if (authorEl.open && sheetEl.open) sheetEl.close();
  cardReturn = { key: document.activeElement?.dataset?.key || null, id: null };
  state.cardBook = book;
  state.sheetId = null;
  state.meetView = null;
  state.sheetPrompt = false;
  sheetMenuOpen = false;
  revealPending = null;
  readersReveal = "rise";
  sheetEl.style.removeProperty("--browse-h");
  renderSheet();
  sheet.show();
  fitAbout();
  sheetEl.querySelector('[data-key="sheet-tbr"]')?.focus({ preventScroll: true });
}

function renderBookCard(book) {
  browseNav.hidden = true;
  sheetEl.classList.remove("browsing");
  setSheetMore(null);
  const focusKey = sheetEl.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;
  const pages = pagesText(book.pages);
  byId("sheet-body").replaceChildren(...[
    el("div", { class: "sheet-head" },
      bookCover(book, "cover cover-lg sheet-cover"),
      el("div", { class: "sheet-meta" },
        el("h2", { id: "sheet-title", class: "fit-title", text: book.title }),
        book.author ? el("p", { class: "author" }, authorLink(book.author)) : null,
        pages ? el("p", { class: "pages-line" + pageFitClass(book.pages), text: pages }) : null,
        extra(hardcoverNode(book, "more")),
      ),
    ),
    aboutBook(book, { lines: 4 }),
    state.account ? el("div", { class: "sheet-actions" }, tbrButton(book)) : null,
  ].filter(Boolean));
  fitAbout();
  if (focusKey) sheetEl.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

// The "Read by" band rises onto the sheet's cover as a second beat after the
// sheet itself. The sheet re-renders on every change (a live update can land
// mid-rise), so only the next render's band gets the animation; later renders
// draw it settled instead of replaying it.
let readersReveal = null;
function takeReadersReveal() {
  const r = readersReveal;
  readersReveal = null;
  return r;
}

function renderSheet() {
  // A live update mid-hold would redraw the Finished it button and drop the hold.
  if (state.cardBook) { renderBookCard(state.cardBook); return; }
  if (!state.sheetId || rateDragging || finishTimer || finishDone) return;
  // A live update mustn't wipe what someone is typing into a meeting or quote.
  if (state.meetView?.typing) return;
  const book = state.books.find((b) => b.id === state.sheetId);
  if (!book) { if (sheet.open) closeSheet(); return; }
  syncBrowse(book);
  if (book.status === "read") { renderReadSheet(book); return; }
  if (book.status === "reading") { setSheetMore(null); renderReadingSheet(book); return; }

  const { rankOf, readers, iRead } = tallies();
  const rank = rankOf.get(book.id) || 0;
  const readCount = readers.get(book.id) || 0;
  const iHaveRead = iRead.has(book.id);
  const focusKey = sheetEl.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;

  // Your private status, as matching buttons: filled with a check when on,
  // outlined when off. "I've read it" toggles. The top 3 button leads to the
  // Top 3 screen, where the list is arranged and books are taken out.
  const actions = book.status === "past" ? pastActions(book, suggestionsUsedUp()) : state.canWrite
    ? el("div", { class: "sheet-actions" },
        isMine(book) ? el("div", { class: "sheet-btn sheet-own" }, "Your suggestion") : el("button", {
          class: "sheet-btn sheet-star" + (rank ? " on" : ""), type: "button", "data-key": "sheet-rank",
          "aria-label": rank ? `Number ${rank} in your ${topWord()}. Open your ${topWord()}.` : `Add ${book.title} to your ${topWord()}`,
          onclick: () => goToTop3(book),
        }, rank ? checkIcon() : svgIcon(ICONS.plus, 16, 1.8), el("span", { text: rank ? `Your #${rank}` : `Add to ${topWord()}` }), rank ? chevronIcon() : null),
        el("button", {
          class: "sheet-btn sheet-read", type: "button", "data-key": "sheet-read",
          "aria-pressed": String(iHaveRead),
          onclick: () => toggleMark(book.id, iHaveRead),
        }, iHaveRead ? checkIcon() : bookIcon(18), el("span", { text: iHaveRead ? "You've read it" : "I've read it" })),
        state.account ? tbrButton(book) : null,
      )
    : null;

  // Edit and Remove are rare, so they wait behind the corner menu: your own
  // suggestion, or any for a moderator. Remove is one tap: the Undo toast is the safety net.
  const more = canEdit(book) && book.status !== "past"
    ? moreMenu([
        { key: "sheet-edit", label: "Edit", onclick: () => { const b = book; sheetMenuOpen = false; closeSheet(); const club = state.club; setTimeout(() => { if (state.club === club) openForm(b); }, reduceMotion.matches ? 0 : 230); } },
        { key: "sheet-remove", label: "Remove", danger: true,
          onclick: () => { const b = book; sheetMenuOpen = false; closeSheet(); removeBook(b); } },
      ])
    : null;

  // The page count is the one neutral fact the book has; "Read by" is already on the cover.
  const pages = pagesText(book.pages);

  // replaceChildren would print a null child as the word "null", so drop empty parts first.
  setSheetMore(more);
  byId("sheet-body").replaceChildren(...[
    el("div", { class: "sheet-head" },
      holdCover(coverWithReaders(book, readCount, "cover cover-lg sheet-cover", takeReadersReveal()), book),
      el("div", { class: "sheet-meta" },
        el("h2", { id: "sheet-title", class: "fit-title", text: book.title }),
        book.author ? el("p", { class: "author" }, authorLink(book.author)) : null,
        pages ? el("p", { class: "pages-line" + pageFitClass(book.pages), text: pages }) : null,
        seriesLine(book),
        extra(genreTags(book)),
        extra(suggesterLine(book)),
        extra(hardcoverNode(book, "more")),
      ),
    ),
    book.pitch && book.status === "suggested"
      ? el("section", { class: "sheet-pitch", "aria-label": "Pitch" }, el("h3", { text: "Pitch" }), el("p", { text: book.pitch }))
      : null,
    aboutBook(book, { lines: 4 }),
    actions,
  ].filter(Boolean));
  fitAbout();
  if (focusKey) sheetEl.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

// The description, from Hardcover or typed in. A long one opens
// with "Show more"; the choice holds while the sheet re-renders.
let aboutOpenFor = null;
// On a phone the read sheet is about rating, so its About the book is left out.
function readAbout(book) {
  const about = aboutBook(book);
  about?.classList.add("read-about");
  return about;
}

// With `lines`, the clamp is measured instead of guessed from the text's length:
// fitAbout() hides "Show more" when the text already fits.
function aboutBook(book, { lines = 0 } = {}) {
  if (!book.description) return null;
  const long = lines ? true : book.description.length > 420;
  const key = book.id ?? book.title;
  const open = !long || aboutOpenFor === key;
  return el("section", { class: "sheet-about" + (open ? "" : " clamped") + (lines ? ` lines-${lines}` : ""), "aria-labelledby": "about-title" },
    el("h3", { id: "about-title", text: "About the book" }),
    el("p", { text: book.description }),
    long ? el("button", { class: "more-toggle", type: "button", "data-key": "about-more", "aria-expanded": String(open),
      onclick: () => {
        aboutOpenFor = open ? null : key;
        // Grow or shrink in place: the sheet's edge glides instead of jumping.
        const from = sheetEl.offsetHeight;
        // Flipping between books, the sheet keeps its set height; it only grows when this text needs more room.
        const fixed = parseFloat(sheetEl.style.getPropertyValue("--browse-h"));
        if (fixed) sheetEl.style.removeProperty("--browse-h");
        renderSheet();
        // Opening grows it if needed; closing returns it to the height every book shares.
        if (fixed) sheetEl.style.setProperty("--browse-h", open ? `${sheetEl.dataset.baseH}px` : `${Math.max(fixed, sheetEl.offsetHeight)}px`);
        const to = sheetEl.offsetHeight;
        if (!reduceMotion.matches && Math.abs(to - from) > 1) {
          sheetEl.animate({ height: [`${from}px`, `${to}px`] }, { duration: 220, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
        }
      } }, open ? "Show less" : "Show more") : null,
  );
}

// While you flip between suggestions on a phone the sheet keeps one height, the tallest of them,
// and the buttons sit at its bottom. Then the arrows at the top stay where the thumb is, instead
// of moving with each book's amount of text. (Desktop has room to let the height follow the
// book; there the top edge is fixed instead, see style.css.) Measured by drawing every book once,
// right after the sheet is shown and before anything is painted.
function fitBrowseHeight() {
  if (browseNav.hidden) return;
  const keep = state.sheetId;
  let tallest = 0;
  for (const id of browseOrder()) {
    state.sheetId = id;
    renderSheet();
    tallest = Math.max(tallest, sheetEl.offsetHeight);
  }
  state.sheetId = keep;
  readersReveal = "rise";
  renderSheet();
  sheetEl.dataset.baseH = tallest;
  sheetEl.style.setProperty("--browse-h", `${tallest}px`);
}

/* Titles that give way before they are cut. A title wraps to its lines (2 on a card, 3 on the
   sheet); if it needs more, its text shrinks, a little at a time, until it fits, and only past a
   floor does it end in an ellipsis. Only measurable while laid out: a card far down a long list
   is skipped by content-visibility until it nears the screen, so it is fitted then. */
const titleSeen = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) fitTitle(e.target);
});
function fitTitle(h) {
  if (!h.clientWidth) return false; // not laid out yet
  if (h.dataset.fitW === String(h.clientWidth) && h.dataset.fitT === h.textContent) return true;
  h.style.removeProperty("font-size");
  h.style.removeProperty("--title-lines");
  const max = parseFloat(getComputedStyle(h).fontSize);
  const fits = () => h.scrollHeight <= h.clientHeight + 1;
  // Shrink first: the usual number of lines, down to 80% of the size. Only if that isn't enough does
  // it take one more line, at 80% or smaller. A title that still doesn't fit at the floor (72%, never
  // under 14px) ends in an ellipsis on a card and runs on in full in the sheet.
  const lines = h.closest("#sheet") ? [3, 4] : [2, 3];
  const floor = Math.max(14, max * 0.72);
  const levels = [{ n: lines[0], hi: max, lo: max * 0.8 }, { n: lines[1], hi: max * 0.8, lo: floor }];
  let done = false;
  for (const { n, hi, lo } of levels) {
    h.style.setProperty("--title-lines", String(n));
    h.style.fontSize = `${hi}px`;
    if (fits()) { done = true; break; }
    h.style.fontSize = `${lo}px`;
    if (!fits()) continue;
    let a = lo, b = hi; // a fits, b doesn't: the biggest size that fits sits between
    for (let i = 0; i < 5; i++) {
      const mid = (a + b) / 2;
      h.style.fontSize = `${mid}px`;
      if (fits()) a = mid; else b = mid;
    }
    h.style.fontSize = `${Math.floor(a * 4) / 4}px`;
    done = true;
    break;
  }
  if (!done) {
    // The floor. A card ends in an ellipsis; the sheet has room, so it shows the whole title.
    h.style.fontSize = `${floor}px`;
    if (h.closest("#sheet")) h.style.setProperty("--title-lines", "99");
  }
  if (h.style.fontSize === `${max}px`) h.style.removeProperty("font-size");
  h.dataset.fitW = String(h.clientWidth);
  h.dataset.fitT = h.textContent;
  return true;
}
function fitTitles(root = document) {
  for (const h of root.querySelectorAll(".fit-title")) {
    if (!fitTitle(h)) titleSeen.observe(h);
  }
  for (const n of root.querySelectorAll(".board > .book .author-name")) fitAuthor(n);
  for (const g of root.querySelectorAll(".board > .book .card-genres")) fitGenres(g);
}

/* An author's name on a card stays on one line, so the card keeps its height: its text shrinks, down to
   11px, until the whole name shows, and only a name longer than that ends in an ellipsis. The page count
   beside it keeps its size. The full name is always on the book's own screen. */
function fitAuthor(n) {
  const row = n.parentNode;
  if (!row.clientWidth) return;
  const key = `${row.parentNode.clientWidth}|${n.textContent}`;
  if (n.dataset.fit === key) return;
  n.style.removeProperty("font-size");
  // Below the round button (title on two lines) the row may use its column too; beside it, it can't.
  row.style.marginRight = "0";
  const below = row.getBoundingClientRect().top - row.closest(".book").getBoundingClientRect().top >= 48;
  row.style.marginRight = below ? "-44px" : "";
  // Measured with the name at its full width (no flex shrinking, plus 1px for rounding): it fits when the row doesn't overflow.
  n.style.flex = "none";
  n.style.paddingRight = "1px";
  const fits = () => row.scrollWidth <= row.clientWidth;
  const max = parseFloat(getComputedStyle(n).fontSize);
  const floor = Math.min(max, 11.5);
  if (!fits()) {
    let a = floor, b = max; // a is the smallest allowed, b doesn't fit
    n.style.fontSize = `${a}px`;
    if (fits()) {
      for (let i = 0; i < 5; i++) {
        const mid = (a + b) / 2;
        n.style.fontSize = `${mid}px`;
        if (fits()) a = mid; else b = mid;
      }
      n.style.fontSize = `${Math.floor(a * 4) / 4}px`;
    }
  }
  n.style.removeProperty("flex"); // back to shrinking, so a name past the floor ends in an ellipsis
  n.dataset.fit = key;
}

/* The row of genres on a card is one line: the second one shows when both fit whole beside each other,
   and a single genre that is too long ends in an ellipsis. */
function fitGenres(ul) {
  if (!ul.clientWidth) return;
  const items = [...ul.children];
  if (items.length < 2) return;
  items[1].hidden = false;
  items[1].hidden = ul.scrollWidth > ul.clientWidth;
}
afterRender.push(() => fitTitles($("board")));
// A narrower or wider card changes what fits; the title font arriving changes it too.
let titleResize = 0;
addEventListener("resize", () => { cancelAnimationFrame(titleResize); titleResize = requestAnimationFrame(() => fitTitles()); });
document.fonts?.ready.then(() => fitTitles());

// Beside the cover go the title, author, pages and series, then genres, who suggested it and the links. The text next
// to a cover never runs past the cover's bottom edge: when those last parts (marked with `extra`) make it taller than
// the cover, they move to a row under it. If the lines that stay are still too tall (a long title and a long series
// name), the series name gives up its second line.
const extra = (node) => { if (node) node.dataset.extra = "1"; return node; };

function fitSheetMeta() {
  const over = (head) => {
    const cover = head.querySelector(".sheet-cover"), meta = head.querySelector(".sheet-meta");
    return !!cover && !!meta && meta.getBoundingClientRect().height > cover.getBoundingClientRect().height + 1;
  };
  for (const head of sheetEl.querySelectorAll(".sheet-head")) {
    head.classList.remove("tight");
    if (!over(head)) continue;
    const meta = head.querySelector(".sheet-meta");
    const parts = [...meta.querySelectorAll(":scope > [data-extra]")];
    parts.forEach((p) => p.remove());
    // Fill the space beside the cover first; only what no longer fits goes below it.
    let fits = true; const rest = [];
    for (const p of parts) {
      if (fits) { meta.append(p); if (over(head)) { p.remove(); fits = false; } }
      if (!fits) rest.push(p);
    }
    if (rest.length) {
      const row = el("div", { class: "sheet-extras" });
      row.append(...rest);
      head.after(row);
    }
    if (over(head)) head.classList.add("tight");
  }
}

// A clamped description that already fits needs no "Show more". Only measurable
// once the sheet is on screen.
function fitAbout() {
  if (!sheet.open) return;
  fitTitles(sheetEl);
  fitSheetMeta();
  const about = sheetEl.querySelector(".sheet-about.clamped[class*='lines-']");
  const p = about?.querySelector("p");
  if (!p) return;
  const fits = p.scrollHeight <= p.clientHeight + 1;
  about.querySelector(".more-toggle").hidden = fits;
}

/* ---------- flipping between suggestions in the sheet ---------- */

// Comparing two suggestions shouldn't mean closing the sheet and finding the
// next card. Arrows, ← → and a sideways swipe step through them in the
// board's own order; the sheet stays put and only its content moves.
const BROWSE_EASE = "cubic-bezier(0.33, 0, 0.2, 1)";
const browseBtn = (dir) => {
  const icon = chevronIcon();
  icon.setAttribute("class", "browse-icon" + (dir < 0 ? " back" : ""));
  return el("button", {
    class: "browse-btn", type: "button", "data-key": dir < 0 ? "browse-prev" : "browse-next",
    "aria-label": dir < 0 ? "Previous suggestion" : "Next suggestion",
    onclick: () => browseTo(dir),
  }, icon);
};
const browsePrev = browseBtn(-1);
const browseNext = browseBtn(1);
const browseCount = el("span", { class: "browse-count", "aria-live": "polite" });
const browseNav = el("div", { class: "browse", hidden: true }, browsePrev, browseCount, browseNext);
byId("sheet-grip").prepend(browseNav);

// The board's order as drawn, so the sheet follows whatever order the cards are in.
function boardOrder() {
  const open = new Set(suggestions().map((b) => b.id));
  return [...$("board").children].map((n) => n.dataset.id).filter((id) => open.has(id));
}

// What the sheet flips through: the suggestions in the board's order, or the past suggestions in the grid's.
function browseOrder() {
  const book = state.books.find((b) => b.id === state.sheetId);
  return book?.status === "past" ? pastSuggestions().map((b) => b.id) : boardOrder();
}

function syncBrowse(book) {
  const order = (book.status === "suggested" || book.status === "past") && !state.sheetSolo ? browseOrder() : [];
  const i = order.indexOf(book.id);
  browseNav.hidden = i < 0 || order.length < 2;
  sheetEl.classList.toggle("browsing", !browseNav.hidden);
  if (browseNav.hidden) return;
  browseCount.textContent = `${i + 1} of ${order.length}`;
  browsePrev.disabled = i === 0;
  browseNext.disabled = i === order.length - 1;
}

const canBrowse = () => sheet.open && !sheetEl.classList.contains("closing") && !browseNav.hidden;

// Swaps what the sheet shows and moves between the two: the old content leaves
// as a copy on top, the new one comes in, and the sheet grows or shrinks to
// fit. dir 1 moves forward (the content goes left), -1 back (it goes right).
// fromX: where the content already is, when a swipe hands over mid-drag.
// Returns false, and shows nothing moving, when the change drew nothing new.
function slideSheetContent(dir, change, fromX = 0) {
  const body = byId("sheet-body");
  // Stop anything still moving, so quick presses never stack.
  sheetEl.querySelector(".browse-ghost")?.remove();
  sheetResize?.cancel();
  if (!sheet.open || sheetEl.classList.contains("closing")) { change(); return true; }
  for (const a of [...body.getAnimations(), ...sheetEl.getAnimations()]) a.cancel();
  const fromH = sheetEl.offsetHeight;
  const first = body.firstElementChild;

  // The old content stays on top as a copy and leaves while the new one comes in.
  let ghost = null;
  if (!reduceMotion.matches) {
    ghost = body.cloneNode(true);
    ghost.removeAttribute("id");
    for (const n of ghost.querySelectorAll("[id]")) n.removeAttribute("id");
    ghost.classList.add("browse-ghost");
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    // Held where it was, like the content that replaces it, so only the sheet's edge moves: pinned to the
    // bottom, or to the top when flipping on desktop, where the sheet hangs from a fixed top edge.
    Object.assign(ghost.style, { width: `${body.offsetWidth}px`, height: `${body.offsetHeight}px` });
    if (hangsFromTop()) ghost.style.top = `${body.offsetTop}px`;
    else ghost.style.bottom = "0";
    sheetEl.append(ghost);
    ghost.scrollTop = body.scrollTop;
  }

  change();
  if (body.firstElementChild === first) { ghost?.remove(); return false; }
  body.scrollTop = 0;

  if (reduceMotion.matches) {
    body.animate({ opacity: [0, 1] }, { duration: 150, easing: "ease" });
    return true;
  }
  const toH = sheetEl.offsetHeight;
  const timing = { duration: 360, easing: BROWSE_EASE };
  const shift = 28 * dir;
  // The old view is mostly gone before the new one is mostly there, so two
  // full sheets never sit on top of each other for long.
  ghost.animate([
    { transform: `translateX(${fromX}px)`, opacity: 1 },
    { opacity: 0, offset: 0.7 },
    { transform: `translateX(${fromX - shift}px)`, opacity: 0 },
  ], { duration: 300, easing: BROWSE_EASE, fill: "forwards" }).finished.then(() => ghost.remove(), () => {});
  body.animate([
    { transform: `translateX(${fromX + shift}px)`, opacity: 0 },
    { opacity: 0, offset: 0.12 },
    { transform: "none", opacity: 1 },
  ], { ...timing, delay: 60, fill: "backwards" });
  if (Math.abs(toH - fromH) > 1) glideSheetEdge(fromH, toH, timing);
  return true;
}

// The sheet's edge glides to the new height while the content stays where it
// will end up, pinned to the bottom: the buttons never move, and the header
// rides the edge. Without this the new content hangs from the top of a box
// that is still the old size, so everything below the title (the buttons
// above all) starts off in the wrong place and slides in.
const phoneSheet = matchMedia("(max-width: 719px)");
// Flipping between suggestions on desktop: the top edge stays put and the content hangs from it.
const hangsFromTop = () => !phoneSheet.matches && sheetEl.classList.contains("browsing");
function glideSheetEdge(from, to, timing) {
  const anim = sheetEl.animate({ height: [`${from}px`, `${to}px`] }, timing);
  if (hangsFromTop()) return;
  // Taller than the sheet may grow, the content scrolls inside it, so there is no bottom to pin to.
  const most = parseFloat(getComputedStyle(sheetEl).maxHeight);
  if (!(Math.max(from, to) < most - 1)) return;
  sheetEl.classList.add("gliding");
  const done = () => sheetEl.classList.remove("gliding");
  anim.finished.then(done, done);
}

// A change inside one view (a section opening or closing): the sheet eases to
// its new height instead of jumping.
let sheetResize = null;
function resizeSheet(change) {
  sheetResize?.cancel();
  const from = sheetEl.offsetHeight;
  change();
  const to = sheetEl.offsetHeight;
  if (!sheet.open || reduceMotion.matches || Math.abs(to - from) < 2) return;
  sheetResize = sheetEl.animate({ height: [`${from}px`, `${to}px`] }, { duration: 240, easing: BROWSE_EASE });
}

function browseTo(dir, fromX = 0) {
  if (!canBrowse()) return false;
  const order = browseOrder();
  const next = order[order.indexOf(state.sheetId) + dir];
  if (!next) return false;
  return slideSheetContent(dir, () => {
    state.sheetId = next;
    sheetMenuOpen = false;
    readersReveal = null;
    renderSheet();
  }, fromX);
}

onKey("ArrowLeft", (e) => browseKey(e, -1));
onKey("ArrowRight", (e) => browseKey(e, 1));
function browseKey(e, dir) {
  if (!canBrowse() || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  // The star slider uses the same keys.
  if (document.activeElement?.closest?.('[role="slider"]')) return;
  // Only when the details sheet is the dialog on top.
  if ([...document.querySelectorAll("dialog[open]")].some((d) => d !== sheetEl && !d.classList.contains("closing"))) return;
  e.preventDefault();
  browseTo(dir);
}

// Phones: a sideways swipe on the sheet's content. Up and down still scroll,
// and the grip still drags the sheet closed.
{
  const body = byId("sheet-body");
  let drag = null;
  let swallowClick = false;
  body.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" || browseNav.hidden || drag) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), sideways: null, dx: 0 };
  });
  body.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (drag.sideways === null) {
      if (Math.hypot(dx, dy) < 10) return;
      drag.sideways = Math.abs(dx) > Math.abs(dy) * 1.2;
      if (!drag.sideways) { drag = null; return; }
      body.setPointerCapture(e.pointerId);
      for (const a of body.getAnimations()) a.finish();
    }
    // Follows the finger, but less so where there's nothing to flip to.
    const order = browseOrder();
    const edge = !order[order.indexOf(state.sheetId) + (dx < 0 ? 1 : -1)];
    drag.dx = edge ? Math.sign(dx) * Math.sqrt(Math.abs(dx)) * 3 : dx * 0.6;
    body.style.transform = `translateX(${drag.dx}px)`;
    body.style.opacity = String(1 - Math.min(Math.abs(drag.dx) / 400, 0.35));
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { dx, sideways, t } = drag;
    const raw = e.clientX - drag.x;
    drag = null;
    if (!sideways) return;
    swallowClick = true;
    setTimeout(() => (swallowClick = false), 0);
    const fast = Math.abs(raw) / Math.max(1, performance.now() - t) > 0.4;
    const opacity = body.style.opacity || "1";
    body.style.removeProperty("transform");
    body.style.removeProperty("opacity");
    if (e.type === "pointerup" && (Math.abs(raw) > 70 || (Math.abs(raw) > 24 && fast)) && browseTo(raw < 0 ? 1 : -1, dx)) return;
    body.animate({ transform: [`translateX(${dx}px)`, "none"], opacity: [opacity, 1] },
      { duration: 300, easing: BROWSE_EASE });
  };
  body.addEventListener("pointerup", end);
  body.addEventListener("pointercancel", end);
  // A swipe that ends on a button isn't a tap on it.
  body.addEventListener("click", (e) => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); } }, true);
}

// Finishing and editing happen about once a book, so the card carries no
// buttons: the whole card opens a small sheet that does both.
function readingCard(book) {
  const openBtn = state.canWrite
    ? el("button", {
        class: "card-open", type: "button", "data-key": `open-${book.id}`,
        "aria-label": `${book.title}: ${isModerator() ? "finish or edit" : canEdit(book) ? "edit" : "details"}`, "aria-haspopup": "dialog",
        onclick: () => openSheet(book.id),
      })
    : null;
  const colour = /^#[0-9a-f]{6}$/.test(book.cover_color ?? "") ? book.cover_color : null;
  if (book.cover_color == null) pickCoverColour(book);
  const meet = meetStrip(book);
  return holdCard(el("article", {
      class: "book book-reading tinted" + (openBtn ? " can-open" : "") + (meet ? " has-meet" : ""), "data-id": book.id,
      style: colour ? `--cover: ${colour}` : null,
    },
    openBtn,
    bookCover(book, "cover cover-lg"),
    el("div", { class: "book-body" },
      book.started_at
        ? el("p", { class: "since" },
            el("span", { class: "since-week", text: readingWeek(book.started_at) }),
            el("span", { class: "since-date", text: ` · since ${fmt(dayMonth, book.started_at)}` }))
        : null,
      ...bookText(book),
    ),
    openBtn ? chevronIcon() : null,
    meet,
  ), book);
}

// "Week 3": which week of the book the club is in, counting the first as 1.
function readingWeek(startedAt) {
  const days = Math.max(0, Math.floor((Date.now() - new Date(startedAt)) / 86400000));
  return `Week ${Math.floor(days / 7) + 1}`;
}

// The card takes its colour from the cover. The colour is picked once on the
// server and stored on the book; until then the card shows its plain dark colour
// and eases into the cover's when it arrives. Asked at most once per visit.
const colourAsked = new Set();
async function pickCoverColour(book) {
  if (!isCoverUrl(book.cover_url) || colourAsked.has(book.id)) return;
  colourAsked.add(book.id);
  const { data, error } = await db.functions.invoke("cover-color", { body: { book_id: book.id } });
  if (error || !data?.ok) return;
  const b = state.books.find((x) => x.id === book.id);
  if (!b || b.cover_url !== book.cover_url) return;
  b.cover_color = data.cover_color;
  const card = document.querySelector(`.book-reading[data-id="${book.id}"]`);
  if (card && /^#[0-9a-f]{6}$/.test(data.cover_color)) card.style.setProperty("--cover", data.cover_color);
}

function chevronIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "card-chev");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(SVG_NS, "path");
  p.setAttribute("d", "M6 3.5L10.5 8 6 12.5");
  svg.append(p);
  return svg;
}

function checkIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "check-icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(SVG_NS, "path");
  p.setAttribute("d", "M3.5 8.5l3 3 6-7");
  svg.append(p);
  return svg;
}

// "3 weeks" or "5 days" since the book was started.
function readingFor(startedAt) {
  const days = Math.max(0, Math.floor((Date.now() - new Date(startedAt)) / 86400000));
  if (days < 14) return days === 1 ? "1 day" : `${days} days`;
  return `${Math.floor(days / 7)} weeks`;
}

// The book screen's finish button is held, not tapped, so a stray tap can't
// move the book and no confirm dialog is needed. Letting go early snaps the
// fill back. The one exception: meetings still ahead are cancelled, so the full
// hold asks before it counts.
const FINISH_HOLD_MS = 1200;
let finishTimer = null;
let finishDone = false;

function stopFinishHold() {
  clearTimeout(finishTimer);
  finishTimer = null;
}

// Hold to finish: the same gesture wherever it is drawn. `onDone` runs once the
// fill is full, after a short beat to show "Moved to Read". The hint line under
// the button starts empty and only speaks up to nudge a press let go too early;
// its space stays reserved so the nudge doesn't push the page around.
function finishHold(book, onDone) {
  const hint = el("p", { class: "hold-hint", id: "finish-hint", "aria-live": "polite" });
  const fillLabel = el("span", { text: "Finished it" });
  let hold = null;
  const start = () => {
    if (finishTimer || finishDone) return;
    hold.classList.add("pressing");
    finishTimer = setTimeout(async () => {
      finishTimer = null;
      finishDone = true;
      hold.classList.remove("pressing");
      hold.classList.add("done");
      const ahead = meetingsAhead();
      // The fill stays full behind the question. Saying no lets it drain and the hold start over.
      if (ahead.length && !(await confirmCancelMeetings(book, ahead))) {
        finishDone = false;
        hold.classList.remove("done");
        return;
      }
      fillLabel.textContent = "Moved to Read";
      hint.classList.remove("nudge");
      hint.textContent = "";
      setTimeout(() => {
        onDone();
        finishReading(book, { confirmed: true, cancelMeetings: ahead.length > 0 });
      }, reduceMotion.matches ? 300 : 700);
    }, FINISH_HOLD_MS);
  };
  // The nudge is for a press the person let go of early. When the browser takes
  // the touch over (a scroll), nothing was dropped, so the fill resets quietly.
  const stop = (dropped) => {
    if (!finishTimer) return;
    stopFinishHold();
    hold.classList.remove("pressing");
    if (!dropped) return;
    hint.textContent = "Keep holding until it fills";
    hint.classList.add("nudge");
  };
  hold = el("button", {
    class: "hold", type: "button", "data-key": "finish-hold", "aria-describedby": "finish-hint",
    onpointerdown: (e) => { if (e.button !== 0) return; hold.setPointerCapture(e.pointerId); start(); },
    onpointerup: () => stop(true),
    onpointercancel: () => stop(false),
    oncontextmenu: (e) => e.preventDefault(),
    onkeydown: (e) => {
      if (e.key !== " " && e.key !== "Enter") return;
      e.preventDefault();
      if (!e.repeat) start();
    },
    onkeyup: (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); stop(true); } },
    // Screen readers activate with a plain click and can't hold: ask instead.
    onclick: (e) => {
      if (e.detail !== 0 || finishTimer || finishDone) return;
      onDone();
      finishReading(book);
    },
  },
    el("span", { class: "face" }, checkIcon(), el("span", { text: "Finished it" })),
    el("span", { class: "face fill", "aria-hidden": "true" }, checkIcon(), fillLabel),
  );
  return el("div", { class: "finish-act" }, hold, hint);
}

// The sheet only draws planning and quotes for the book being read. The book
// itself has its own screen (openBookScreen).
function renderReadingSheet(book) {
  if (state.meetView?.kind === "plan") { renderPlanSheet(book, state.meetView); return; }
  if (state.meetView?.kind === "quote") { renderQuoteSheet(book, state.meetView); return; }
}

/* ---------- next meeting ---------- */

// The book being read is split into meetings: when, how far to read, and an
// optional ask (everyone brings a quote, or one person has a task). Anyone sees
// them; moderators plan them. The card shows the path through the book with
// the stretch to read now in gold; the sheet lists every meeting.

const meetDate = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const meetTime = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const daysUntil = (iso) => Math.round((dayStart(new Date(iso)) - dayStart(new Date())) / 86400000);

// "Tonight", "Tomorrow" or "Fri 18 Dec". Near the day, the date turns into words.
function meetDay(iso) {
  const days = daysUntil(iso);
  if (days === 0) return new Date(iso).getHours() >= 17 ? "Tonight" : "Today";
  if (days === 1) return "Tomorrow";
  return meetDate.format(new Date(iso));
}

// A meeting that reads chapters can say which pages those are (from_page, to_page: the moderator types them in
// when planning it; Hardcover has no chapter data). With them the meeting shows its pages and how far into the
// book it reaches.
const meetPages = (m) => (m.unit === "chapters" && m.from_page > 0 && m.to_page >= m.from_page ? [m.from_page, m.to_page] : null);
const pagesWord = ([a, b]) => (a === b ? `page ${a}` : `pages ${a}–${b}`);

// ics.js has the range itself (the calendar uses it too); this adds the pages a chapters meeting names.
function meetRange(m, i, list, withPages = false) {
  const text = meetRangeText(m, i, list);
  const pages = withPages ? meetPages(m) : null;
  return pages ? `${text} · ${pagesWord(pages)}` : text;
}
// The meeting to read for: the first one that isn't over (today still counts).
const nextMeetingIndex = () => state.meetings.findIndex((m) => daysUntil(m.meets_at) >= 0);
// A meeting's tasks, in the order they were planned. One is for a member, or for everyone (no member_id).
const meetTasks = (m) => m.tasks || [];
const taskForMe = (t) => !t.member_id || (!!state.member && t.member_id === state.member.id);
const taskIsMine = (t) => !!t.member_id && !!state.member && t.member_id === state.member.id;
const taskWho = (t) => (!t.member_id ? "Everyone" : taskIsMine(t) ? "You" : t.name || "Someone");

function meetDetail(d) {
  return [d.meets_at ? meetDate.format(new Date(d.meets_at)) : null,
    d.to ? `to ${d.unit === "chapters" ? "chapter" : "page"} ${d.to}` : null].filter(Boolean).join(" · ");
}

// Opening quote marks, or closing ones (the same marks turned around).
function quoteIcon(closing = false) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "meet-icon" + (closing ? " closing" : ""));
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ["M3 9.5c0-2.5 1-4 3-5M3 9.5h3v3H3z", "M9 9.5c0-2.5 1-4 3-5M9 9.5h3v3H9z"]) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}
// The Reading now card's way into the meeting screen: a date tile, when it is,
// and what to read. A moderator with nothing planned is offered the first
// meeting; a reader with none sees no strip.
const dayWord = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const dayNum = new Intl.DateTimeFormat("en-GB", { day: "numeric" });
function meetStripSub(m, i, list) {
  const d = daysUntil(m.meets_at);
  const range = meetRange(m, i, list);
  const parts = [d === 0 ? null : d === 1 ? "Tomorrow" : `In ${d} days`];
  parts.push(parts[0] ? range[0].toLowerCase() + range.slice(1) : range);
  // The count waits until you have answered, so it can't sway you.
  if (hasRsvp(m) && m.going > 0 && (m.rsvp != null || !state.member)) parts.push(`${m.going} coming`);
  return parts.filter(Boolean).join(" · ");
}
function meetStrip(book) {
  const list = state.meetings;
  const at = nextMeetingIndex();
  const plan = isModerator() && state.canWrite;
  if (!list.length) {
    if (!plan) return null;
    return el("button", { class: "meet-strip", type: "button", "data-key": "open-meeting", onclick: () => openMeetView({ kind: "plan", id: null }) },
      el("span", { class: "meet-tile plain" }, svgIcon(ICONS.plus, 18, 1.8)),
      el("span", { class: "meet-strip-text" }, el("span", { class: "meet-strip-title", text: "Plan the first meeting" })),
      chevronIcon());
  }
  if (at < 0) {
    const last = list[list.length - 1];
    return el("button", { class: "meet-strip", type: "button", "data-key": "open-meeting", "aria-haspopup": "dialog", onclick: () => openMeeting() },
      el("span", { class: "meet-tile plain" }, svgIcon(ICONS.calendar, 20, 1.4)),
      el("span", { class: "meet-strip-text" },
        el("span", { class: "meet-strip-title", text: `Last met ${meetDate.format(new Date(last.meets_at))}` }),
        bookIsDone(book) ? el("span", { class: "meet-strip-sub", text: "Reached the last page" }) : plan ? el("span", { class: "meet-strip-sub", text: "Plan the next one" }) : null),
      chevronIcon());
  }
  const m = list[at];
  const when = new Date(m.meets_at);
  const today = daysUntil(m.meets_at) === 0;
  return el("button", {
      class: "meet-strip" + (today ? " today" : ""), type: "button", "data-key": "open-meeting", "aria-haspopup": "dialog",
      "aria-label": `${today ? meetDay(m.meets_at) : "Next meeting"}, ${meetDate.format(when)}, ${meetTime.format(when)}. Opens the meeting`, onclick: () => openMeeting(),
    },
    el("span", { class: "meet-tile" }, el("span", { class: "meet-tile-day", text: dayWord.format(when) }), el("span", { class: "meet-tile-num", text: dayNum.format(when) })),
    el("span", { class: "meet-strip-text" },
      el("span", { class: "meet-strip-title", text: `${today ? meetDay(m.meets_at) : "Next meeting"} · ${meetTime.format(when)}` }),
      el("span", { class: "meet-strip-sub", text: meetStripSub(m, at, list) })),
    chevronIcon());
}
// The last meeting went all the way to the book's last page (a chapters meeting counts once it names its pages).
function bookIsDone(book) {
  const last = state.meetings[state.meetings.length - 1];
  const end = last ? (last.unit === "pages" ? last.to_n : meetPages(last)?.[1]) : null;
  return end != null && Number(book.pages) > 0 && end >= Number(book.pages);
}

// What to offer once every meeting is over: the same weekday and time, spaced
// as the last two were (two weeks if there is only one), never today or
// earlier, and the same stretch to read, from where the last one stopped.
function nextMeetingOffer(book) {
  const list = state.meetings;
  const last = list[list.length - 1];
  const prev = list[list.length - 2];
  const gap = prev ? Math.max(1, Math.round((dayStart(new Date(last.meets_at)) - dayStart(new Date(prev.meets_at))) / 86400000)) : 14;
  const when = new Date(last.meets_at);
  do when.setDate(when.getDate() + gap); while (daysUntil(when) < 1);
  const d = planDefaults(book, null);
  const from = parseInt(d.from, 10) || last.to_n + 1;
  const length = Math.max(1, last.to_n - meetFrom(last, list.length - 1, list) + 1);
  let to = parseInt(d.to, 10) || from + length - 1;
  if (d.unit === "pages" && Number(book.pages) > 0) to = Math.min(to, Number(book.pages));
  return { when, unit: d.unit, from, to, draft: { ...d, when: localInput(when), from, to: String(to) } };
}

// The block above "+ Plan a meeting" once the last meeting is over. Plan it
// saves the suggestion as it is; Change opens the form with it filled in.
function meetOffer(book) {
  if (bookIsDone(book)) {
    return el("div", { class: "meet-offer meet-offer-done" },
      el("p", { text: "That was the last of the book." }),
      el("button", { class: "mt-btn wide", type: "button", "data-key": "meet-finish", onclick: () => swapScreens("book") }, "Finish the book"));
  }
  const o = nextMeetingOffer(book);
  const msg = el("p", { class: "field-error meet-msg", role: "status" });
  const go = el("button", { class: "mt-btn pri", type: "button", "data-key": "meet-offer-go" }, "Plan it");
  go.onclick = async () => {
    if (go.disabled) return;
    go.disabled = true;
    msg.textContent = "";
    const { error } = await db.rpc("save_session", {
      p_session: null, p_book: book.id, p_meets_at: o.when.toISOString(), p_unit: o.unit,
      p_from: o.from, p_to: o.to, p_quote: false, p_tasks: [],
    });
    if (error) {
      go.disabled = false;
      msg.textContent = String(error.message).includes("NOT_ALLOWED") ? "Only moderators can plan meetings." : "Couldn't save. Try again.";
      return;
    }
    await loadMeetings();
    // The new meeting is the last one: the offer is gone and it takes the screen.
    state.meetSel = state.meetings.length - 1;
    render();
    if (!reduceMotion.matches) meetingBody.querySelector(".mt-main")?.animate({ opacity: [0, 1], transform: ["translateY(-4px)", "none"] }, { duration: 220, easing: MEET_EASE });
  };
  return el("div", { class: "meet-offer" },
    el("p", { class: "meet-offer-label", text: "Next meeting" }),
    el("p", { class: "meet-offer-when", text: `${meetDate.format(o.when)} · ${meetTime.format(o.when)}` }),
    el("p", { class: "meet-offer-range", text: meetRange({ unit: o.unit, from_n: o.from, to_n: o.to }, 0, []) }),
    msg,
    el("div", { class: "meet-offer-actions" }, go,
      el("button", { class: "mt-btn quiet", type: "button", "data-key": "meet-offer-change",
        onclick: () => openMeetView({ kind: "plan", id: null, draft: o.draft }) }, "Change")));
}

// The sheet's meetings: the same path as on the card, but each piece is a
// button. Tap one (or swipe the details) to see that meeting: its date, its
// pages and its ask. It opens on the meeting coming up. Looking back is rare,
// so the card itself stays still and carries no controls.
const MEET_EASE = "cubic-bezier(0.33, 0, 0.2, 1)";

// "Can you come?": going or can't make it, shown as counts only, never names.
// Only once the database sends counts (before the migration m.going is missing)
// and until the meeting day is over.
const hasRsvp = (m) => typeof m.going === "number";
// On the day it is said as it will be remembered: "couldn't make it".
const rsvpCounts = (m) => [m.going > 0 ? `${m.going} coming` : null,
  m.cant > 0 ? `${m.cant} ${daysUntil(m.meets_at) === 0 ? "couldn't" : "can't"} make it` : null].filter(Boolean).join(" · ");

// The names behind the counts, for club members: loaded the first time they are wanted and kept for the
// visit. Says null while loading and false when the database can't tell (before its function exists).
const rsvpNames = new Map(); // meeting id -> [{ name, going, mine }]
const rsvpAsked = new Map(); // meeting id -> the request that may fill rsvpNames
function ensureRsvpNames(m, done) {
  if (rsvpNames.has(m.id)) return rsvpNames.get(m.id);
  rsvpNames.set(m.id, null);
  const asked = {};
  rsvpAsked.set(m.id, asked);
  db.rpc("session_rsvp_names", { p_session: m.id }).then(({ data, error }) => {
    // An answer changed meanwhile: this list is out of date and a newer one is coming.
    if (rsvpAsked.get(m.id) !== asked) return;
    rsvpNames.set(m.id, error ? false : data || []);
    done();
  });
  return null;
}
function forgetRsvpNames(m) { rsvpNames.delete(m.id); rsvpAsked.delete(m.id); }

// What each meeting's Can you come? is showing: whether the person is changing their answer, and whether
// the names are open. Kept apart from the row so a live update that redraws the screen doesn't close them.
const rsvpUi = new Map();

// Can you come? The counts stay out of sight until you have answered, so they can't sway the answer. Then the
// buttons fold into one line ("You're going", Change) with the counts and, on request, who is behind them.
function rsvpRow(m) {
  if (!hasRsvp(m) || !state.member || daysUntil(m.meets_at) < 0) return null;
  const ui = rsvpUi.get(m.id) || rsvpUi.set(m.id, { changing: false, who: false }).get(m.id);
  // Going is the answer most people give, so it sits on the right, under the thumb.
  const choices = [[false, "Can't make it"], [true, "Going"]];
  const box = el("div", { class: "rsvp mt-rsvp", role: "group", "aria-label": "Can you come?" });
  const cant = daysUntil(m.meets_at) === 0 ? "Couldn't make it" : "Can't make it";

  const pick = (going) => {
    if (m.rsvp === going) { ui.changing = false; draw(true, "rsvp-change"); return; }
    ui.changing = false;
    answerRsvp(m, going, () => draw(true, "rsvp-change"));
  };
  const buttons = () => el("div", { class: "rsvp-btns" }, ...choices.map(([going, label]) => el("button", {
    class: "rsvp-btn", type: "button", "data-key": `rsvp-${going ? "yes" : "no"}`, text: label,
    "aria-pressed": String(m.rsvp === going), onclick: () => pick(going),
  })));

  // Faces for the pile and the list: the person's initials, "You" for yourself.
  const face = (p, cls = "") => el("span", { class: "rsvp-face " + cls, "aria-hidden": "true", text: initials(p.name) });
  const names = () => ensureRsvpNames(m, () => { if (box.isConnected) draw(false); });

  // The summary row: a pile of the faces going, and the counts. It opens the names.
  const pile = () => {
    const list = names();
    const going = Array.isArray(list) ? list.filter((p) => p.going) : null;
    const shown = going ? going.slice(0, 4) : Array.from({ length: Math.min(m.going, 4) }, () => null);
    const more = (going ? going.length : m.going) - shown.length;
    const counts = [m.going > 0 ? `${m.going} coming` : "No one coming yet",
      m.cant > 0 ? `${m.cant} ${daysUntil(m.meets_at) === 0 ? "couldn't" : "can't"} make it` : null];
    return el("button", { class: "rsvp-pile", type: "button", "data-key": "rsvp-who", "aria-expanded": String(ui.who),
      "aria-label": `${rsvpCounts(m) || "No one else has said yet"}. ${ui.who ? "Hide" : "Show"} who`,
      onclick: () => { ui.who = !ui.who; draw(true, "rsvp-who"); } },
      el("span", { class: "rsvp-pile-main" },
        el("span", { class: "rsvp-faces", "aria-hidden": "true" },
          ...shown.map((p) => (p ? face(p) : el("span", { class: "rsvp-face ghost" }))),
          more > 0 ? el("span", { class: "rsvp-more", text: `+${more}` }) : null),
        el("span", { class: "rsvp-pile-text" }, el("b", { text: counts[0] }), counts[1] ? el("small", { text: counts[1] }) : null)),
      svgIcon("M6 3.5L10.5 8 6 12.5", 18, 1.8, "rsvp-chev"));
  };

  // The names behind the counts, as faces: who is going, then who can't.
  const people = () => {
    const list = names();
    if (list === null) return el("p", { class: "rsvp-loading", text: "Loading…" });
    if (list === false) return el("p", { class: "rsvp-loading", text: "Couldn't load the names." });
    const group = (label, rows, cls) => rows.length ? el("div", { class: "rsvp-group" },
      el("p", { class: "rsvp-group-label", text: `${label} · ${rows.length}` }),
      el("ul", { class: "rsvp-grid" }, ...rows.map((p) => el("li", { class: "rsvp-person " + cls },
        face(p, cls), el("span", { text: p.mine ? "You" : firstName(p.name) }))))) : null;
    const going = list.filter((p) => p.going), no = list.filter((p) => !p.going);
    return going.length || no.length ? el("div", { class: "rsvp-people" }, group("Going", going, ""), group(cant, no, "no"))
      : el("p", { class: "rsvp-loading", text: "No one has said yet." });
  };

  function content() {
    if (m.rsvp == null || ui.changing) {
      return [el("p", { class: "rsvp-label", text: "Can you come?" }), buttons()];
    }
    return [
      el("div", { class: "rsvp-answer" },
        el("p", { class: "rsvp-said", "aria-live": "polite", text: m.rsvp ? "You're going" : "You can't make it" }),
        mtButton("Change", { cls: "quiet rsvp-change", key: "rsvp-change", onclick: () => { ui.changing = true; draw(true, "rsvp-yes"); } })),
      pile(),
      ui.who ? people() : null,
    ];
  }

  // Draws in place. The row's height follows the content, so what is below it glides instead of jumping.
  function draw(animate, focusKey) {
    const from = box.offsetHeight;
    box.replaceChildren(...content().filter(Boolean));
    if (focusKey) box.querySelector(`[data-key="${focusKey}"]`)?.focus({ preventScroll: true });
    const to = box.offsetHeight;
    if (!animate || reduceMotion.matches || !from || Math.abs(to - from) < 2) return;
    box.style.overflow = "hidden";
    const grow = box.animate({ height: [`${from}px`, `${to}px`] }, { duration: 220, easing: MEET_EASE });
    grow.addEventListener("finish", () => { box.style.overflow = ""; });
    grow.addEventListener("cancel", () => { box.style.overflow = ""; });
    for (const n of box.children) n.animate({ opacity: [0, 1] }, { duration: 180, easing: "ease-out" });
  }
  draw(false);
  return box;
}

// Optimistic: the answer and counts change at once, and go back if saving fails.
async function answerRsvp(m, next, sync) {
  const prev = m.rsvp ?? null;
  const apply = (from, to) => {
    if (from != null) m[from ? "going" : "cant"] -= 1;
    if (to != null) m[to ? "going" : "cant"] += 1;
    m.rsvp = to;
    sync();
    // The card behind the screen shows the count too.
    const list = state.meetings;
    if (list[nextMeetingIndex()] === m) document.querySelectorAll(".meet-strip-sub").forEach((n) => { n.textContent = meetStripSub(m, list.indexOf(m), list); });
  };
  // The names are out of date the moment an answer changes, and again once it is saved.
  forgetRsvpNames(m);
  apply(prev, next);
  const { error } = await db.rpc("set_rsvp", { p_session: m.id, p_going: next });
  forgetRsvpNames(m);
  if (error && m.rsvp === next) { apply(next, prev); toast("Couldn't save that. Try again."); } else sync();
}


// Add to calendar: the coming meetings as an .ics file, built in the browser (ics.js).
// The UID is the meeting's id and the file says when each meeting last changed, so adding it
// again after a change updates the event instead of doubling it. For a calendar that follows
// changes on its own, see Subscribe to calendar in the club menu.
function calendarFile(items) {
  const club = state.club;
  const url = `${location.origin}${location.pathname}?club=${encodeURIComponent(club.slug)}`;
  const book = screenBook()?.title || "Book club";
  return icsFile(items.map(({ m, i }) => meetingEvent(m, i, state.meetings, { book, club: club.name, url })));
}
// Whether this person's calendar app is following the subscription (the database notes each time the feed
// is asked for). Asked each time the meeting screen opens; until it is answered the button stays as it was.
let calClubSubscribed = null; // the slug of the club whose calendar link is being followed (supabase/migrations/20261217000100_calendar-per-club.sql)
async function loadCalSubscribed() {
  if (!state.account || !state.club) return;
  const { data, error } = await db.rpc("club_calendar_subscribed", { p_club: state.club.slug });
  const club = !error && data === true ? state.club.slug : null;   // before the SQL file has run, the rpc is missing: Add to calendar stays
  if (club === calClubSubscribed) return;
  calClubSubscribed = club;
  renderMeeting();
}
const clubFollowed = () => !!state.club && calClubSubscribed === state.club.slug;
let calBusy = false;
function saveCalendar(btn, say, items, name) {
  if (calBusy) return;
  calBusy = true;
  const a = el("a", { href: URL.createObjectURL(new Blob([calendarFile(items)], { type: "text/calendar" })), download: name, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  // The label says "Added" for a moment. The button keeps its width so nothing shifts.
  const was = [...btn.childNodes];
  btn.style.minWidth = `${btn.offsetWidth}px`;
  btn.replaceChildren(checkIcon(), "Added");
  say.textContent = "Calendar file ready";
  setTimeout(() => {
    btn.replaceChildren(...was); btn.style.minWidth = ""; say.textContent = ""; calBusy = false;
    // A person who just added a meeting by hand is the one who may want them all added for them.
    if (!subNudgeDone()) { subNudge = true; btn.closest(".mt-hero")?.append(subscribeNudge()); }
  }, 2000);
}

// After adding a meeting to the calendar, offer the subscription once. It is a one-time choice, so
// there is no standing button for it: the prompt stays until it is answered, either way, and never
// comes back after that. The club menu and Profile keep a row for anyone who looks for it.
let subNudge = false;
const SUB_NUDGE_KEY = "nr-sub-prompt";
const subNudgeDone = () => { try { return localStorage.getItem(SUB_NUDGE_KEY) === "done"; } catch { return false; } };
function endSubNudge() {
  subNudge = false;
  try { localStorage.setItem(SUB_NUDGE_KEY, "done"); } catch { /* private mode: it just asks again next time */ }
  document.querySelectorAll(".mt-subnudge").forEach((n) => n.remove());
}
/* ---------- the meeting screen ---------- */

// The book's meetings on a screen of their own, in the app's theme: a date tab
// for each, and one meeting at a time below (when, how far to read, the
// calendar, the ask, can you come). On the day a button opens Tonight's
// meeting, with the task or the quotes and who is coming. The Reading now card
// keeps one line about the next meeting and opens this. Writing a quote,
// planning and changing still happen in the sheet, which rises above this
// screen and closes back to it.
const meetingEl = byId("meeting");
const meetingBody = byId("meeting-body");
let meetingTimer = null;
const quotesBy = new Map();       // meeting id -> its quotes, loaded when a deck is first drawn
const quotesLoading = new Set();
let deckEnter = null;             // the meeting whose quotes were just shown: its deck rises in


function openMeeting(fromRect = coverRect()) {
  if (!screenBook()) return;
  const at = nextMeetingIndex();
  state.meetSel = at < 0 ? Math.max(0, state.meetings.length - 1) : at;
  state.quoteIx = 0;
  state.meetings.forEach((x) => reactionStale.add(x.id));
  meetLive = false;
  clearTimeout(meetingTimer);
  meetingEl.classList.remove("closing", "leaving");
  if (!meetingEl.open) meetingEl.showModal();
  renderMeeting();
  loadCalSubscribed();
  meetingBody.scrollTop = 0;
  const cover = meetingBody.querySelector(".mt-cover");
  if (cover) flyCover(meetingEl, cover, fromRect, cover.getBoundingClientRect(), FLY_IN);
}
function closeMeeting() {
  if (!meetingEl.open || meetingEl.classList.contains("closing")) return;
  meetingEl.classList.add("closing");
  clearTimeout(meetingTimer);
  const flies = flyCover(meetingEl, meetingBody.querySelector(".mt-cover"), null, cardCoverRect(), FLY_OUT);
  meetingTimer = setTimeout(() => { hideMeeting(true); endLookback(); }, reduceMotion.matches ? 150 : flies ? FLY_OUT.duration + 20 : 200);
}
function hideMeeting(focus) {
  clearTimeout(meetingTimer);
  if (flight?.el.parentNode === meetingEl) endFlight();
  meetingEl.close();
  state.meetSel = null;
  if (focus) document.querySelector(state.lookback ? `[data-key="open-${state.lookback.id}"]` : '[data-key="open-meeting"]')?.focus({ preventScroll: true });
}
meetingEl.addEventListener("cancel", (e) => { e.preventDefault(); closeMeeting(); });

/* ---------- the book screen ---------- */

// The book being read, full screen: cover, what it is about, the next meeting
// and, for a moderator, the hold to finish. It shares its look with the meeting
// screen, and the two swap places instead of stacking.
const bookEl = byId("bookscreen");
const bookBody = byId("bookscreen-body");
let bookTimer = null;
let bookAboutOpen = false;

// Where the cover is now, on the card or on whichever screen is open, so the
// next one can grow out of it.
function coverRect() {
  const src = flight?.el || (bookEl.open && bookBody.querySelector(".bk-cover")) || (meetingEl.open && meetingBody.querySelector(".mt-cover")) || document.querySelector(".book-reading .cover");
  const r = src?.getBoundingClientRect();
  return r && r.width ? r : null;
}
// An element's rect, if it is on screen to fly to.
function onScreenRect(node) {
  const r = node?.getBoundingClientRect();
  return r && r.width && r.bottom > 0 && r.top < innerHeight ? r : null;
}
// The card's own cover, if it is on screen to fly to.
function cardCoverRect() {
  if (state.lookback) return onScreenRect(document.querySelector(`.read-tile[data-id="${state.lookback.id}"] .cover`));
  return onScreenRect(document.querySelector(".book-reading .cover"));
}

// A read book's screen: the same one as for the book being read, with what the club did on it. The
// meetings (and through them the quotes and reactions) are fetched for that book, and swapped in for
// the screens to draw; the current book's wait in the stash until the screen is closed.
async function openLookback(book) {
  if (state.lookback || !state.club) return;
  const rect = onScreenRect(document.querySelector(`.read-tile[data-id="${book.id}"] .cover`));
  cardReturn = { key: document.activeElement?.dataset?.key || null, id: book.id };
  const { data } = await db.rpc("book_sessions", { p_book: book.id });
  if (state.lookback) return;
  state.lookback = { id: book.id, stash: state.meetings };
  state.meetings = data?.sessions || [];
  await loadMeetingPages(book.id);
  await loadMeetingPlaces(book.id);
  openBookScreen(rect);
}
// The screen is gone: the club page gets the current book's meetings back.
function endLookback() {
  if (!state.lookback) return;
  state.meetings = state.lookback.stash;
  state.lookback = null;
}

// A cover flies between a card and a screen as a copy of the screen's cover, in the screen's top-layer
// frame, so the fade of the screen's content never thins it. Only one flies at a time; a new flight
// starts from wherever the last one had got to.
let flight = null;
const FLY_IN = { duration: 300, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };
const FLY_OUT = { duration: 240, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };
function endFlight() {
  if (!flight) return;
  flight.anim.cancel();
  flight.el.remove();
  flight = null;
  document.documentElement.classList.remove("cover-flying");
}
// `from` is where the flight starts; leave it null to start from where the last flight had got to,
// or from the screen's own cover. Returns whether a cover is flying.
function flyCover(dialog, cover, from, to, timing) {
  const here = flight?.el.getBoundingClientRect();
  endFlight();
  const base = cover?.getBoundingClientRect();
  from = from || here || base;
  if (!base?.width || !from || !to || reduceMotion.matches) return false;
  const el = cover.cloneNode(true);
  el.classList.add("cover-flight");
  el.setAttribute("aria-hidden", "true");
  Object.assign(el.style, { left: `${base.left}px`, top: `${base.top}px`, width: `${base.width}px`, height: `${base.height}px` });
  const at = (r) => `translate(${r.left - base.left}px, ${r.top - base.top}px) scale(${r.width / base.width})`;
  document.documentElement.classList.add("cover-flying");
  dialog.append(el);
  const anim = el.animate({ transform: [at(from), at(to)] }, { ...timing, fill: "forwards" });
  flight = { el, anim };
  anim.addEventListener("finish", () => { if (flight?.anim === anim) endFlight(); });
  return true;
}

function openBookScreen(fromRect = coverRect()) {
  if (!screenBook()) return;
  clearTimeout(bookTimer);
  bookEl.classList.remove("closing", "leaving");
  bookAboutOpen = false;
  bookMenuOpen = false;
  stopFinishHold();
  finishDone = false;
  if (!bookEl.open) bookEl.showModal();
  renderBookScreen();
  bookBody.scrollTop = 0;
  const cover = bookBody.querySelector(".bk-cover");
  if (cover) flyCover(bookEl, cover, fromRect, cover.getBoundingClientRect(), FLY_IN);
  ensureFacts(screenBook());
}
function closeBookScreen() { dismissBookScreen(cardCoverRect()); }
// Close the screen with its cover flying to `toRect` (null: no flight). `then` runs once the screen is
// gone, in place of putting focus back on the card.
function dismissBookScreen(toRect, then) {
  if (!bookEl.open || bookEl.classList.contains("closing")) return;
  bookEl.classList.add("closing");
  clearTimeout(bookTimer);
  const flies = flyCover(bookEl, bookBody.querySelector(".bk-cover"), null, toRect, FLY_OUT);
  bookTimer = setTimeout(() => { hideBookScreen(!then); endLookback(); then?.(); },
    reduceMotion.matches ? 150 : flies ? FLY_OUT.duration + 20 : 200);
}
function hideBookScreen(focus) {
  clearTimeout(bookTimer);
  stopFinishHold();
  finishDone = false;
  if (flight?.el.parentNode === bookEl) endFlight();
  bookEl.close();
  if (focus) document.querySelector(state.lookback ? `[data-key="open-${state.lookback.id}"]` : '.book-reading [data-key^="open-"]:not([data-key="open-meeting"])')?.focus({ preventScroll: true });
}
bookEl.addEventListener("cancel", (e) => { e.preventDefault(); closeBookScreen(); });

// One screen replaces the other: the new one fades in over the old, which goes
// once it is covered. Back from either returns to the club.
function swapScreens(to) {
  const rect = coverRect();
  if (to === "meeting") {
    if (!screenBook()) return;
    openMeeting(rect);
    bookEl.classList.add("leaving");
    setTimeout(() => hideBookScreen(false), reduceMotion.matches ? 0 : 260);
  } else {
    openBookScreen(rect);
    meetingEl.classList.add("leaving");
    setTimeout(() => hideMeeting(false), reduceMotion.matches ? 0 : 260);
  }
}

function renderBookScreen() {
  if (!bookEl.open) return;
  // A live update mid-hold would redraw the button and drop the hold.
  if (finishTimer || finishDone) return;
  const book = screenBook();
  // Someone moved the read book back while its screen was open: the screen goes with it.
  if (!book || (state.lookback && book.status !== "read")) { hideBookScreen(false); endLookback(); return; }
  const isRead = book.status === "read";
  const focusKey = bookBody.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;
  if (/^#[0-9a-f]{6}$/.test(book.cover_color ?? "")) bookEl.style.setProperty("--cover", book.cover_color);
  else bookEl.style.removeProperty("--cover");

  const back = el("button", { class: "mt-back", type: "button", "data-key": "book-back", onclick: closeBookScreen },
    svgIcon(ICONS.back, 16, 1.7), el("span", { text: state.club?.name || "Back" }));
  const edit = canEdit(book)
    ? mtButton("Edit", { cls: "quiet", key: "book-edit", onclick: () => {
        if (bookEl.classList.contains("closing")) return;
        // The form takes the card's place now, behind the screen, so the screen leaves onto the form
        // and the cover flies to the form's cover. The card is never seen.
        openForm(book, { fromScreen: true });
        dismissBookScreen(onScreenRect($("cover-preview")), () => {
          // The page was inert until now. Touch screens skip focus so the keyboard doesn't cover the form.
          if (matchMedia("(hover: hover)").matches) form.title.focus({ preventScroll: true });
        });
      } })
    : null;

  // A read book keeps its rare fixes behind a corner ⋯: Edit details, and moving it out of Read.
  const readMenu = isRead && state.canWrite && (canEdit(book) || isModerator()) ? bookMenu(book) : null;
  const pages = pagesText(book.pages);
  const week = isRead ? (book.finished_at ? `Finished ${fmt(monthYear, book.finished_at)}` : "Finished")
    : book.started_at ? `${readingWeek(book.started_at)} · since ${fmt(dayMonth, book.started_at)}` : "Reading now";
  const head = el("div", { class: "bk-head" },
    holdCover(bookCover(book, "cover bk-cover"), book),
    el("div", { class: "bk-meta" },
      el("p", { class: "mt-label mt-gold", text: week }),
      el("h1", { id: "bookscreen-title", class: "bk-title", text: book.title }),
      book.author ? el("p", { class: "bk-author" }, authorLink(book.author)) : null,
      pages ? el("p", { class: "bk-pages", text: pages }) : null,
      seriesLine(book, "bk-series")));

  let about = null;
  if (book.description) {
    const toggle = el("button", { class: "bk-more", type: "button", "data-key": "book-about-more", "aria-expanded": String(bookAboutOpen),
      onclick: () => { bookAboutOpen = !bookAboutOpen; renderBookScreen(); } }, bookAboutOpen ? "Show less" : "Show more");
    about = el("section", { class: "bk-about" + (bookAboutOpen ? "" : " clamped"), "aria-labelledby": "bk-about-label" },
      el("h2", { class: "mt-label", id: "bk-about-label", text: "About the book" }),
      el("p", { text: book.description }), toggle);
  }
  // A rated read book already links to Hardcover from its score.
  const scoreLinks = isRead && state.myRatings.has(book.id) && book.hc_url && isHttps(book.hc_url);
  const links = el("div", { class: "bk-links" }, scoreLinks ? null : hardcoverNode(book, "bk-link"));

  // The next meeting, one row; it opens the meeting screen.
  const list = state.meetings;
  const at = nextMeetingIndex();
  let meet = null;
  if (list.length) {
    // A finished book has only meetings behind it, whatever their dates say.
    const i = at < 0 || isRead ? list.length - 1 : at;
    const m = list[i];
    const when = new Date(m.meets_at);
    const today = !isRead && at >= 0 && daysUntil(m.meets_at) === 0;
    const past = isRead || at < 0;
    const quotes = list.reduce((n, x) => n + (x.quotes || 0), 0);
    const held = `${list.length} ${list.length === 1 ? "meeting" : "meetings"}${quotes ? ` · ${quotes} ${quotes === 1 ? "quote" : "quotes"}` : ""}`;
    meet = el("button", { class: "bk-meet" + (today ? " today" : ""), type: "button", "data-key": "book-meeting", "aria-haspopup": "dialog", onclick: () => swapScreens("meeting") },
      past ? el("span", { class: "meet-tile plain" }, svgIcon(ICONS.calendar, 20, 1.4))
        : el("span", { class: "meet-tile" }, el("span", { class: "meet-tile-day", text: dayWord.format(when) }), el("span", { class: "meet-tile-num", text: dayNum.format(when) })),
      el("span", { class: "bk-meet-text" },
        el("b", { text: past ? `Last met ${meetDate.format(when)}` : `${today ? meetDay(m.meets_at) : "Next meeting"} · ${meetTime.format(when)}` }),
        past ? (isRead ? el("span", { text: held }) : null) : el("span", { text: meetStripSub(m, i, list) })),
      chevronIcon());
  } else if (!isRead && isModerator() && state.canWrite) {
    meet = el("button", { class: "bk-meet", type: "button", "data-key": "book-plan", onclick: () => openMeetView({ kind: "plan", id: null }) },
      el("span", { class: "meet-tile plain" }, svgIcon(ICONS.plus, 18, 1.8)),
      el("span", { class: "bk-meet-text" }, el("b", { text: "Plan the first meeting" })),
      chevronIcon());
  }

  const finish = isRead
    ? null
    : isModerator() && state.canWrite
    ? el("section", { class: "bk-finish", "aria-label": "Finish the book" },
        finishHold(book, closeBookScreen),
        // Picked by mistake, or the club changed its mind: a quiet way out, kept apart from the hold.
        mtButton("Move back to suggestions", { cls: "quiet bk-unstart", key: "book-unstart", onclick: () => unstartReading(book) }))
    : null;

  bookBody.replaceChildren(
    el("div", { class: "mt-top" }, back, readMenu || edit),
    el("div", { class: "mt-main" }, head, isRead ? lookbackRating(book) : null, about, links, meet ? el("section", { class: "bk-section" }, el("h2", { class: "mt-label", text: "Meetings" }), meet) : null, finish));
  // "Show more" only when the text is actually cut off.
  const p = bookBody.querySelector(".bk-about.clamped p");
  if (p) bookBody.querySelector(".bk-more").hidden = p.scrollHeight <= p.clientHeight + 1;
  if (focusKey) bookBody.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

// The ⋯ on a read book's screen.
let bookMenuOpen = false;
function setBookMenu(open, { focus = true } = {}) {
  bookMenuOpen = open;
  renderBookScreen();
  if (focus) bookBody.querySelector(open ? ".sheet-menu-item" : '[data-key="book-more"]')?.focus({ preventScroll: true });
}
function bookMenu(book) {
  const leave = (fn) => { bookMenuOpen = false; dismissBookScreen(cardCoverRect(), () => setTimeout(() => fn(book), reduceMotion.matches ? 0 : 60)); };
  const items = [
    canEdit(book) ? { key: "book-edit", label: "Edit details", onclick: () => leave((b) => openForm(b)) } : null,
    isModerator() ? { key: "book-move-out", label: "Move out of Read", onclick: () => leave(openMoveBack) } : null,
  ].filter(Boolean);
  return el("div", { class: "sheet-more bk-more-menu" },
    el("button", { class: "sheet-more-btn", type: "button", "data-key": "book-more", "aria-label": "More", "aria-haspopup": "menu",
      "aria-expanded": String(bookMenuOpen), onclick: () => setBookMenu(!bookMenuOpen) }, dotsIcon()),
    bookMenuOpen
      ? el("div", { class: "sheet-menu enter", role: "menu" },
          ...items.map((it) => el("button", { class: "sheet-menu-item", type: "button", role: "menuitem", "data-key": it.key, onclick: it.onclick }, it.label)))
      : null);
}
document.addEventListener("click", (e) => { if (bookMenuOpen && !e.target.closest(".bk-more-menu")) { bookMenuOpen = false; renderBookScreen(); } });
bookEl.addEventListener("keydown", (e) => { if (e.key === "Escape" && bookMenuOpen) { e.stopPropagation(); e.preventDefault(); setBookMenu(false); } }, true);

// What the club and you rated a read book, under its title. Scores stay hidden until you have rated,
// as on the sheet, so without your rating there is only the way to give one.
function lookbackRating(book) {
  const mine = state.myRatings.get(book.id);
  if (!mine && !state.canWrite) return null;
  const rate = () => openSheet(book.id, { rate: true });
  if (!mine) {
    return el("section", { class: "bk-section", "aria-labelledby": "bk-rate-label" },
      el("h2", { class: "mt-label", id: "bk-rate-label", text: "Rating" }),
      el("button", { class: "bk-meet bk-rate-ask", type: "button", "data-key": "book-rate", onclick: rate },
        el("span", { class: "bk-meet-text" }, el("b", { text: "What did you think?" })), chevronIcon()));
  }
  const club = state.scores.get(book.id);
  return el("section", { class: "bk-section", "aria-labelledby": "bk-rate-label" },
    el("div", { class: "bk-rate-head" },
      el("h2", { class: "mt-label", id: "bk-rate-label", text: "Rating" }),
      state.canWrite ? el("button", { class: "bk-rate-change", type: "button", "data-key": "book-rate", onclick: rate }, "Change") : null),
    el("div", { class: "rate-trio bk-trio" },
      trioCell("You", mine.score, "rate-you"),
      trioCell(club ? `Group · ${club.ratings}` : "Group", club?.average ?? null),
      trioCell("Hardcover", book.hc_rating, null, book.hc_url && isHttps(book.hc_url) ? book.hc_url : null)));
}

// Plan, change or write a quote: the sheet opens above the screen with that view.
function openMeetView(view) {
  const book = current();
  if (!book) return;
  state.sheetId = book.id;
  state.sheetPrompt = false;
  state.meetView = view;
  sheetMenuOpen = false;
  revealPending = null;
  renderSheet();
  sheet.show();
  // The plan form is already filled in, so focus waits on its title. Writing a quote starts typing.
  const first = view.kind === "plan"
    ? sheetEl.querySelector("#sheet-title")
    : sheetEl.querySelector("#sheet-body input, #sheet-body textarea, #sheet-body .btn-primary");
  first?.focus({ preventScroll: true });
}
// Leaving a view in the sheet closes the sheet, and the screen behind is already up to date.
function backToMeetings() { closeSheet(); }

function mtButton(label, { cls = "", key = null, onclick, icon = null } = {}) {
  return el("button", { class: `mt-btn ${cls}`.trim(), type: "button", "data-key": key, onclick }, icon, label == null ? null : el("span", { text: label }));
}

const MEET_SLIDE = "cubic-bezier(0.23, 1, 0.32, 1)";

// Change meeting from the date tabs (or a swipe): the page slides the way you moved.
// Stepping between sessions from the reactions board keeps its arrows where they were on the screen, even while
// the part of the page above them (the quotes, say) is still loading, until the person scrolls.
let switchPin = null; // { top, until }
function holdSwitch() {
  if (!switchPin || performance.now() > switchPin.until) { switchPin = null; return; }
  const arrows = meetingBody.querySelector(".rx-switch");
  if (arrows) meetingBody.scrollTop += arrows.getBoundingClientRect().top - switchPin.top;
}
for (const ev of ["wheel", "touchstart"]) meetingBody.addEventListener(ev, () => { switchPin = null; }, { passive: true });

function pickMeeting(i, { board = false } = {}) {
  const list = state.meetings;
  meetLive = false;
  if (i === state.meetSel || i < 0 || i >= list.length) return;
  const dir = i > state.meetSel ? 1 : -1;
  // From the reactions board the page stays where it is, so its arrows stay under the thumb.
  const switchTop = board ? meetingBody.querySelector(".rx-switch")?.getBoundingClientRect().top : null;
  state.meetSel = i;
  reactionStale.add(list[i].id);
  state.quoteIx = 0;
  renderMeeting();
  if (switchTop != null && meetingBody.querySelector(".rx-switch")) { switchPin = { top: switchTop, until: performance.now() + 2000 }; holdSwitch(); }
  else { switchPin = null; meetingBody.scrollTop = 0; meetingBody.querySelector('.mt-tab[aria-selected="true"]')?.focus({ preventScroll: true }); }
  const page = meetingBody.querySelector(".mt-main");
  if (page && !reduceMotion.matches) page.animate({ opacity: [0, 1], transform: [`translateX(${dir * 24}px)`, "none"] }, { duration: 240, easing: MEET_SLIDE });
}

// "Done", "Tonight", "Tomorrow", "In 5 days".
function meetWhenLabel(m) {
  const d = daysUntil(m.meets_at);
  return d < 0 ? "Done" : d === 0 ? "Tonight" : d === 1 ? "Tomorrow" : `In ${d} days`;
}

// Every meeting as a date along the top; a moderator's + plans another.
const monthFmt = new Intl.DateTimeFormat("en-GB", { month: "short" });
function meetTabs(list, sel, plan) {
  const at = nextMeetingIndex();
  const tabs = el("div", { class: "mt-tabs", role: "tablist", "aria-label": "Meetings" },
    ...list.map((x, i) => {
      const when = new Date(x.meets_at);
      const st = at < 0 || i < at ? "done" : i === at ? "next" : "later";
      return el("button", { class: `mt-tab ${st}` + (i === sel ? " on" : ""), role: "tab", "aria-selected": String(i === sel), type: "button",
        "data-key": `meet-tab-${x.id}`, "aria-label": `${meetDate.format(when)}, ${meetRange(x, i, list)}`, onclick: () => pickMeeting(i) },
        el("span", { class: "mt-tab-day", text: dayWord.format(when) }),
        el("span", { class: "mt-tab-num", text: dayNum.format(when) }),
        el("span", { class: "mt-tab-mon", text: monthFmt.format(when) }));
    }),
    plan ? el("button", { class: "mt-tab mt-tab-add", type: "button", "data-key": "meet-add", "aria-label": "Plan a meeting", onclick: () => openMeetView({ kind: "plan", id: null }) }, svgIcon(ICONS.plus, 18, 1.8)) : null);
  // Arrow keys move along the tabs.
  tabs.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    pickMeeting(sel + (e.key === "ArrowLeft" ? -1 : 1));
  });
  requestAnimationFrame(() => { const on = tabs.querySelector(".on"); if (on) tabs.scrollLeft = on.offsetLeft - (tabs.clientWidth - on.offsetWidth) / 2; });
  return tabs;
}

// A sideways swipe on the page goes to the meeting before or after.
function meetSwipe(page, sel) {
  let x0 = null, y0 = 0;
  page.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse" && !e.target.closest(".mdeck-stage, button, input, textarea")) { x0 = e.clientX; y0 = e.clientY; } });
  page.addEventListener("pointerup", (e) => {
    if (x0 == null) return;
    const dx = e.clientX - x0, dy = e.clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) pickMeeting(sel + (dx < 0 ? 1 : -1));
  });
  page.addEventListener("pointercancel", () => { x0 = null; });
}

// How far into the book the meeting reads to, as a small ring and a percentage.
function progressRing(end) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("class", "mt-ring");
  svg.setAttribute("aria-hidden", "true");
  const circle = (cls, extra = {}) => {
    const c = document.createElementNS(SVG_NS, "circle");
    for (const [k, v] of Object.entries({ cx: 10, cy: 10, r: 8, class: cls, ...extra })) c.setAttribute(k, v);
    return c;
  };
  const len = 2 * Math.PI * 8;
  svg.append(circle("mt-ring-bg"), circle("mt-ring-fg", { "stroke-dasharray": `${(len * end) / 100} ${len}`, transform: "rotate(-90 10 10)" }));
  return svg;
}
// The end of the meeting's reading as a share of the book, or null when that can't be told.
// A chapters meeting counts once it names its pages (see meetPages).
const bookShare = (m, book) => {
  const total = Number(book.pages) || 0;
  const endPage = m.unit === "pages" ? m.to_n : meetPages(m)?.[1] ?? null;
  return total > 0 && endPage != null ? Math.max(0, Math.min(100, Math.round((endPage / total) * 100))) : null;
};

// One calendar button. With more than one meeting still to come it asks: this one, or all of them.
// Where it is, as a link that opens the place in a map.
function placeLine(m) {
  if (!m.place) return null;
  return el("a", { class: "mt-place", href: mapsUrl(m.place), target: "_blank", rel: "noopener", "data-key": "meet-place-link" },
    svgIcon(ICONS.pin, 16, 1.4), el("span", { class: "mt-place-text", text: m.place }), el("span", { class: "sr-only", text: " (opens in maps)" }));
}
function calendarButton(m, sel, list, book) {
  if (daysUntil(m.meets_at) < 0) return null;
  // Someone whose calendar already follows every meeting has nothing to add by hand: say so instead,
  // and let the row open the page where the link and its settings live.
  if (clubFollowed()) {
    return el("div", { class: "mt-cal" },
      el("button", { class: "mt-calbtn is-subscribed", type: "button", "data-key": "cal-subscribed", "aria-haspopup": "dialog",
        "aria-label": "Subscribed to this club's meetings. Open the calendar link", onclick: (e) => openSubscribe(e.currentTarget, state.club) },
      checkIcon(), "Subscribed to this club's meetings"));
  }
  const when = new Date(m.meets_at);
  const coming = list.map((x, n) => ({ m: x, i: n })).filter((x) => daysUntil(x.m.meets_at) >= 0);
  const say = el("span", { class: "sr-only", role: "status" });
  const day = meetDate.format(when).split(" ").slice(1).join("-").toLowerCase();
  const slug = (book.title || "meeting").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "meeting";
  const many = coming.length > 1;
  const btn = el("button", { class: "mt-calbtn", type: "button", "data-key": "cal-one", "aria-haspopup": many ? "menu" : null, "aria-expanded": many ? "false" : null },
    svgIcon(ICONS.calendar, 18, 1.4), "Add to calendar");
  if (!many) {
    btn.onclick = () => saveCalendar(btn, say, [{ m, i: sel }], `${slug}-${day}.ics`);
    return el("div", { class: "mt-cal" }, btn, say);
  }
  const close = () => { menu.classList.remove("open"); btn.setAttribute("aria-expanded", "false"); document.removeEventListener("pointerdown", outside, true); };
  const outside = (e) => { if (!menu.contains(e.target) && !btn.contains(e.target)) close(); };
  const pick = (items, name) => { close(); saveCalendar(btn, say, items, name); btn.focus(); };
  const menu = el("div", { class: "mt-menu", role: "menu", onkeydown: (e) => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(); btn.focus(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = [...menu.querySelectorAll("button")];
        items[(items.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      }
    } },
    el("button", { role: "menuitem", type: "button", "data-key": "cal-this", onclick: () => pick([{ m, i: sel }], `${slug}-${day}.ics`) },
      el("b", { text: "This meeting" }), el("span", { text: meetDate.format(when) })),
    el("button", { role: "menuitem", type: "button", "data-key": "cal-all", onclick: () => pick(coming, `${slug}-meetings.ics`) },
      el("b", { text: `All ${coming.length} meetings` }), el("span", { text: "Every meeting still to come" })));
  btn.onclick = () => {
    if (menu.classList.contains("open")) { close(); return; }
    menu.classList.add("open");
    btn.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    menu.querySelector("button").focus({ preventScroll: true });
  };
  return el("div", { class: "mt-cal" }, btn, menu, say);
}

/* ---------- the reactions board ---------- */

// Under each meeting: short, spoiler-free reactions to the stretch of the book
// that leads up to it ("Whoa, this was amazing"). The next meeting's board is
// open; older boards stay to read (swipe back along the date tabs). It is not
// a place for long talk: the meeting is for that. The board draws itself and
// updates in place, so typing is never lost when the page behind is redrawn.
const REACTION_MAX = 140;
const REACTIONS_SHOWN = 12;
const EYE_OFF = "M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4zM8 9.6a1.6 1.6 0 100-3.2 1.6 1.6 0 000 3.2zM3 13L13 3";
const reactionBoards = new Map();  // meeting id -> { open, list }, or false when the database has no board yet
const reactionDrafts = new Map();  // meeting id -> what is typed and not yet posted
const reactionDraw = new Map();    // meeting id -> redraws the board now on screen
const reactionStale = new Set();   // meetings to ask the database about again when next drawn
const reactionLoading = new Set();

function reactionWhen(iso) {
  const mins = Math.floor((Date.now() - new Date(iso)) / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 1440 && daysUntil(iso) === 0) return `${Math.floor(mins / 60)} h ago`;
  const days = -daysUntil(iso);
  return days === 1 ? "Yesterday" : days < 7 ? `${days} days ago` : meetDate.format(new Date(iso));
}

function loadReactions(m) {
  if (reactionLoading.has(m.id) || (reactionBoards.has(m.id) && !reactionStale.has(m.id))) return;
  reactionStale.delete(m.id);
  reactionLoading.add(m.id);
  db.rpc("session_reactions", { p_session: m.id }).then(({ data, error }) => {
    reactionLoading.delete(m.id);
    const was = reactionBoards.get(m.id);
    if (error || !data) { if (was === undefined) { reactionBoards.set(m.id, false); reactionDraw.get(m.id)?.(); } return; }
    const pending = was ? was.list.filter((r) => r.pending) : [];
    const next = { open: data.open, list: [...pending, ...data.reactions] };
    if (!was || JSON.stringify(was) !== JSON.stringify(next)) { reactionBoards.set(m.id, next); reactionDraw.get(m.id)?.(); }
  });
}

const reactionShown = new Set();   // spoiler notes someone has tapped open (this visit)
const REACTION_TINTS = 4;
const DOTS = "M3.5 8h.01M8 8h.01M12.5 8h.01";
let reactionEdit = null;           // { id, text }: the note being edited, and what is typed so far
let reactionMenuClose = null;      // closes the note menu that is open, if any
const LONG_PRESS = 450;
// The same person always gets the same tint, so a wall of notes reads as people, not as a pile.
const reactionTint = (name) => [...String(name || "")].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % REACTION_TINTS;

function reactionBoard(m, i, list) {
  if (!state.member) return null;
  const at = nextMeetingIndex();
  const past = daysUntil(m.meets_at) < 0;
  const range = meetRange(m, i, list);
  const label = el("h2", { class: "mt-label", id: `rx-h-${m.id}`, text: "Reactions" });
  // Between sessions: the arrows keep the board where it is on the screen, so you can tap back through them.
  const step = (to, name, icon) => el("button", { class: "rx-step", type: "button", "data-key": `rx-${name}`, "aria-label": `${name === "prev" ? "Earlier" : "Later"} session`,
    disabled: to < 0 || to >= list.length, onclick: () => pickMeeting(to, { board: true }) }, icon);
  const switcher = el("div", { class: "rx-switch" },
    step(i - 1, "prev", svgIcon(ICONS.back, 16, 1.7)),
    el("div", { class: "rx-switch-text" }, el("p", { class: "rx-title", text: `Session ${i + 1}` }), el("p", { class: "rx-when", text: `${range} · ${meetDate.format(new Date(m.meets_at))}` })),
    step(i + 1, "next", svgIcon("M6 3.5L10.5 8 6 12.5", 16, 1.7)));
  if (at >= 0 && i > at) {
    return el("section", { class: "rx", "aria-labelledby": label.id }, label, switcher,
      el("p", { class: "rx-later", text: `Opens after ${meetDate.format(new Date(list[i - 1].meets_at))}.` }));
  }
  const sub = el("p", { class: "rx-sub" });
  const input = el("input", { class: "rx-input", type: "text", maxlength: REACTION_MAX, enterkeyhint: "send", autocomplete: "off",
    placeholder: "How's it going?", "aria-label": "Your reaction", "data-key": "rx-input" });
  const left = el("span", { class: "rx-left", "aria-hidden": "true" });
  const post = el("button", { class: "mt-btn pri rx-post", type: "submit", "data-key": "rx-post", text: "Post", disabled: true });
  const spoilerBtn = el("button", { class: "rx-flag", type: "button", "aria-pressed": "false", "data-key": "rx-spoiler" },
    svgIcon(EYE_OFF, 16, 1.5), el("span", { text: "Spoiler" }));
  const form = el("form", { class: "rx-form", autocomplete: "off" },
    el("div", { class: "rx-row" }, el("div", { class: "rx-field" }, input, left), post), spoilerBtn);
  const note = el("p", { class: "rx-note" });
  const wall = el("div", { class: "rx-wall", "aria-live": "polite" });
  const more = el("button", { class: "mt-btn quiet rx-more", type: "button", "data-key": "rx-more" });
  const section = el("section", { class: "rx", "aria-labelledby": label.id }, label, switcher, sub, form, note, wall, more);
  let shown = REACTIONS_SHOWN;
  let drawn = false;     // has been drawn at least once
  let skeleton = false;  // the last draw was the placeholder: the wall fades in over it
  let asSpoiler = false; // the Spoiler switch on the form

  input.value = reactionDrafts.get(m.id) || "";
  const sync = () => {
    const rest = REACTION_MAX - input.value.length;
    post.disabled = !input.value.trim();
    left.textContent = rest <= 30 ? String(rest) : "";
  };
  input.addEventListener("input", () => { reactionDrafts.set(m.id, input.value); sync(); });
  spoilerBtn.onclick = () => { asSpoiler = !asSpoiler; spoilerBtn.setAttribute("aria-pressed", String(asSpoiler)); };

  // Your own notes, and any note for a moderator or organiser.
  const canEdit = (r) => !r.pending && (r.mine || (isModerator() && state.canWrite));
  const tintOf = (r) => `tint-${reactionTint(r.name)}`;

  function card(r) {
    if (reactionEdit?.id === r.id) return editCard(r);
    const hidden = r.spoiler && !reactionShown.has(r.id);
    const editable = canEdit(r);
    const text = el("p", { class: "rx-text", text: r.text, "aria-hidden": hidden ? "true" : null });
    const body = el("div", { class: "rx-card-body" }, text);
    const li = el("div", { class: `rx-note-card ${tintOf(r)}` + (hidden ? " is-hidden" : "") + (editable ? " can-edit" : ""), "data-id": r.id }, body);
    let reveal = null;
    if (hidden) {
      reveal = el("button", { class: "rx-reveal", type: "button", "aria-label": `Spoiler from ${r.mine ? "you" : r.name}. Show it`,
        onclick: () => {
          reactionShown.add(r.id); li.classList.remove("is-hidden"); text.removeAttribute("aria-hidden");
          reveal.classList.add("gone"); // fades out while the blur clears
          setTimeout(() => reveal.remove(), reduceMotion.matches ? 0 : 200);
        } },
        svgIcon(EYE_OFF, 16, 1.5), el("span", { text: "Spoiler" }));
      body.append(reveal);
    }
    li.append(el("div", { class: "rx-foot" },
      el("span", { class: "rx-who" }, el("span", { class: "rx-ini", "aria-hidden": "true", text: initials(r.name || "?") }), el("b", { text: r.mine ? "You" : r.name }))));
    if (editable) {
      const dots = el("button", { class: "rx-dots", type: "button", "aria-haspopup": "menu", "aria-expanded": "false", "data-key": `rx-dots-${r.id}`,
        "aria-label": r.mine ? "Options for your note" : `Options for ${r.name}'s note` }, svgIcon(DOTS, 20, 2.4));
      li.append(dots);
      const toggle = () => (li.classList.contains("menu-open") ? reactionMenuClose?.() : openMenu(r, li, dots));
      dots.onclick = (e) => { e.stopPropagation(); toggle(); };
      // A long press (or a right click) opens the same menu.
      let timer = 0, fired = false, x0 = 0, y0 = 0;
      const stop = () => clearTimeout(timer);
      li.addEventListener("pointerdown", (e) => {
        if (e.button || e.target.closest(".rx-menu, .rx-dots")) return;
        fired = false; x0 = e.clientX; y0 = e.clientY;
        stop();
        timer = setTimeout(() => { fired = true; if (!li.classList.contains("menu-open")) openMenu(r, li, dots); navigator.vibrate?.(8); }, LONG_PRESS);
      });
      li.addEventListener("pointermove", (e) => { if (Math.hypot(e.clientX - x0, e.clientY - y0) > 8) stop(); });
      for (const ev of ["pointerup", "pointercancel", "pointerleave"]) li.addEventListener(ev, stop);
      // The lift after a long press must not tap the spoiler open.
      li.addEventListener("click", (e) => { if (fired) { e.preventDefault(); e.stopPropagation(); fired = false; } }, true);
      li.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!li.classList.contains("menu-open")) openMenu(r, li, dots); });
    }
    if (r.fresh) {
      r.fresh = false;
      if (!reduceMotion.matches) li.animate({ opacity: [0, 1], transform: ["translateY(6px) scale(0.98)", "none"] }, { duration: 220, easing: MEET_SLIDE });
    }
    return li;
  }

  // The note's menu: Edit (your own words only), Spoiler on or off, Delete.
  function openMenu(r, li, dots) {
    reactionMenuClose?.();
    const items = [];
    if (r.mine) items.push(["Edit", () => { reactionEdit = { id: r.id, text: r.text }; draw(); }]);
    items.push([r.spoiler ? "Not a spoiler" : "Mark as spoiler", () => toggleSpoiler(r)]);
    items.push(["Delete", () => remove(r, li), "danger"]);
    const close = (refocus = true) => {
      menu.remove(); li.classList.remove("menu-open"); dots.setAttribute("aria-expanded", "false");
      document.removeEventListener("pointerdown", outside, true);
      if (reactionMenuClose === close) reactionMenuClose = null;
      if (refocus && dots.isConnected) dots.focus({ preventScroll: true });
    };
    const outside = (e) => { if (!menu.contains(e.target) && !dots.contains(e.target)) close(false); };
    const menu = el("div", { class: "rx-menu", role: "menu", "aria-label": "Note options", onkeydown: (e) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const btns = [...menu.querySelectorAll("button")];
          btns[(btns.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : btns.length - 1)) % btns.length].focus();
        }
      } },
      ...items.map(([name, run, cls]) => el("button", { role: "menuitem", type: "button", class: cls || null, text: name, onclick: () => { close(false); run(); } })));
    li.append(menu);
    li.classList.add("menu-open");
    dots.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    reactionMenuClose = close;
    if (menu.getBoundingClientRect().bottom > innerHeight - 8) menu.classList.add("up"); // not off the bottom of the screen
    requestAnimationFrame(() => menu.classList.add("open"));
    menu.querySelector("button").focus({ preventScroll: true });
  }

  function editCard(r) {
    const area = el("textarea", { class: "rx-edit-area", rows: 4, maxlength: REACTION_MAX, "aria-label": "Edit your note", "data-key": "rx-edit" });
    area.value = reactionEdit.text;
    const save = el("button", { class: "mt-btn pri rx-edit-btn", type: "submit", text: "Save", disabled: !area.value.trim() });
    const cancel = el("button", { class: "mt-btn quiet rx-edit-btn", type: "button", text: "Cancel", onclick: () => { reactionEdit = null; draw(); } });
    const f = el("form", { class: "rx-edit", onsubmit: (e) => { e.preventDefault(); saveEdit(r); } }, area, el("div", { class: "rx-edit-actions" }, cancel, save));
    area.addEventListener("input", () => { reactionEdit.text = area.value; save.disabled = !area.value.trim(); });
    area.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); reactionEdit = null; draw(); }
      else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); f.requestSubmit(); }
    });
    requestAnimationFrame(() => { if (area.isConnected) { area.focus({ preventScroll: true }); area.setSelectionRange(area.value.length, area.value.length); } });
    return el("div", { class: `rx-note-card editing ${tintOf(r)}` }, f);
  }

  function draw() {
    if (drawn && !section.isConnected) return;
    drawn = true;
    const board = reactionBoards.get(m.id);
    if (board === false) { section.hidden = true; return; }
    section.hidden = false;
    const loading = board === undefined;
    section.setAttribute("aria-busy", String(loading));
    const open = !!board?.open && !past && i === at;
    sub.textContent = open ? "Write your thoughts or reactions." : "";
    sub.hidden = !open;
    form.hidden = !open;
    note.textContent = !loading && !board.list.some((r) => !r.gone) ? (open ? "Nothing yet. Be the first." : "No reactions this time.") : "";
    note.hidden = !note.textContent;
    if (loading) {
      wall.replaceChildren(...[0, 1].map((c) => el("div", { class: "rx-col" }, ...[96, 128].map((h) => el("div", { class: "rx-note-card rx-skel", style: `height: ${h - c * 22}px` })))));
      more.hidden = true; skeleton = true; return;
    }
    const items = board.list.filter((r) => !r.gone);
    // Where each note is now, to slide it to where it lands: a new note moves every other one along, a deleted one
    // leaves a gap, and without this they would jump.
    const was = new Map();
    if (!skeleton) wall.querySelectorAll("[data-id]").forEach((n) => was.set(n.dataset.id, n.getBoundingClientRect()));
    const cols = [el("div", { class: "rx-col" }), el("div", { class: "rx-col" })];
    items.slice(0, shown).forEach((r, k) => cols[k % 2].append(card(r)));
    wall.replaceChildren(...cols);
    if (was.size && !reduceMotion.matches) {
      wall.querySelectorAll("[data-id]").forEach((n) => {
        const a = was.get(n.dataset.id);
        if (!a) return;
        const b = n.getBoundingClientRect();
        if (a.left !== b.left || a.top !== b.top) n.animate({ transform: [`translate(${a.left - b.left}px, ${a.top - b.top}px)`, "none"] }, { duration: 260, easing: "cubic-bezier(0.77, 0, 0.175, 1)" });
      });
    }
    if (skeleton && items.length && !reduceMotion.matches) wall.animate({ opacity: [0, 1] }, { duration: 200, easing: MEET_SLIDE });
    skeleton = false;
    more.hidden = items.length <= shown;
    more.textContent = `Show ${items.length - shown} more`;
    sync();
  }
  more.onclick = () => { shown += REACTIONS_SHOWN; draw(); };

  async function submit(e) {
    e.preventDefault();
    const text = input.value.trim();
    const board = reactionBoards.get(m.id);
    if (!text || !board) return;
    const flagged = asSpoiler;
    const mine = { id: `pending-${Date.now()}`, pending: true, fresh: true, mine: true, spoiler: flagged, name: state.member?.name || "You", text, at: new Date().toISOString() };
    if (flagged) reactionShown.add(mine.id); // you can read what you wrote
    board.list.unshift(mine);
    input.value = "";
    reactionDrafts.delete(m.id);
    asSpoiler = false;
    spoilerBtn.setAttribute("aria-pressed", "false");
    draw();
    const { data, error } = await db.rpc("post_reaction", { p_session: m.id, p_text: text, p_spoiler: flagged });
    const here = reactionBoards.get(m.id);
    if (error || !data) {
      if (here) here.list = here.list.filter((r) => r !== mine);
      const msg = String(error?.message || "");
      if (msg.includes("CLOSED") && here) here.open = false;
      // Give the words back, unless something new has been typed since.
      if (!reactionDrafts.get(m.id)) reactionDrafts.set(m.id, text);
      if (input.isConnected && !input.value) input.value = text;
      toast(msg.includes("CLOSED") ? "This board has closed." : "Couldn't post that. Try again.");
      reactionDraw.get(m.id)?.();
      sync();
      return;
    }
    mine.id = data.id; mine.at = data.at; mine.pending = false;
    if (flagged) reactionShown.add(data.id);
    if (here) here.list = here.list.filter((r) => r === mine || r.id !== data.id);
    reactionDraw.get(m.id)?.(); // the note now has its menu
  }
  form.addEventListener("submit", submit);

  async function saveEdit(r) {
    const text = (reactionEdit?.text || "").trim();
    reactionEdit = null;
    if (!text || text === r.text) { draw(); return; }
    const was = r.text;
    r.text = text;
    draw();
    const { error } = await db.rpc("edit_reaction", { p_id: r.id, p_text: text });
    if (error) { r.text = was; toast("Couldn't save that. Try again."); reactionDraw.get(m.id)?.(); }
  }

  async function toggleSpoiler(r) {
    const next = !r.spoiler;
    r.spoiler = next;
    reactionShown.delete(r.id);
    if (next && r.mine) reactionShown.add(r.id);
    reactionDraw.get(m.id)?.();
    const { error } = await db.rpc("set_reaction_spoiler", { p_id: r.id, p_spoiler: next });
    if (error) { r.spoiler = !next; toast("Couldn't change that. Try again."); reactionDraw.get(m.id)?.(); }
  }

  async function remove(r, li) {
    const board = reactionBoards.get(m.id);
    if (!board) return;
    li.classList.add("leaving");
    r.gone = true;
    setTimeout(() => { board.list = board.list.filter((x) => x !== r); reactionDraw.get(m.id)?.(); }, reduceMotion.matches ? 0 : 160);
    const { error } = await db.rpc("remove_reaction", { p_id: r.id });
    if (error) {
      r.gone = false;
      if (!board.list.includes(r)) board.list.push(r);
      board.list.sort((a, b) => new Date(b.at) - new Date(a.at));
      toast("Couldn't remove that. Try again.");
      reactionDraw.get(m.id)?.();
    }
  }

  reactionDraw.set(m.id, draw);
  draw();
  loadReactions(m);
  return section;
}

// The prompt under Add to calendar, once a meeting has been added.
function subscribeNudge() {
  const go = el("button", { class: "mt-btn pri", type: "button", "data-key": "meet-subscribe", "aria-haspopup": "dialog", onclick: () => { endSubNudge(); openSubscribe(null, state.club); } }, "Subscribe to this club");
  const no = el("button", { class: "mt-btn quiet", type: "button", "data-key": "meet-subscribe-no", onclick: endSubNudge }, "Not now");
  return el("div", { class: "mt-subnudge", role: "group", "aria-label": "Subscribe to this club's meetings" },
    el("p", { text: "Want this club's meetings in your calendar, kept up to date?" }),
    el("div", { class: "mt-subnudge-btns" }, no, go));
}

function renderMeeting() {
  if (!meetingEl.open) return;
  const book = screenBook();
  const list = state.meetings;
  const plan = isModerator() && state.canWrite && !state.lookback;
  if (!book || (!list.length && !plan)) { closeMeeting(); return; }
  const focusKey = meetingBody.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;

  const back = el("button", { class: "mt-back", type: "button", "data-key": "meet-back", onclick: closeMeeting },
    svgIcon(ICONS.back, 16, 1.7), el("span", { text: state.club?.name || "Back" }));
  const top = (right) => el("div", { class: "mt-top" }, back, right);

  if (!list.length) {
    meetingEl.classList.remove("is-today");
    meetingBody.replaceChildren(top(null),
      el("div", { class: "mt-empty" },
        el("div", { class: "mt-empty-icon" }, svgIcon(ICONS.calendar, 34, 1.1)),
        el("h1", { id: "meeting-title", class: "mt-empty-title", text: "No meeting yet" }),
        el("p", { class: "mt-empty-text", text: "Plan the first one: the day, and how far to read." }),
        mtButton("Plan the first meeting", { cls: "pri", key: "meet-add", onclick: () => openMeetView({ kind: "plan", id: null }) })));
    return;
  }

  const sel = Math.min(Math.max(state.meetSel ?? 0, 0), list.length - 1);
  state.meetSel = sel;
  const m = list[sel];
  const when = new Date(m.meets_at);
  const days = daysUntil(m.meets_at);
  const today = days === 0, past = days < 0;
  const at = nextMeetingIndex();
  meetingEl.classList.toggle("is-today", today);
  if (!today) meetLive = false;
  if (meetLive) { renderLiveMeeting(book, list, sel, plan, m); restoreFocus(focusKey); return; }

  const bookLine = el("button", { class: "mt-bookline", type: "button", "data-key": "meet-book", "aria-haspopup": "dialog", "aria-label": `${book.title}: open the book`, onclick: () => swapScreens("book") },
    bookCover(book, "cover mt-cover"), el("span", { text: book.title }), chevronIcon());

  const end = bookShare(m, book);
  const range = meetRange(m, sel, list);
  const sub = end == null
    ? el("p", { class: "mt-sub", text: range })
    : el("p", { class: "mt-sub" }, el("span", { text: range }), el("span", { class: "mt-sub-dot", text: "·" }),
        progressRing(end), el("span", {}, el("b", { text: `${end}%` }), " of the book"));
  // Chapters, once their pages are known, say which pages they are on a line of their own.
  const inPages = meetPages(m);
  const pagesLine = inPages ? el("p", { class: "mt-sub-pages", text: pagesWord(inPages).replace(/^./, (c) => c.toUpperCase()) }) : null;

  const page = el("div", { class: "mt-main" },
    el("div", { class: "mt-hero" },
      el("p", { class: "mt-label mt-gold", text: meetWhenLabel(m) }),
      el("h1", { id: "meeting-title", class: "mt-date" }, meetDate.format(when), el("span", { class: "mt-time", text: ` · ${meetTime.format(when)}` })),
      sub,
      pagesLine,
      placeLine(m),
      calendarButton(m, sel, list, book),
      subNudge && !clubFollowed() && !subNudgeDone() && daysUntil(m.meets_at) >= 0 ? subscribeNudge() : null),
    ...(today ? [liveEntry(m)] : askBlocks(m, today, past, plan)),
    sel === at ? rsvpRow(m) : null,
    reactionBoard(m, sel, list),
    plan && at < 0 && sel === list.length - 1 ? el("div", { class: "mt-offer" }, meetOffer(book)) : null);

  const change = plan ? mtButton("Change", { cls: "quiet", key: "meet-change", onclick: () => openMeetView({ kind: "plan", id: m.id }) }) : null;
  meetingBody.replaceChildren(top(change), bookLine, meetTabs(list, sel, plan), page);
  meetSwipe(page, sel);
  restoreFocus(focusKey);
  holdSwitch();
}
function restoreFocus(key) {
  if (key) meetingBody.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

/* ---------- tonight's meeting ---------- */

// On the day the meeting gets a screen of its own: what it is about (the task,
// or the quotes) and who is coming.
let meetLive = false;
function openLiveMeeting(on) {
  meetLive = on;
  renderMeeting();
  meetingBody.scrollTop = 0;
  const main = meetingBody.querySelector(".mt-main");
  if (main && !reduceMotion.matches) main.animate({ opacity: [0, 1], transform: [`translateX(${on ? 28 : -28}px)`, "none"] }, { duration: 260, easing: MEET_SLIDE });
  meetingBody.querySelector(`[data-key="${on ? "live-back" : "meet-live"}"]`)?.focus({ preventScroll: true });
}
function liveEntry(m) {
  const tasks = meetTasks(m);
  const task = tasks.length > 1 ? `${tasks.length} tasks`
    : tasks.length ? (taskIsMine(tasks[0]) ? "Your task" : !tasks[0].member_id ? "A task for everyone" : `${tasks[0].name}'s task`) : null;
  const what = [m.ask === "quote" ? (m.shown ? "The quotes are out" : "Quotes, hidden until the meeting") : null, task].filter(Boolean).join(" · ") || "Just the reading";
  return el("button", { class: "mt-live-entry", type: "button", "data-key": "meet-live", onclick: () => openLiveMeeting(true) },
    el("span", { class: "mt-live-entry-text" }, el("b", { text: "Tonight's meeting" }), el("span", { text: what })),
    svgIcon("M6 3.5L10.5 8 6 12.5", 20, 1.8));
}
const initials = (name) => name.trim().split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const firstName = (name) => name.trim().split(/\s+/)[0];

function renderLiveMeeting(book, list, sel, plan, m) {
  const when = new Date(m.meets_at);
  // Before the function is in the database, the list falls back to the counts.
  const people = ensureRsvpNames(m, renderMeeting);
  const back = el("button", { class: "mt-back", type: "button", "data-key": "live-back", onclick: () => openLiveMeeting(false) },
    svgIcon(ICONS.back, 16, 1.7), el("span", { text: meetDate.format(when) }));

  let who;
  if (people) {
    const going = people.filter((p) => p.going), cant = people.filter((p) => !p.going);
    const face = (p) => el("li", { class: "mt-face" },
      el("span", { class: "mt-ini", "aria-hidden": "true", text: initials(p.name) }),
      el("span", { class: "mt-face-name", text: p.mine ? "You" : firstName(p.name) }));
    who = el("section", { class: "mt-who", "aria-labelledby": "mt-who-label" },
      el("h2", { class: "mt-label", id: "mt-who-label", text: going.length ? `Here tonight · ${going.length}` : "Here tonight" }),
      going.length ? el("ul", { class: "mt-faces" }, ...going.map(face)) : el("p", { class: "mt-hint", text: "No one has said yet." }),
      cant.length ? el("p", { class: "mt-cant", text: `Couldn't make it: ${cant.map((p) => (p.mine ? "you" : firstName(p.name))).join(", ")}` }) : null);
  } else if (people === false && hasRsvp(m)) {
    who = el("section", { class: "mt-who" }, el("h2", { class: "mt-label", text: "Here tonight" }), el("p", { class: "mt-hint", text: rsvpCounts(m) || "No one has said yet." }));
  } else {
    who = people === null ? el("section", { class: "mt-who", "aria-busy": "true" }, el("h2", { class: "mt-label", text: "Here tonight" })) : null;
  }

  const tasks = meetTasks(m);
  const focus = [];
  if (tasks.length) {
    focus.push(el("section", { class: "mt-task" },
      el("p", { class: "mt-label", text: tasks.length > 1 ? "Tonight's tasks" : taskIsMine(tasks[0]) ? "Your task" : "Tonight's task" }),
      ...tasks.map((t) => el("div", { class: "mt-task-item" },
        el("div", { class: "mt-task-who" }, taskAvatar(t, true), el("b", { text: taskWho(t) })),
        t.text ? el("p", { class: "mt-task-text", text: t.text }) : null))));
  }
  if (m.ask === "quote") focus.push(el("div", { class: "mt-live-quotes" }, ...quoteBlocks(m, true, false, plan)));
  const end = bookShare(m, book);
  const main = el("div", { class: "mt-main mt-live" },
    el("div", { class: "mt-hero" },
      el("p", { class: "mt-label mt-gold", text: `Tonight · ${meetTime.format(when)}` }),
      el("h1", { id: "meeting-title", class: "mt-date", text: book.title }),
      el("p", { class: "mt-sub", text: meetRange(m, sel, list, true) + (end == null ? "" : ` · up to ${end}% of the book`) })),
    ...focus, who);
  meetingBody.replaceChildren(el("div", { class: "mt-top" }, back, null), main);
}

// What the meeting asks for: a quote and any tasks. Before the day a quote is
// something to bring; on the day it is a hidden stack, until a moderator shows
// it; once shown it is a deck, one quote at a time. A past meeting's quotes are
// always out. The tasks come under the quote.
function askBlocks(m, today, past, plan) {
  return [...(m.ask === "quote" ? quoteBlocks(m, today, past, plan) : []), taskCard(m)].filter(Boolean);
}
function quoteBlocks(m, today, past, plan) {
  // A past meeting's quotes are always out. On the day a moderator can put them away again.
  if (m.shown || past) return [...quoteDeck(m), plan && today && m.shown ? el("div", { class: "hq-hide" }, mtButton("Hide quotes", { cls: "quiet", key: "meet-hide", onclick: () => hideQuotes(m) })) : null].filter(Boolean);
  return [today ? quoteStack(m, plan, past) : bringCard(m)];
}

// A person's initials, or "All" for a task that is everyone's.
const taskAvatar = (t, big = false) => el("span", { class: "mt-ini" + (big ? " big" : "") + (t.member_id ? "" : " all"), "aria-hidden": "true", text: t.member_id ? initials(t.name || "?") : "All" });

function taskCard(m) {
  const tasks = meetTasks(m);
  if (!tasks.length) return null;
  return el("section", { class: "mt-card mt-tasks", "aria-label": tasks.length > 1 ? "Tasks" : "Task" },
    el("p", { class: "mt-label", text: tasks.length > 1 ? "Tasks" : "A task" }),
    el("ul", { class: "mt-task-list" }, ...tasks.map((t) => el("li", { class: "mt-task-row" + (taskForMe(t) ? " mine" : "") },
      taskAvatar(t),
      el("div", { class: "mt-task-body" },
        el("b", { text: taskWho(t) }),
        t.text ? el("p", { text: t.text }) : el("p", { class: "mt-task-blank", text: "Has a task" }))))));
}


// The marks hug the words: the opening one hangs in the margin before the first
// word, the closing one sits right after the last, never alone on a line.
function wrapQuote(text, cls) {
  const t = text.trim();
  const cut = t.lastIndexOf(" ");
  const head = cut > 0 ? t.slice(0, cut + 1) : "";
  const last = cut > 0 ? t.slice(cut + 1) : t;
  return el("blockquote", { class: "wq " + cls },
    el("span", { class: "wq-open", "aria-hidden": "true", text: "\u201C" }), head,
    el("span", { class: "wq-tail" }, last, el("span", { class: "wq-close", "aria-hidden": "true", text: "\u201D" })));
}

const quoteMarks = (text) => el("p", { class: "mt-ask-title" }, quoteIcon(), el("span", { text }), quoteIcon(true));

function bringCard(m) {
  if (m.mine && state.member) return ownQuoteCard(m, "Your quote for the meeting");
  return el("section", { class: "mt-card mt-ask" },
    el("p", { class: "mt-label", text: "Everyone brings" }),
    quoteMarks("A quote"),
    el("p", { class: "mt-ask-text", text: "A line that stayed with you, to read out at the meeting." }),
    state.member ? mtButton("Add your quote", { cls: "pri", key: "meet-quote", onclick: () => openMeetView({ kind: "quote", id: m.id }) }) : null);
}

// Your own quote, shown as it will be read out, with a pencil to change it.
const ownQuotes = new Map();
function ownQuoteCard(m, label) {
  let q = ownQuotes.get(m.id);
  if (q === undefined) {
    ownQuotes.set(m.id, null);
    db.rpc("session_quotes", { p_session: m.id }).then(({ data }) => { ownQuotes.set(m.id, (data || []).find((x) => x.mine) || null); renderMeeting(); });
  }
  const edit = el("button", { class: "oq-edit", type: "button", "data-key": "meet-quote", "aria-label": "Edit your quote", onclick: () => editOwnQuote(m) }, pencilIcon());
  return el("section", { class: "oq", "aria-label": label },
    el("p", { class: "mt-label", text: label }),
    el("figure", { class: "oq-card" }, edit,
      q ? wrapQuote(q.text, "oq-text" + (q.text.length > 140 ? " long" : "")) : el("div", { class: "oq-skel" }),
      q?.page ? el("figcaption", { class: "oq-by", text: `p. ${q.page}` }) : null));
}

async function editOwnQuote(m) {
  const { data } = await db.rpc("session_quotes", { p_session: m.id });
  const own = (data || []).find((q) => q.mine);
  openMeetView({ kind: "quote", id: m.id, editing: true, text: own?.text || "", page: own?.page ?? "" });
}


// Quotes still hidden: two blurred, redacted quotes stand for all of them, with
// the count below. A moderator shows them at the meeting with one tap; Hide
// quotes puts them away again, so it needs no confirm.
function hiddenQuotes(n) {
  const widths = [[92, 70], [84, 96, 40]];
  return el("div", { class: "hq" + (n ? "" : " empty"), "aria-hidden": "true" },
    ...widths.map((lines, i) => el("div", { class: "hq-q", style: `--d: ${i * 60}ms` },
      el("span", { class: "hq-mark", text: "\u201C" }),
      el("div", { class: "hq-lines" }, ...lines.map((w) => el("i", { style: `width: ${w}%` }))))));
}

function quoteStack(m, plan, past) {
  const n = m.quotes || 0;
  return el("section", { class: "mt-stackwrap", "aria-label": "Quotes" },
    hiddenQuotes(n),
    el("p", { class: "hq-cap", text: n === 0 ? "No quotes yet" : n === 1 ? "One quote, hidden" : `${n} quotes, hidden` }),
    plan && n ? el("div", { class: "mt-reveal" }, mtButton("Show quotes", { cls: "pri", key: "meet-reveal", onclick: () => showQuotes(m) })) : null,
    !plan && n ? el("p", { class: "mt-hint", text: "A moderator shows them at the meeting." }) : null,
    state.member && !past ? (m.mine ? ownQuoteCard(m, "Yours") : mtButton("Add your quote", { cls: "wide", key: "meet-quote", onclick: () => openMeetView({ kind: "quote", id: m.id }) })) : null);
}

async function hideQuotes(m) {
  const { error } = await db.rpc("hide_quotes", { p_session: m.id });
  if (error) { toast("Couldn't hide the quotes. Try again."); return; }
  quotesBy.delete(m.id);
  await loadMeetings();
  render();
}

async function showQuotes(m) {
  const { error } = await db.rpc("show_quotes", { p_session: m.id });
  if (error) { toast("Couldn't show the quotes. Try again."); renderMeeting(); return; }
  quotesBy.delete(m.id);
  deckEnter = m.id;
  state.quoteIx = 0;
  await loadMeetings();
  render();
}

// The quotes, one at a time. Each rises in with its own small reveal and the one
// before it blurs away. Changing quote only flips classes, so it can be
// interrupted at any moment and the transitions turn around from where they are.
function quoteDeck(m) {
  const quotes = quotesBy.get(m.id);
  if (!quotes) {
    if (!quotesLoading.has(m.id)) {
      quotesLoading.add(m.id);
      db.rpc("session_quotes", { p_session: m.id }).then(({ data, error }) => {
        quotesLoading.delete(m.id);
        if (error) return;
        quotesBy.set(m.id, data || []);
        renderMeeting();
      });
    }
    return [el("section", { class: "mdeck", "aria-busy": "true", "aria-label": "Quotes" }, el("div", { class: "mdeck-stage mdeck-skel" }))];
  }
  const n = quotes.length;
  if (!n) return [el("p", { class: "mt-hint", text: "No quotes were added." })];
  let ix = Math.min(Math.max(state.quoteIx ?? 0, 0), n - 1);
  const enter = deckEnter === m.id && !reduceMotion.matches;
  if (deckEnter === m.id) deckEnter = null;

  const cards = quotes.map((q) => el("figure", { class: "mq", "aria-hidden": "true" },
    wrapQuote(q.text, "mq-text wq" + (q.text.length > 140 ? " long" : q.text.length > 80 ? " mid" : "")),
    el("figcaption", { class: "mq-by" }, el("b", { text: q.mine ? "You" : q.name }), q.page ? ` · p. ${q.page}` : "")));
  const stage = el("div", { class: "mdeck-stage", "aria-live": "polite" }, ...cards);
  const dots = n <= 8 ? quotes.map((_, k) => el("button", { class: "mdeck-dot", type: "button", "aria-label": `Quote ${k + 1} of ${n}`, onclick: () => set(k) }, el("i"))) : [];
  const prev = el("button", { class: "mdeck-arrow", type: "button", "aria-label": "Previous quote", onclick: () => set(ix - 1) }, svgIcon(ICONS.back, 18, 1.8));
  const next = el("button", { class: "mdeck-arrow pri", type: "button", "aria-label": "Next quote", onclick: () => set(ix + 1) }, svgIcon("M6 3.5L10.5 8 6 12.5", 18, 1.8));
  const count = el("span", { class: "mt-count", "aria-hidden": "true" });

  function set(k) {
    ix = Math.min(Math.max(k, 0), n - 1);
    state.quoteIx = ix;
    cards.forEach((c, j) => { c.classList.toggle("on", j === ix); c.classList.toggle("past", j < ix); c.setAttribute("aria-hidden", String(j !== ix)); });
    dots.forEach((d, j) => d.classList.toggle("on", j === ix));
    prev.disabled = ix === 0;
    next.disabled = ix === n - 1;
    count.textContent = `${ix + 1} of ${n}`;
  }
  // Swipe on touch; the buttons and dots cover the rest.
  let x0 = null, y0 = 0;
  stage.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") { x0 = e.clientX; y0 = e.clientY; } });
  stage.addEventListener("pointerup", (e) => {
    if (x0 == null) return;
    const dx = e.clientX - x0, dy = e.clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) set(ix + (dx < 0 ? 1 : -1));
  });
  stage.addEventListener("pointercancel", () => { x0 = null; });

  if (enter) { prev.disabled = next.disabled = true; requestAnimationFrame(() => requestAnimationFrame(() => set(ix))); } else set(ix);
  return [
    el("section", { class: "mdeck", "aria-label": "Quotes" },
      el("div", { class: "mdeck-head" }, el("h2", { class: "mt-label", text: n === 1 ? "The quote" : "The quotes" }), n > 1 ? count : null),
      stage,
      n > 1 ? el("div", { class: "mdeck-nav" }, prev, el("div", { class: "mdeck-dots" }, ...dots), next) : null),
  ];
}

// "2026-12-18T19:00" for a datetime-local field, in local time.
function localInput(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

let meetMembers = null;
async function loadMeetMembers() {
  if (meetMembers) return meetMembers;
  const { data, error } = await db.rpc("session_members", { p_club: clubId() });
  if (error) return [];
  meetMembers = data || [];
  return meetMembers;
}

// Where a new meeting starts and how far it reads, in the chosen unit: just
// after the last meeting of that unit, as long as that one was. With none
// before, about a quarter of the book in pages (a tidy number), else empty.
// Pages never go past the book's last page.
function planStart(list, unit, pages) {
  const prev = list.filter((m) => m.unit === unit).pop();
  const from = prev ? prev.to_n + 1 : 1;
  let len = null;
  if (prev) len = prev.to_n - meetFrom(prev, list.indexOf(prev), list) + 1;
  else if (unit === "pages" && pages) { const q = pages / 4, step = q >= 50 ? 10 : 5; len = Math.max(step, Math.round(q / step) * step); }
  if (!(len >= 1)) return { from, to: "" };
  const to = unit === "pages" && pages ? Math.min(from + len - 1, pages) : from + len - 1;
  return { from, to: to >= from ? to : "" };
}

// The next meeting's day: the last one's weekday and time, as far on as the
// last two were apart (14 days with just one), and never already past.
function planWhen(list) {
  const last = list[list.length - 1];
  if (!last) { const d = new Date(); d.setDate(d.getDate() + 14); d.setHours(19, 0, 0, 0); return d; }
  const prev = list[list.length - 2];
  let gap = prev ? Math.round((dayStart(new Date(last.meets_at)) - dayStart(new Date(prev.meets_at))) / 86400000) : 14;
  if (gap < 1) gap = 14;
  if (gap >= 7) gap = Math.round(gap / 7) * 7; // a week day stays a week day
  const step = (d) => { const n = new Date(d); n.setDate(n.getDate() + gap); return n; };
  let when = step(new Date(last.meets_at));
  while (when < new Date()) when = step(when);
  return when;
}

// The highest To there can be: the book's last page, while reading pages.
const planMax = (d, book, from) => (d.unit === "pages" && book.pages >= from ? book.pages : null);
// Nobody reads past this many pages or chapters; the database refuses more (20261216000200_input-limits.sql).
const MAX_PAGES = 20000, MAX_CHAPTERS = 999;
const planCap = (d) => (d.unit === "chapters" ? MAX_CHAPTERS : MAX_PAGES);
// A number field holds only as many digits as its top value has, so a long run of 9s can't be typed or pasted.
const capDigits = (input, max) => {
  const room = String(max).length;
  if (input.value.length > room) input.value = input.value.slice(0, room);
  return input.value;
};

// From moved: To keeps its distance from From until the person has typed in To
// themselves. Either way To never sits below From. Says whether To changed.
function planFollow(d, book) {
  const from = parseInt(d.from, 10);
  if (!(from >= 1)) return false;
  if (!d.toTouched && d.span != null) {
    const max = planMax(d, book, from);
    d.to = String(Math.min(from + d.span, max ?? Infinity));
    return true;
  }
  if (parseInt(d.to, 10) < from) { d.to = String(from); return true; }
  return false;
}

// From was left: pull it back inside the book. Gives the hint to show.
function planSettleFrom(d, book) {
  const from = parseInt(d.from, 10);
  if (Number.isNaN(from)) return "";
  const top = d.unit === "pages" && book.pages > 0 ? book.pages : planCap(d);
  if (from > top) { d.from = String(top); return d.unit === "pages" && book.pages > 0 ? `The book ends at page ${top}` : `Up to ${top.toLocaleString("en-GB")}`; }
  return "";
}

// To was left: pull it back inside From and the last page. Gives the hint to show.
function planSettleTo(d, book) {
  const from = parseInt(d.from, 10), to = parseInt(d.to, 10);
  if (Number.isNaN(to)) return "";
  const low = from >= 1 ? from : 1;
  if (to < low) { d.to = String(low); return from >= 1 ? "To starts at From" : "To starts at 1"; }
  const max = planMax(d, book, low);
  if (max && to > max) { d.to = String(max); return `The book ends at page ${max}`; }
  if (to > planCap(d)) { d.to = String(planCap(d)); return `Up to ${planCap(d).toLocaleString("en-GB")}`; }
  return "";
}

// What the plan screen starts with: the meeting being changed, or a new one
// that picks up where the last left off (From after the last To, the same
// length, the next day on the same rhythm).
function planDefaults(book, editing) {
  const list = state.meetings;
  const last = list[list.length - 1];
  const when = editing ? new Date(editing.meets_at) : planWhen(list);
  const src = editing || {};
  const unit = src.unit || last?.unit || "pages";
  const start = editing ? null : planStart(list, unit, book.pages);
  const from = editing ? meetFrom(editing, list.indexOf(editing), list) : start.from;
  const to = editing ? src.to_n ?? "" : start.to;
  // The pages a chapters meeting reads: its own, or just after the last chapters meeting's.
  const lastPages = [...list].reverse().map(meetPages).find(Boolean);
  const pFrom = editing ? editing.from_page ?? "" : lastPages ? lastPages[1] + 1 : "";
  return {
    when: localInput(when),
    unit,
    from,
    to,
    pFrom,
    // Where: its own, or where the last meeting was (a club tends to meet in the same place).
    place: editing ? editing.place || "" : [...list].reverse().find((x) => x.place)?.place || "",
    pTo: editing ? editing.to_page ?? "" : "",
    // How far To sits from From while the person leaves To alone; an existing meeting keeps its own.
    span: typeof to === "number" ? to - from : null,
    toTouched: !!editing,
    fromTouched: !!editing,
    // The items: a quote everyone brings, and tasks (member "" is everyone).
    quote: src.ask === "quote",
    tasks: (src.tasks || []).map((t) => ({ member: t.member_id || "", name: t.name || "", text: t.text || "" })),
  };
}

// Repeat: plan a run of meetings in one go. Nothing is stored about the
// repeat; each meeting is saved as an ordinary one. [value, label, days apart]
const REPEATS = [["once", "Once", 0], ["weekly", "Weekly", 7], ["every2", "2 weeks", 14], ["every4", "4 weeks", 28]];
const REPEAT_SAID = { weekly: "Weekly", every2: "Every other week", every4: "Every 4 weeks" };
const REPEAT_LONG = { weekly: "Every week", every2: "Every other week", every4: "Every 4 weeks" };

// The meetings a draft asks for: From and To describe the first, each later
// one reads the same amount right after the one before. With the page count
// known, the last one ends on the book's last page. Returns { rows, count,
// max } or { hint } when the draft can't be spread out yet.
function planRun(book, d) {
  const days = REPEATS.find(([v]) => v === d.repeat)?.[2];
  const when = d.when ? new Date(d.when) : null;
  const last = state.meetings[state.meetings.length - 1];
  const from = parseInt(d.from, 10) || (last && last.unit === d.unit ? last.to_n + 1 : 1);
  const to = parseInt(d.to, 10);
  if (!days || !when || Number.isNaN(+when)) return { hint: "Pick a day and time to see the dates." };
  if (!to || to < from) return { hint: `Say which ${d.unit === "chapters" ? "chapter" : "page"} to read to.` };
  const size = to - from + 1;
  if (to > planCap(d)) return { hint: "That reaches further than a book goes." };
  const known = d.unit === "pages" && book.pages > 0 ? book.pages : 0;
  const fit = known ? Math.ceil((known - from + 1) / size) : 12;
  if (known && fit < 2) return { hint: "That already reaches the end of the book." };
  const max = Math.min(12, fit);
  const count = Math.min(max, Math.max(2, d.count || (known ? fit : 4)));
  // Whole days on the local date, so 19:00 stays 19:00 across a clock change.
  const rows = Array.from({ length: count }, (_, i) => {
    const start = from + i * size;
    const end = known && i === count - 1 ? known : start + size - 1;
    return { at: new Date(when.getFullYear(), when.getMonth(), when.getDate() + i * days, when.getHours(), when.getMinutes()),
      unit: d.unit, from_n: start, to_n: end, end: Boolean(known) && i === count - 1 };
  });
  if (rows[rows.length - 1].to_n > planCap(d)) return { hint: "That reaches further than a book goes. Try fewer meetings." };
  return { rows, count, max };
}

// Plan a meeting, or change one.
function renderPlanSheet(book, view) {
  const list = state.meetings;
  const editing = view.id ? list.find((m) => m.id === view.id) : null;
  if (view.id && !editing) { backToMeetings(); return; }
  if (!view.draft) view.draft = planDefaults(book, editing);
  const d = view.draft;
  if (!editing) d.repeat ||= "once";
  view.typing = true;
  const msg = el("p", { class: "field-error meet-msg", role: "status", text: view.error || "" });
  // One pill slides under the chosen option. Picking changes the draft and the
  // buttons in place (no redraw), so the pill can travel and focus stays put.
  const seg = (opts, key, onPick) => {
    const at = Math.max(0, opts.findIndex(([value]) => value === d[key]));
    const group = el("div", { class: "seg seg-slide", role: "group", style: `--i: ${at}; --n: ${opts.length}` },
      el("span", { class: "seg-thumb", "aria-hidden": "true" }),
      ...opts.map(([value, label], i) => el("button", { type: "button", "aria-pressed": String(d[key] === value),
        onclick: (e) => {
          d[key] = value;
          group.style.setProperty("--i", i);
          for (const b of group.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === e.currentTarget));
          onPick?.();
        } }, label)));
    return group;
  };
  // From and To: To follows From and stays inside From and the last page. It is
  // corrected when left, not while typing ("1" on the way to "120" is fine).
  const nums = {};
  const hint = el("p", { class: "meet-hint", id: "meet-hint", role: "status" });
  let hintTimer;
  const say = (text) => {
    clearTimeout(hintTimer);
    hint.textContent = text;
    if (!text) return;
    if (!reduceMotion.matches) hint.animate({ opacity: [0, 1] }, { duration: 140, easing: "ease-out" });
    hintTimer = setTimeout(() => { hint.textContent = ""; }, 4000);
  };
  const bounds = () => {
    const from = parseInt(d.from, 10), max = planMax(d, book, from >= 1 ? from : 1);
    nums.to.min = from >= 1 ? from : 1;
    nums.to.max = max || planCap(d);
    nums.from.max = d.unit === "pages" && book.pages > 0 ? book.pages : planCap(d);
    finishSync();
  };
  let fresh = false; // so the click that focuses To doesn't undo the selection
  const num = (key, label) => el("label", { class: "meet-num" }, label,
    nums[key] = el("input", { type: "number", inputmode: "numeric", min: "1", value: String(d[key] ?? ""), "aria-describedby": "meet-hint",
      oninput: (e) => {
        d[key] = capDigits(e.target, planCap(d));
        d[key + "Touched"] = true;
        say("");
        if (key === "from" && planFollow(d, book)) nums.to.value = d.to;
        bounds();
        showRun();
      },
      onchange: key === "to" ? () => { say(planSettleTo(d, book)); nums.to.value = d.to; bounds(); showRun(); }
        : () => {
          const note = planSettleFrom(d, book);
          nums.from.value = d.from;
          planFollow(d, book);
          const toNote = planSettleTo(d, book);
          say(note || toNote);
          nums.to.value = d.to; bounds(); showRun();
        },
      onfocus: key === "to" ? (e) => { e.target.select(); fresh = true; } : null,
      onmouseup: key === "to" ? (e) => { if (fresh) e.preventDefault(); fresh = false; } : null }));
  // Pages and chapters count differently: a new meeting starts over in the new unit.
  const unitPicked = () => {
    if (!editing) {
      const start = planStart(list, d.unit, book.pages);
      if (!d.fromTouched) d.from = start.from;
      d.span = typeof start.to === "number" ? start.to - start.from : null;
      if (!d.toTouched) d.to = "";
      planFollow(d, book);
      nums.from.value = d.from;
      nums.to.value = d.to;
    }
    bounds();
  };
  // Repeat: the dates and pages of every meeting, worked out from the draft.
  // Typing only rewrites the text in the rows; rows ease in when you pick
  // Repeat or change How many, never on a keystroke.
  const runSlot = el("div", { class: "meet-run-slot" });
  const saveBtn = el("button", { class: "btn btn-primary", type: "submit", disabled: view.saving || null }, "Save");
  let run = null;
  const buildRun = (enter) => {
    const head = el("p", { class: "meet-run-head", "aria-live": "polite" });
    const shown = el("span", { class: "meet-count" });
    const step = (by, label, sign) => el("button", { type: "button", class: "meet-step-btn", "aria-label": label, text: sign,
      onclick: () => {
        const now = planRun(book, d);
        if (!now.rows) return;
        const to = now.count + by;
        if (to < 2 || to > now.max) return;
        d.count = to;
        showRun(true);
      } });
    const less = step(-1, "Fewer meetings", "\u2212"), more = step(1, "More meetings", "+");
    const list = el("ol", { class: "meet-run-list" });
    const note = el("p", { class: "meet-run-note", text: "Tasks are for the first meeting." });
    run = { head, shown, less, more, list, note,
      node: el("div", { class: "meet-run" + (enter ? " settle-in" : "") },
        el("div", { class: "meet-how" }, el("span", { class: "meet-field-label", text: "How many" }),
          el("div", { class: "meet-stepper" }, less, shown, more)),
        head, list, note) };
    return run.node;
  };
  const showRun = (enter = false, inside = false) => {
    if (!run) return;
    const plan = planRun(book, d);
    const rows = plan.rows || [];
    const fill = () => {
      run.head.textContent = plan.rows ? `${REPEAT_SAID[d.repeat]}, ${plan.count} meetings` : plan.hint;
      run.shown.textContent = plan.rows ? String(plan.count) : "\u2013";
      run.less.setAttribute("aria-disabled", String(!plan.rows || plan.count <= 2));
      run.more.setAttribute("aria-disabled", String(!plan.rows || plan.count >= plan.max));
      run.note.hidden = !(plan.rows && d.tasks.length);
      saveBtn.textContent = plan.rows ? `Plan ${plan.count} meetings` : "Save";
      while (run.list.children.length > rows.length) run.list.lastChild.remove();
      rows.forEach((r, i) => {
        let li = run.list.children[i];
        if (!li) {
          li = el("li", { class: "meet-run-row" + (enter ? " settle-in" : "") }, el("span", { class: "meet-run-when" }), el("span", { class: "meet-run-range" }));
          run.list.append(li);
        }
        const when = `${meetDate.format(r.at)} \u00b7 ${meetTime.format(r.at)}`;
        const range = meetRange(r, 0, [r]) + (r.end ? " \u00b7 the end" : "");
        if (li.firstChild.textContent !== when) li.firstChild.textContent = when;
        if (li.lastChild.textContent !== range) li.lastChild.textContent = range;
      });
    };
    if (inside || run.list.children.length === rows.length) fill(); else resizeSheet(fill);
  };
  // Choosing Repeat opens the stepper and list; Once closes them again.
  const pickRepeat = () => resizeSheet(() => {
    showPages();
    if (d.repeat === "once") { run = null; saveBtn.textContent = "Save"; runSlot.replaceChildren(); return; }
    // An empty To is filled in (about a quarter of the book), so there is something to spread out.
    if (!parseInt(d.to, 10) && d.unit === "pages" && book.pages > 0) {
      const from = parseInt(d.from, 10) || 1;
      d.to = String(Math.min(book.pages, from - 1 + Math.ceil(book.pages / 4)));
      nums.to.value = d.to;
    }
    if (!run) runSlot.replaceChildren(buildRun(true));
    showRun(true, true);
  });

  // Finish book: To becomes the book's last page, so nobody has to look it up. It reads as set whenever To
  // is already the last page, which is what a new meeting that reaches the end starts with.
  const lastPage = () => (d.unit === "pages" && Number(book.pages) > 0 ? Number(book.pages) : 0);
  const finishSub = el("small");
  const finishBtn = el("button", { type: "button", class: "meet-toggle", "data-key": "meet-finish-book", "aria-pressed": "false",
    onclick: () => {
      const last = lastPage();
      if (!last) return;
      d.toTouched = true;
      if (parseInt(d.to, 10) === last) {
        // Off: back to what To was, or empty for the person to fill in.
        const before = parseInt(d.toBefore, 10);
        d.to = before >= 1 && before < last ? String(before) : "";
        nums.to.value = d.to;
        if (!d.to) nums.to.focus({ preventScroll: true });
      } else {
        d.toBefore = d.to;
        d.to = String(last);
        nums.to.value = d.to;
      }
      say("");
      bounds();
      showRun();
    } },
    el("span", { class: "meet-toggle-text" }, el("b", { text: "Finish book" }), finishSub), checkIcon());
  const finishRow = el("div", { class: "meet-finish" }, finishBtn);
  const finishSync = () => {
    const last = lastPage();
    finishRow.hidden = !last;
    if (!last) return;
    finishBtn.setAttribute("aria-pressed", String(parseInt(d.to, 10) === last));
    finishSub.textContent = `The last meeting: reads to page ${last}, the end`;
  };

  // Chapters: which pages they are on, so the meeting can show how far into the book it reaches. Only for one
  // meeting at a time (a repeat has no pages to name), and only when the pages can be saved.
  const pageInput = (key, label, ph) => el("label", { class: "meet-num" }, label,
    el("input", { type: "number", inputmode: "numeric", min: "1", max: String(book.pages > 0 ? book.pages : MAX_PAGES), placeholder: ph, value: String(d[key] ?? ""),
      oninput: (e) => { d[key] = capDigits(e.target, book.pages > 0 ? book.pages : MAX_PAGES); } }));
  const pagesField = el("div", { class: "meet-field meet-pages" },
    el("span", { class: "meet-field-label" }, "On pages ", el("span", { class: "optional", text: "(optional)" })),
    el("div", { class: "meet-nums" }, pageInput("pFrom", "From page", "173"), pageInput("pTo", "To page", "229")),
    el("p", { class: "meet-hint", text: "So the meeting can show how far into the book it reaches." }));
  const showPages = () => { pagesField.hidden = !(pagesReady && d.unit === "chapters" && (editing || d.repeat === "once")); };
  showPages();

  // Items: a quote everyone brings, and any number of tasks, each for one person or for everyone.
  const quoteToggle = el("button", { type: "button", class: "meet-toggle", "data-key": "meet-quote-toggle", "aria-pressed": String(d.quote),
    onclick: () => { d.quote = !d.quote; quoteToggle.setAttribute("aria-pressed", String(d.quote)); } },
    el("span", { class: "meet-toggle-text" }, el("b", { text: "A quote" }), el("small", { text: "Everyone brings one to read out" })), checkIcon());
  const taskList = el("ul", { class: "meet-tasks" });
  const MAX_TASKS = 8;
  const addTask = el("button", { type: "button", class: "btn btn-quiet meet-add-task", "data-key": "meet-add-task",
    onclick: () => {
      const t = { member: "", name: "", text: "" };
      resizeSheet(() => { d.tasks.push(t); drawTasks(t); });
      // Touch screens skip focus so the keyboard doesn't cover the form.
      if (matchMedia("(hover: hover)").matches) taskList.lastElementChild?.querySelector("input")?.focus({ preventScroll: true });
    } }, svgIcon(ICONS.plus, 16, 1.8), "Add a task");
  const taskRow = (t, enter) => {
    const who = el("select", { "aria-label": "Who", onchange: (e) => { t.member = e.target.value; } });
    const fillWho = (members) => {
      who.replaceChildren(el("option", { value: "", text: "Everyone" }), ...members.map((p) => el("option", { value: p.id, text: p.name })));
      // Someone who has since left the club stays chosen, under the name they had.
      if (t.member && !members.some((p) => p.id === t.member)) who.append(el("option", { value: t.member, text: t.name || "Former member" }));
      who.value = t.member;
    };
    fillWho(meetMembers || []);
    if (!meetMembers) loadMeetMembers().then((m) => { if (state.meetView === view && who.isConnected) fillWho(m); });
    return el("li", { class: "meet-task" + (enter ? " settle-in" : "") },
      el("div", { class: "meet-task-top" }, who,
        el("button", { type: "button", class: "meet-task-x", "aria-label": "Remove this task",
          onclick: () => resizeSheet(() => { d.tasks.splice(d.tasks.indexOf(t), 1); drawTasks(); showRun(false, true); }) },
        svgIcon("M4 4l8 8M12 4l-8 8", 16, 1.8))),
      el("input", { type: "text", maxlength: "80", value: t.text, "aria-label": "To do", placeholder: "What to do, like Lead the talk",
        oninput: (e) => { t.text = e.target.value; } }));
  };
  // `fresh` is the task just added: it eases in, the rest are drawn as they are.
  const drawTasks = (fresh) => {
    taskList.replaceChildren(...d.tasks.map((t) => taskRow(t, t === fresh)));
    addTask.hidden = d.tasks.length >= MAX_TASKS;
    showRun(false, true);
  };
  drawTasks();

  // The short labels fit four across; the buttons say the whole thing to a screen reader.
  const repeatSeg = seg(REPEATS.map(([v, label]) => [v, label]), "repeat", pickRepeat);
  repeatSeg.querySelectorAll("button").forEach((b, i) => { if (i) b.setAttribute("aria-label", REPEAT_LONG[REPEATS[i][0]]); });

  let removing = view.removing;
  const remove = editing ? el("button", { class: "btn btn-quiet meet-remove", type: "button", "data-key": "meet-remove",
    onclick: () => {
      if (!view.removing) { view.removing = true; renderPlanSheet(book, view); return; }
      removeMeeting(book, editing, view);
    } }, removing ? "Remove it?" : "Remove") : null;

  byId("sheet-body").replaceChildren(
    el("form", { class: "meet-form", onsubmit: (e) => { e.preventDefault(); saveMeeting(book, editing, view); } },
      el("h2", { id: "sheet-title", tabindex: "-1", text: editing ? "Meeting" : "Next meeting" }),
      el("label", {}, "When", el("input", { type: "datetime-local", required: true, min: "2020-01-01T00:00", max: "2099-12-31T23:59", value: d.when,
        oninput: (e) => { d.when = e.target.value; showRun(); } })),
      placeReady ? el("label", {}, el("span", {}, "Where ", el("span", { class: "optional", text: "(optional)" })),
        el("input", { type: "text", class: "meet-place", "data-key": "meet-place", maxlength: "120", autocomplete: "off", enterkeyhint: "done",
          placeholder: "Sara's flat, or Café Rosa, Storgatan 4", value: d.place, oninput: (e) => { d.place = e.target.value; } })) : null,
      editing ? null : el("div", { class: "meet-field" }, el("span", { class: "meet-field-label", text: "Repeat" }), repeatSeg),
      el("div", { class: "meet-field" }, el("span", { class: "meet-field-label", text: "Read" }),
        seg([["pages", "Pages"], ["chapters", "Chapters"]], "unit", () => { unitPicked(); showPages(); showRun(); }),
        el("div", { class: "meet-nums" }, num("from", "From"), num("to", "To")), hint, finishRow, runSlot),
      pagesField,
      el("div", { class: "meet-field" }, el("span", { class: "meet-field-label", text: "Items" }), quoteToggle, taskList, addTask),
      msg,
      el("div", { class: "form-actions meet-actions" }, remove,
        el("button", { class: "btn btn-quiet", type: "button", onclick: backToMeetings }, "Cancel"),
        saveBtn),
    ),
  );
  bounds();
  // Drawn with the screen when Repeat is already chosen (after a failed save).
  if (!editing && d.repeat !== "once") { runSlot.append(buildRun(false)); showRun(); }
}

async function saveMeeting(book, editing, view) {
  const d = view.draft;
  const from = parseInt(d.from, 10) || null;
  const to = parseInt(d.to, 10);
  const when = d.when ? new Date(d.when) : null;
  const fail = (text) => { view.error = text; renderPlanSheet(book, view); };
  if (!when || Number.isNaN(+when)) return fail("Pick a day and time.");
  if (!to || to < 1) return fail(`Say which ${d.unit === "chapters" ? "chapter" : "page"} to read to.`);
  if (when.getFullYear() < 2020 || when.getFullYear() > 2099) return fail("Pick a day that's coming up.");
  if (to > planCap(d) || (from && from > planCap(d))) return fail(`${d.unit === "chapters" ? "Chapters go up to 999." : "Pages go up to 20,000."}`);
  if (d.unit === "pages" && book.pages > 0 && to > book.pages) return fail(`The book ends at page ${book.pages}.`);
  if (from && from > to) return fail("From comes before To.");
  if (d.tasks.some((t) => !t.member && !t.text.trim())) return fail("Say what everyone should do.");
  if (d.unit === "chapters" && (editing || d.repeat === "once") && (parseInt(d.pFrom, 10) || parseInt(d.pTo, 10))) {
    const a = parseInt(d.pFrom, 10), b = parseInt(d.pTo, 10);
    if (!(a >= 1) || !(b >= 1)) return fail("Give both pages, or leave them empty.");
    if (a > b) return fail("From page comes before To page.");
    if (book.pages > 0 && b > book.pages) return fail(`The book ends at page ${book.pages}.`);
  }
  view.error = "";
  view.saving = true;
  renderPlanSheet(book, view);
  const save = (row, first) => db.rpc("save_session", {
    p_session: editing?.id ?? null, p_book: book.id, p_meets_at: row.at.toISOString(), p_unit: d.unit,
    p_from: row.from, p_to: row.to, p_quote: d.quote,
    // The tasks are for the first meeting of a run; the quote is asked at every one.
    p_tasks: first ? d.tasks.map((t) => ({ member: t.member || null, text: t.text.trim() || null })) : [],
  });
  const run = !editing && d.repeat !== "once" ? planRun(book, d) : null;
  // A run goes one meeting at a time through the same rpc. If one fails, the
  // meetings that did save are on the list, so a retry only plans the missing ones.
  const rows = run?.rows || [{ at: when, from, to }];
  const have = (r) => state.meetings.some((m) => +new Date(m.meets_at) === +r.at && m.unit === d.unit && m.to_n === r.to_n);
  let error = null, done = 0, sid = null;
  const saved = [];
  for (const [i, r] of rows.entries()) {
    if (run && have(r)) { done++; continue; }
    ({ error, data: sid } = await save(run ? { at: r.at, from: r.from_n, to: r.to_n } : r, i === 0));
    if (error) break;
    saved.push(sid);
    done++;
  }
  // The place goes on separately, to every meeting that was just saved (a repeat meets in one place).
  let placeLost = false;
  const place = d.place.trim();
  if (placeReady && saved.length && (place || editing?.place)) {
    const results = await Promise.all(saved.map((id) => db.rpc("set_session_place", { p_session: id, p_place: place || null })));
    placeLost = results.some((r) => r.error) && !!place;
  }
  // The pages a chapters meeting reads go on separately (a changed meeting that no longer reads chapters clears them).
  let pagesLost = false;
  if (!error && !run && sid && pagesReady && (d.unit === "chapters" || editing?.from_page != null)) {
    const pFrom = d.unit === "chapters" ? parseInt(d.pFrom, 10) || null : null;
    const pTo = d.unit === "chapters" ? parseInt(d.pTo, 10) || null : null;
    const { error: pagesError } = await db.rpc("set_session_pages", { p_session: sid, p_from: pFrom, p_to: pTo });
    pagesLost = !!pagesError && (pFrom != null || pTo != null);
  }
  view.saving = false;
  if (error) {
    if (run) { await loadMeetings(); done = rows.filter(have).length; }
    if (run && done) return fail(`Planned ${done} of ${rows.length}. Try again to plan the rest.`);
    return fail(String(error.message).includes("NOT_ALLOWED") ? "Only moderators can plan meetings." : "Couldn't save. Try again.");
  }
  track("meeting_saved", { repeat: !!run, changed: !!editing });
  await loadMeetings();
  if (pagesLost) toast("Saved the meeting, but not its pages. Try again from Change.");
  else if (placeLost) toast("Saved the meeting, but not where it is. Try again from Change.");
  if (run) {
    const first = state.meetings.findIndex((m) => +new Date(m.meets_at) === +rows[0].at);
    if (first >= 0) state.meetSel = first;
    toast(`Planned ${rows.length} meetings`);
  }
  // Show the meeting that was planned or changed, then close back to the screen.
  const planned = state.meetings.findIndex((x) => +new Date(x.meets_at) === +rows[0].at);
  if (!run && planned >= 0) state.meetSel = planned;
  closeSheet();
  render();
}

async function removeMeeting(book, m, view) {
  const { error } = await db.rpc("remove_session", { p_session: m.id });
  if (error) { view.error = "Couldn't remove it. Try again."; view.removing = false; renderPlanSheet(book, view); return; }
  await loadMeetings();
  const next = nextMeetingIndex();
  state.meetSel = next < 0 ? Math.max(0, state.meetings.length - 1) : next;
  closeSheet();
  render();
}

// Bring a quote: write yours, and only then read everyone else's.
function renderQuoteSheet(book, view) {
  const m = state.meetings.find((x) => x.id === view.id);
  if (!m || m.ask !== "quote") { backToMeetings(); return; }
  // Open quotes: everyone's. Before that: yours alone, once it's in.
  const showList = m.shown || (m.mine && !view.editing);
  if (showList) {
    view.typing = false;
    if (!view.quotes) {
      db.rpc("session_quotes", { p_session: m.id }).then(({ data }) => {
        if (state.meetView !== view) return;
        view.quotes = data || [];
        renderQuoteSheet(book, view);
      });
    }
    const others = Math.max(0, m.quotes - 1);
    byId("sheet-body").replaceChildren(
      el("div", { class: "meet-quotes" },
        el("h2", { id: "sheet-title", text: m.shown ? "Quotes" : "Your quote" }),
        el("ol", { class: "quote-list", "aria-busy": view.quotes ? null : "true" },
          ...(view.quotes || []).map((q) => el("li", { class: "quote" + (q.mine ? " mine" : "") },
            el("blockquote", { text: q.text }),
            el("p", { class: "quote-by", text: [q.mine ? "You" : q.name, q.page ? `p. ${q.page}` : null].filter(Boolean).join(" · ") })))),
        !m.shown && others ? el("p", { class: "quote-waiting" },
          el("span", { class: "quote-faces", "aria-hidden": "true" },
            ...(m.quoted_by || []).filter((n) => n !== state.member?.name).slice(0, 4).map((n) => el("span", { text: n.slice(0, 1).toUpperCase() }))),
          el("span", { text: others === 1 ? "1 more waiting" : `${others} more waiting` })) : null,
        el("div", { class: "form-actions meet-actions" },
          m.shown ? null : el("button", { class: "btn btn-quiet", type: "button", onclick: () => {
            const own = (view.quotes || []).find((q) => q.mine);
            slideSheetContent(1, () => {
              Object.assign(view, { editing: true, text: own?.text || "", page: own?.page ?? "" });
              renderQuoteSheet(book, view);
            });
          } }, "Change yours"),
          el("button", { class: "btn", type: "button", onclick: backToMeetings }, "Done")),
      ),
    );
    return;
  }
  view.typing = true;
  const msg = el("p", { class: "field-error meet-msg", role: "status", text: view.error || "" });
  byId("sheet-body").replaceChildren(
    el("form", { class: "meet-form", onsubmit: async (e) => {
        e.preventDefault();
        const text = (view.text || "").trim();
        if (!text) { view.error = "Write the quote first."; renderQuoteSheet(book, view); return; }
        const pageCap = book.pages > 0 ? book.pages : MAX_PAGES;
        if (parseInt(view.page, 10) > pageCap) { view.error = book.pages > 0 ? `The book ends at page ${book.pages}.` : "Pages go up to 20,000."; renderQuoteSheet(book, view); return; }
        const { error } = await db.rpc("set_quote", { p_session: m.id, p_text: text, p_page: parseInt(view.page, 10) || null });
        ownQuotes.delete(m.id);
        if (error) { view.error = "Couldn't add it. Try again."; renderQuoteSheet(book, view); return; }
        track("quote_saved");
        await loadMeetings();
        slideSheetContent(1, () => {
          Object.assign(view, { editing: false, quotes: null, error: "", typing: false });
          render();
          renderSheet();
        });
      } },
      el("h2", { id: "sheet-title", text: "Your quote" }),
      el("label", { class: "quote-field" }, el("span", { class: "sr-only", text: "Quote" }),
        el("textarea", { rows: "5", maxlength: "500", oninput: (e) => { view.text = e.target.value; } }, view.text || "")),
      el("label", { class: "meet-num quote-page" }, "Page",
        el("input", { type: "number", inputmode: "numeric", min: "1", max: String(book.pages > 0 ? book.pages : MAX_PAGES), value: String(view.page ?? ""),
          oninput: (e) => { view.page = capDigits(e.target, book.pages > 0 ? book.pages : MAX_PAGES); } })),
      !m.mine && m.quotes ? el("p", { class: "quote-waiting" },
        el("span", { class: "quote-faces", "aria-hidden": "true" },
          ...(m.quoted_by || []).slice(0, 4).map((n) => el("span", { text: n.slice(0, 1).toUpperCase() }))),
        el("span", { text: m.quotes === 1 ? "1 quote waiting" : `${m.quotes} quotes waiting` })) : null,
      msg,
      el("div", { class: "form-actions meet-actions" },
        el("button", { class: "btn btn-quiet", type: "button", onclick: () => {
          if (m.mine) slideSheetContent(-1, () => { view.editing = false; renderQuoteSheet(book, view); });
          else backToMeetings();
        } }, "Cancel"),
        el("button", { class: "btn btn-primary", type: "submit" }, m.mine ? "Save" : "Add quote")),
    ),
  );
}

function pencilIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "pencil-icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ["M10.5 2.5l3 3L6 13H3v-3z", "M9 4l3 3"]) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

function chooseCard() {
  const any = suggestions().length > 0;
  // Only moderators start the next book.
  if (!isModerator()) {
    return el("div", { class: "add-card choose-card choose-quiet", "data-id": "choose" },
      el("span", { text: `Nothing being read right now. The next book is picked from everyone's ${topWord()}.` }));
  }
  return el("button", {
    class: "add-card choose-card", type: "button", "data-id": "choose", "data-key": "choose",
    "aria-disabled": !state.canWrite || !any ? "true" : null,
    onclick: () => (state.canWrite && any ? openPicker() : null),
  },
    el("span", { class: "plus", "aria-hidden": "true", text: "+" }),
    el("span", { text: "Choose the next book" }),
  );
}

/* ---------- past suggestions ---------- */

// Starting a book moves the other suggestions here (`supabase/migrations/20261214001100_past-suggestions.sql`).
// Anyone can bring one back: it becomes their own suggestion again, so it needs a free one.
let pastOpen = false;
let pastSig = "";
function renderPast() {
  const list = pastSuggestions();
  $("past-section").hidden = list.length === 0;
  if (!list.length) { pastSig = ""; return; }
  $("past-count").textContent = String(list.length);
  const toggle = $("past-toggle");
  toggle.textContent = pastOpen ? "Hide" : "Show";
  toggle.setAttribute("aria-expanded", String(pastOpen));
  $("past").hidden = !pastOpen;
  // The covers are only rebuilt when one changed, so a redraw for another reason doesn't blink them.
  const sig = JSON.stringify(list.map((b) => [b.id, b.title, b.cover_url]));
  if (sig === pastSig) return;
  pastSig = sig;
  $("past-grid").replaceChildren(...list.map((book) => el("button", {
    class: "past-cover", type: "button", "data-id": book.id, "data-key": `open-${book.id}`,
    "aria-label": book.title, "aria-haspopup": "dialog",
    onclick: () => openSheet(book.id),
  }, bookCover(book, "cover cover-md", `past-${book.id}`))));
}

// What the book's sheet offers for a past suggestion. Bring back is open to any member; Remove only to
// whoever suggested it first and to moderators and organisers.
function pastActions(book, taken) {
  if (!state.canWrite && !canEdit(book)) return null;
  return el("div", { class: "sheet-actions past-sheet-actions" },
    taken && state.canWrite ? el("p", { class: "past-taken", text: bringBackLimitText("this one") }) : null,
    state.canWrite
      ? el("button", { class: "sheet-btn sheet-bring", type: "button", "data-key": "past-bring", disabled: taken,
          onclick: () => { closeSheet(); bringBack(book); } }, "Bring back as my suggestion")
      : null,
    canEdit(book)
      ? el("button", { class: "sheet-btn sheet-remove-past", type: "button", "data-key": "past-remove",
          onclick: () => { closeSheet(); removeBook(book); } }, "Remove")
      : null);
}

$("past-toggle").addEventListener("click", () => {
  pastOpen = !pastOpen;
  pastSig = "";
  renderPast();
  if (pastOpen) $("past").animate?.({ opacity: [0, 1], transform: ["translateY(-4px)", "none"] }, { duration: reduceMotion.matches ? 0 : 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
});

async function bringBack(book) {
  if (!state.canWrite || book.status !== "past") return;
  if (suggestionsUsedUp()) { toast(bringBackLimitText("one")); return; }
  const snapshot = state.books;
  // Optimistic: it is yours at once, as the database makes it.
  state.books = state.books.map((b) => (b.id === book.id ? { ...b, status: "suggested", added_by: state.me, created_at: new Date().toISOString(), pitch: isMine(b) ? b.pitch : null } : b));
  render();
  const { error } = await db.rpc("bring_back", { p_book: book.id });
  if (error) {
    state.books = snapshot;
    render();
    const msg = String(error.message);
    toast(msg.includes("ALREADY_SUGGESTED") ? bringBackLimitText("one")
      : msg.includes("NOT_PAST") ? "That book isn't in the past suggestions anymore."
      : "Couldn't bring the book back. Try again.");
    scheduleReload();
    return;
  }
  toast(`“${book.title}” is a suggestion again.`);
  scheduleReload();
}

function readTile(book) {
  const club = state.scores.get(book.id);
  const mine = state.myRatings.get(book.id);
  // The group score is the one thing the shelf shows, and only after you voted.
  const shown = scoresVisible(book.id);
  const score = shown && club
    ? el("p", { class: "tile-scores shelf-score" },
        starGlyph(),
        el("span", { class: "shelf-avg", text: oneDecimal(club.average) }),
        mine?.score != null ? el("span", { class: "shelf-mine", text: `you ${scoreText(mine.score)}` }) : null)
    : null;
  const hint = !shown && state.canWrite ? "Not rated yet" : null;
  const said = [
    `Open ${book.title}`,
    score ? `group score ${oneDecimal(club.average)}` : null,
    mine?.score != null ? `you rated it ${mine.score}` : null,
  ].filter(Boolean).join(", ");
  return holdCard(el("article", { class: "read-tile", "data-id": book.id },
    el("button", {
      class: "card-open", type: "button", "data-key": `open-${book.id}`,
      "aria-label": said, "aria-haspopup": "dialog",
      onclick: () => openSheet(book.id),
    }),
    bookCover(book, "cover cover-shelf"),
    el("div", { class: "read-text" },
      el("h3", { text: book.title }),
      score,
      hint ? el("p", { class: "tile-scores tile-hint", text: hint }) : null,
    ),
  ), book);
}

/* ---------- "I've read it" ---------- */

async function toggleMark(bookId, has) {
  if (!state.canWrite || state.pending.has("m" + bookId)) return;
  state.pending.add("m" + bookId);
  const before = state.marks;
  // Marking a book nobody had read yet puts the band on the cover: let it rise.
  if (!has && sheet.open && state.sheetId === bookId && !before.some((m) => m.book_id === bookId)) readersReveal = "rise now";
  state.marks = has
    ? state.marks.filter((m) => !(m.device_id === state.me && m.book_id === bookId))
    : [...state.marks, { device_id: state.me, book_id: bookId }];
  render();
  const { error } = has
    ? await db.from("read_marks").delete().match({ device_id: state.me, book_id: bookId })
    : await db.from("read_marks").insert({ book_id: bookId });
  state.pending.delete("m" + bookId);
  if (error && error.code !== "23505") {
    state.marks = before;
    render();
    toast("Couldn't save that. Try again.");
    return;
  }
  track(has ? "read_mark_removed" : "read_mark_added");
  // The database also adds the book to your Read list (or takes it off again), so the profile follows.
  if (state.account) loadReadList();
}

/* ---------- ratings ---------- */

// Scores go from 0 to 5 in half steps. A rating belongs to a member (name and
// PIN), so it follows them to another phone. Who gave what stays private;
// everyone sees the club average next to Hardcover's.

const oneDecimal = (n) => Number(n).toFixed(1);
const scoreText = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const countText = (n, word) => `${n.toLocaleString("en-GB")} ${word}${n === 1 ? "" : "s"}`;

const STAR_PATH = "M12 2.6l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.4l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z";
function starSvg(size) {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": "true" })) svg.setAttribute(k, v);
  const p = document.createElementNS(SVG_NS, "path");
  p.setAttribute("d", STAR_PATH);
  svg.append(p);
  return svg;
}
const starGlyph = () => el("span", { class: "star-glyph", "aria-hidden": "true" }, starSvg(12));

let ratingSaving = false;
let rateDragging = false;

// Rating is two steps. First you pick stars, which only you see, and confirm;
// only then do the club's and Hardcover's scores appear, so they can't sway
// your own rating. A confirmed rating can't be changed from the sheet.
const scoresVisible = (bookId) => state.myRatings.has(bookId);
// The book whose scores were hidden when its sheet opened, so they can fade in once.
let revealPending = null;
// When the scores started rising in, so a re-render mid-way carries on from there.
let revealStart = { bookId: null, at: 0 };
// Stars picked but not confirmed yet, for one book.
let draft = { bookId: null, score: null };

function rememberLater(bookId) {
  try { sessionStorage.setItem(`rate-later-${bookId}`, "1"); } catch { /* private mode: it just asks again */ }
}
function saidLater(bookId) {
  try { return sessionStorage.getItem(`rate-later-${bookId}`) === "1"; } catch { return false; }
}

// Once a visit: a member who hasn't rated the newest finished book gets the rating screen.
let promptedThisVisit = false;
function maybePromptRating() {
  if (promptedThisVisit || !state.member || !state.canWrite) return;
  if (sheet.open || rankSheet.open || byId("join").open || state.formOpen) return;
  const book = finished()[0];
  if (!book || state.myRatings.has(book.id) || saidLater(book.id)) return;
  // A book the club finished before you joined isn't yours to rate.
  if (state.member.joined_at && book.finished_at && book.finished_at < state.member.joined_at) return;
  promptedThisVisit = true;
  openSheet(book.id, { prompt: true });
}

// Shows the change at once, then saves. The club average is adjusted locally
// and corrected by the reload that follows.
function rateBook(bookId, score) {
  withMember(async () => {
    const before = state.myRatings.get(bookId);
    const club = state.scores.get(bookId);
    const snapshot = { mine: new Map(state.myRatings), scores: new Map(state.scores) };
    let sum = club ? club.average * club.ratings : 0;
    let n = club?.ratings || 0;
    if (before?.score != null) { sum -= before.score; n -= 1; }
    if (score != null) { sum += score; n += 1; }
    if (n > 0) state.scores.set(bookId, { average: sum / n, ratings: n });
    else state.scores.delete(bookId);
    if (score == null) state.myRatings.delete(bookId);
    else state.myRatings.set(bookId, { score, skipped: false });
    ratingSaving = true;
    render();
    const { error } = await db.rpc("set_rating", { p_book: bookId, p_score: score });
    ratingSaving = false;
    if (error) {
      state.myRatings = snapshot.mine;
      state.scores = snapshot.scores;
      render();
      toast(String(error.message).includes("NOT_READ") ? "That book isn't on the Read shelf anymore." : "Couldn't save your rating. Try again.");
    }
    scheduleReload();
  });
}

async function skipRating(book, { close = true } = {}) {
  const snapshot = new Map(state.myRatings);
  state.myRatings.set(book.id, { score: null, skipped: true });
  if (close) closeSheet();
  render();
  const { error } = await db.rpc("skip_rating", { p_book: book.id });
  if (error) {
    state.myRatings = snapshot;
    render();
    toast("Couldn't save that. Try again.");
    return;
  }
  if (close) toast(`Got it. You won't be asked about “${book.title}” again.`);
}

// Five stars: tap the left or right half of a star, drag across, or use the
// arrow keys in steps of 0.5. Dragging to the left edge gives 0. onPick gets
// each settled choice. The caption under the stars follows the score live;
// `caption` replaces its text while nothing is picked (null leaves the line out), and `trailing` (the
// Update button) sits at the end of that line.
const RATE_WORDS = ["Didn't like it", "Didn't like it", "It was OK", "Liked it", "Really liked it", "Loved it"];
function starControl(book, value, onPick, { caption = "", trailing = null } = {}) {
  const stars = (cls) => el("span", { class: cls }, ...Array.from({ length: 5 }, () => starSvg(40)));
  const fill = stars("stars-fill");
  const num = el("span", { "aria-hidden": "true" });
  const slider = el("div", {
    class: "stars", role: "slider", tabindex: "0", "data-key": "rate-stars",
    "aria-label": `Your rating for ${book.title}`, "aria-valuemin": "0", "aria-valuemax": "5",
  }, stars("stars-base"), fill);

  let shown = value;
  const show = (v) => {
    shown = v;
    fill.style.clipPath = `inset(0 ${100 - ((v ?? 0) / 5) * 100}% 0 0)`;
    num.textContent = v == null ? caption : `${scoreText(v)} · ${RATE_WORDS[Math.floor(v)]}`;
    slider.setAttribute("aria-valuenow", v == null ? "0" : String(v));
    slider.setAttribute("aria-valuetext", v == null ? "Not rated" : `${scoreText(v)} out of 5`);
  };
  show(value);

  const at = (x) => {
    const r = slider.getBoundingClientRect();
    // Dragging to the left edge (or past it) gives 0.
    const f = (x - r.left) / r.width;
    if (f < 0.04) return 0;
    return Math.ceil(Math.min(1, f) * 10) / 2;
  };
  slider.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    rateDragging = true;
    slider.setPointerCapture(e.pointerId);
    show(at(e.clientX));
  });
  slider.addEventListener("pointermove", (e) => { if (rateDragging) show(at(e.clientX)); });
  const release = (e, keep) => {
    if (!rateDragging) return;
    rateDragging = false;
    if (keep && shown !== value) onPick(shown);
    else if (!keep) show(value);
  };
  slider.addEventListener("pointerup", (e) => release(e, true));
  slider.addEventListener("pointercancel", (e) => release(e, false));

  let keyTimer;
  slider.addEventListener("keydown", (e) => {
    const steps = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 };
    let v;
    if (e.key in steps) v = Math.min(5, Math.max(0, (shown ?? 0) + steps[e.key]));
    else if (e.key === "Home") v = 0;
    else if (e.key === "End") v = 5;
    else return;
    e.preventDefault();
    show(v);
    clearTimeout(keyTimer);
    keyTimer = setTimeout(() => { if (shown !== value) onPick(shown); }, 500);
  });

  return el("div", { class: "rate-stars" },
    slider,
    caption === null ? null : el("p", { class: "rate-caption" }, num, ...[trailing].flat()),
  );
}

// One of the three numbers under the stars: You, Group, Hardcover (linked).
function trioCell(label, value, cls = null, link = null) {
  return el("div", { class: "trio-cell" + (cls ? " " + cls : "") },
    el("p", { class: "trio-value" + (value == null ? " trio-none" : "") },
      value == null ? "–" : cls === "rate-you" ? scoreText(value) : oneDecimal(value)),
    link
      ? el("a", { class: "trio-label", href: link, target: "_blank", rel: "noopener noreferrer", text: label })
      : el("p", { class: "trio-label", text: label }),
  );
}

function renderReadSheet(book) {
  const prompt = state.sheetPrompt;
  const mine = state.myRatings.get(book.id);
  const club = state.scores.get(book.id);
  const focusKey = sheetEl.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;

  // Two steps. "pick": only the stars and Vote, nothing about other scores.
  // "result": the club's and Hardcover's scores show, and your stars stay
  // editable: change them and press Update.
  const step = !state.canWrite ? "off" : mine ? "result" : "pick";
  const picked = draft.bookId === book.id ? draft.score : null;
  const pick = (v) => { draft = { bookId: book.id, score: v }; renderSheet(); };
  const saved = mine?.score ?? null;
  const confirm = () => {
    if (picked == null || picked === saved) return;
    draft = { bookId: null, score: null };
    rateBook(book.id, picked);
  };

  const changed = picked != null && picked !== saved;
  let body;
  if (step === "off") body = [el("p", { class: "rate-note", text: "Rating is switched off right now." })];
  else if (step === "pick") {
    body = [
      // No caption line here: the picked score rides on the Vote button, so the
      // heading and stars stay centred above it and nothing shifts on a pick.
      starControl(book, picked, pick, { caption: null }),
      el("button", { class: "btn btn-primary rate-vote", type: "button", "data-key": "rate-confirm",
        disabled: picked == null, onclick: confirm }, picked == null ? "Vote" : `Vote ${scoreText(picked)} ${picked === 1 ? "star" : "stars"}`),
    ];
  } else {
    // The caption line names your score and carries its one action: Update
    // when you've changed the stars, otherwise a small Clear rating that takes the
    // rating back (the sheet returns to step one, scores hidden).
    const trailing = changed
      ? el("button", { class: "btn btn-primary btn-sm rate-update", type: "button", "data-key": "rate-confirm", onclick: confirm },
          saved == null ? "Vote" : "Update")
      : saved != null
        ? [el("span", { class: "rate-sep", "aria-hidden": "true", text: "·" }),
           el("button", { class: "rate-remove", type: "button", "data-key": "rate-remove", "aria-label": "Clear my rating",
             onclick: () => { draft = { bookId: null, score: null }; rateBook(book.id, null); } }, "Clear rating")]
        : null;
    body = [starControl(book, picked ?? saved, pick, { caption: "You said you didn't read it", trailing })];
  }

  let trio = null;
  if (step === "pick") revealPending = book.id;
  if (step === "result") {
    if (revealPending === book.id) revealStart = { bookId: book.id, at: performance.now() };
    revealPending = null;
    const elapsed = revealStart.bookId === book.id ? performance.now() - revealStart.at : Infinity;
    const reveal = elapsed < 400;
    trio = el("div", { class: "rate-trio" + (reveal ? " reveal" : "") },
      trioCell("You", saved, "rate-you"),
      trioCell(club ? `Group · ${club.ratings}` : "Group", club?.average ?? null),
      trioCell("Hardcover", book.hc_rating, null, book.hc_url && isHttps(book.hc_url) ? book.hc_url : null),
    );
    // A negative delay starts a rebuilt cell at the point its animation had reached.
    if (reveal) [...trio.children].forEach((cell, i) => { cell.style.animationDelay = `${[0, 60, 110][i] - elapsed}ms`; });
  }

  const rate = el("section", { class: "rate", "aria-labelledby": "rate-title" },
    el("h3", { id: "rate-title", class: "rate-title", text: "What did you think?" }),
    ...body,
    trio,
  );

  // "I didn't read it" sits on the finish line under the title, so the rating
  // box keeps only the stars and Vote.
  const skip = step === "pick"
    ? el("button", { class: "meta-skip", type: "button", "data-key": "rate-skip",
        onclick: () => withMember(() => skipRating(book, { close: prompt })) }, "I didn't read it")
    : null;
  const finishedText = book.finished_at ? `Finished ${fmt(monthYear, book.finished_at)}` : null;
  const finishedLine = finishedText || skip
    ? el("p", { class: "finished" }, finishedText, finishedText && skip ? el("span", { "aria-hidden": "true", text: " · " }) : null, skip)
    : null;

  // No Later button: closing the prompt (a tap outside, a swipe, Escape) counts as later.
  const actions = step === "result" && prompt
      ? el("div", { class: "rate-actions" },
          el("button", { class: "btn btn-primary", type: "button", "data-key": "rate-done", onclick: closeSheet }, "Done"))
      : null;

  // Moving back and editing are rare fixes for the member who finishes books,
  // so they sit behind a quiet corner button instead of on the sheet itself.
  const more = state.canWrite && !prompt && (isModerator() || canEdit(book)) ? readMenu(book) : null;

  setSheetMore(more);
  byId("sheet-body").replaceChildren(...[
    el("div", { class: "sheet-head read-head" + (more ? " has-more" : "") },
      // "Read by" helps pick a book few have read, so a read book's cover goes without it.
      holdCover(bookCover(book, "cover cover-lg sheet-cover"), book),
      el("div", { class: "sheet-meta" },
        prompt ? el("p", { class: "since", text: "Just finished" }) : null,
        el("h2", { id: "sheet-title", class: "fit-title", text: book.title }),
        authorLine(book),
        seriesLine(book),
        finishedLine,
        // Once the rating is in, its Hardcover number below links there; the same link twice is noise.
        extra(step === "result" && book.hc_url && isHttps(book.hc_url) ? null : hardcoverNode(book, "more")),
      ),
    ),
    rate,
    actions,
    prompt ? null : readAbout(book),
  ].filter(Boolean));
  fitAbout();
  if (focusKey) sheetEl.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

// The read sheet's corner menu: the rare fixes, for the member who finishes books.
let sheetMenuOpen = false;
let sheetMenuEnter = false;
function setSheetMenu(open) {
  sheetMenuOpen = open;
  sheetMenuEnter = open;
  renderSheet();
  sheetEl.querySelector(open ? '.sheet-menu-item' : '[data-key="sheet-more"]')?.focus({ preventScroll: true });
}

function readMenu(book) {
  const leave = (fn) => { const b = book; sheetMenuOpen = false; closeSheet(); setTimeout(() => fn(b), reduceMotion.matches ? 0 : 230); };
  return moreMenu([
    isModerator() ? { key: "menu-move-back", label: "Move back", onclick: () => leave(openMoveBack) } : null,
    canEdit(book) ? { key: "menu-edit", label: "Edit details", onclick: () => leave(openForm) } : null,
  ].filter(Boolean));
}

// The corner "⋯" button and its menu. items: { key, label, onclick, danger?, armed? }
function moreMenu(items) {
  // Only the render that opened the menu plays its entrance; live redraws show it settled.
  const enter = sheetMenuEnter;
  sheetMenuEnter = false;
  return el("div", { class: "sheet-more" },
    el("button", { class: "sheet-more-btn", type: "button", "data-key": "sheet-more",
      "aria-label": "More", "aria-haspopup": "menu", "aria-expanded": String(sheetMenuOpen),
      onclick: () => setSheetMenu(!sheetMenuOpen) }, dotsIcon()),
    sheetMenuOpen
      ? el("div", { class: "sheet-menu" + (enter ? " enter" : ""), role: "menu" },
          ...items.map((it) => el("button", {
            class: "sheet-menu-item" + (it.danger ? " sheet-remove" : "") + (it.armed ? " armed" : ""),
            type: "button", role: "menuitem", "data-key": it.key, onclick: it.onclick }, it.label)))
      : null,
  );
}

function dotsIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "dots-icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  for (const cx of [3, 8, 13]) {
    const c = document.createElementNS(SVG_NS, "circle");
    c.setAttribute("cx", cx); c.setAttribute("cy", 8); c.setAttribute("r", 1.5);
    svg.append(c);
  }
  return svg;
}

// Escape or a tap elsewhere closes the menu first, not the whole sheet.
sheetEl.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !sheetMenuOpen) return;
  e.preventDefault();
  e.stopPropagation();
  setSheetMenu(false);
}, true);
sheetEl.addEventListener("pointerdown", (e) => {
  if (sheetMenuOpen && !e.target.closest(".sheet-more")) setSheetMenu(false);
});

// Moderators and organisers: ask the hardcover-rating Edge Function to look the book up.
async function lookupHardcover(book) {
  const { data, error } = await db.functions.invoke("hardcover-rating", { body: { book_id: book.id } });
  if (!error && data?.ok) {
    scheduleReload();
    return { found: data, message: data.hc_rating != null ? `Hardcover rating: ${oneDecimal(data.hc_rating)}.` : "Found it on Hardcover, but it has no ratings there yet." };
  }
  const code = data?.error;
  return { found: null, message: code === "NO_TOKEN" ? "Rating lookup isn't connected yet, so the Hardcover rating wasn't looked up."
    : code === "NOT_FOUND" ? "Couldn't find it on Hardcover. Type its rating in with Edit."
    : "Couldn't look up its Hardcover rating. Try Look up rating from Edit." };
}

/* ---------- reading ---------- */

// A modal that spells out what a move does. Cancel has focus, so a stray
// Enter or tap never moves a book.
function confirmMove({ title, points, ok, swap }) {
  const dialog = $("confirm");
  $("confirm-title").textContent = title;
  // A swap draws the result: the new book in slot 3, the old one back among the suggestions.
  $("confirm-swap").replaceChildren(...(swap ? swapPicture(swap) : []));
  $("confirm-swap").hidden = !swap;
  $("confirm-list").replaceChildren(...points.map((p) => el("li", { text: p })));
  $("confirm-ok").textContent = ok;
  dialog.returnValue = "";
  dialog.showModal();
  dialog.querySelector('[value="cancel"]').focus();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
  });
}
const SWAP_ICON = "M4 11a8 8 0 0 1 14-4.5M19 3v4h-4M20 13a8 8 0 0 1-14 4.5M5 21v-4h4";
function swapIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ width: 26, height: 26, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": "2.6", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  const p = document.createElementNS(SVG_NS, "path");
  p.setAttribute("d", SWAP_ICON);
  svg.append(p);
  return svg;
}
// The new book lands on top of the one it replaces, which sits back behind it, with a swap badge at the corner.
function swapPicture({ out, in: book, number }) {
  return [el("div", { class: "swap-stack" },
    el("div", { class: "swap-slot out" }, bookCover(out, "cover cover-md")),
    el("div", { class: "swap-slot new" }, bookCover(book, "cover cover-md"),
      el("span", { class: "swap-num", text: String(number) })),
    el("span", { class: "swap-badge", "aria-hidden": "true" }, swapIcon()))];
}
$("confirm").addEventListener("click", (e) => {
  // Clicking the backdrop cancels.
  if (e.target === e.currentTarget) e.currentTarget.close("cancel");
});

// A book's score, 0 to 100, or a dash when nobody has picked it.
const candidateScore = (score) => (score == null ? "–" : String(score));

// Picker for the next book (moderators): suggestions in points order from
// everyone's top 3, the leader preselected. Nothing happens until "Start reading".
async function openPicker() {
  const { readers } = tallies();
  const { data, error } = await db.rpc("club_results", { p_club: clubId() });
  if (error) { toast("Couldn't load the results. Try again."); return; }
  // The results come in score order (ties go to more first picks); books they
  // don't know yet go last, newest first.
  const order = new Map((data?.books || []).map((b, i) => [b.id, i]));
  const scores = new Map((data?.books || []).map((b) => [b.id, b.score]));
  const list = suggestions().sort((a, b) =>
    (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity) || b.created_at.localeCompare(a.created_at));
  $("picker-error").hidden = true;
  $("picker-list").replaceChildren(...list.map((book, i) => {
    const r = readers.get(book.id) || 0;
    return el("label", { class: "pick" },
      el("input", { type: "radio", name: "pick", value: book.id, checked: i === 0 }),
      bookCover(book, "cover cover-sm"),
      el("span", { class: "pick-text" },
        el("span", { class: "pick-title", text: book.title }),
        book.author ? el("span", { class: "pick-author", text: book.author }) : null,
        r ? el("span", { class: "read-tag", text: readByText(r) }) : null,
      ),
      el("span", { class: "pick-stars", text: candidateScore(scores.get(book.id)) }),
    );
  }));
  const dialog = $("picker");
  dialog.returnValue = "";
  dialog.showModal();
  dialog.querySelector('input[name="pick"]:checked')?.focus();
}

$("picker-form").addEventListener("submit", (e) => {
  if (e.submitter?.value !== "ok") return;
  const picked = $("picker-form").querySelector('input[name="pick"]:checked');
  if (!picked) {
    e.preventDefault();
    $("picker-error").hidden = false;
    return;
  }
  const book = state.books.find((b) => b.id === picked.value);
  if (book) queueMicrotask(() => startReading(book));
});
$("picker").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close("cancel");
});

async function startReading(book) {
  if (!isModerator() || current()) return;
  const snapshot = { books: state.books, ranking: state.ranking };
  const stamp = new Date().toISOString();
  // The other suggestions move to Past suggestions.
  state.books = state.books.map((b) =>
    b.id === book.id ? { ...b, status: "reading", started_at: stamp, finished_at: null }
      : b.status === "suggested" ? { ...b, status: "past" } : b);
  state.ranking = [];
  render();

  const { error } = await db.rpc("start_reading", { p_book: book.id });
  if (error) {
    state.books = snapshot.books;
    state.ranking = snapshot.ranking;
    render();
    const msg = String(error.message);
    toast(msg.includes("ALREADY_READING") ? "Someone already started a book."
      : msg.includes("NOT_SUGGESTION") ? "That book isn't a suggestion anymore."
      : "Couldn't start the book. Try again.");
    scheduleReload();
    return;
  }
  toast(`Now reading “${book.title}”. The other suggestions moved to Past suggestions.`);
}

// Meetings of the book being read that haven't started yet. Finishing the book cancels them.
const meetingsAhead = () => state.meetings.filter((m) => new Date(m.meets_at) > new Date());

// Says what finishing costs when meetings are still planned. True once the person agrees.
function confirmCancelMeetings(book, ahead) {
  const n = ahead.length;
  const when = new Date(ahead[0].meets_at);
  return confirmMove({
    title: n === 1 ? "Cancel the planned meeting?" : `Cancel ${n} planned meetings?`,
    points: [
      n === 1 ? `“${book.title}” still has a meeting planned: ${meetDate.format(when)}, ${meetTime.format(when)}.`
        : `“${book.title}” still has ${n} meetings planned, the next on ${meetDate.format(when)}.`,
      "Finishing the book cancels them, with any quotes people added.",
      "The book moves to Read.",
    ],
    ok: n === 1 ? "Finish and cancel it" : "Finish and cancel them",
  });
}

async function finishReading(book, { confirmed: held = false, cancelMeetings = false } = {}) {
  if (!isModerator()) return;
  const ahead = meetingsAhead();
  if (!held) {
    const confirmed = ahead.length ? await confirmCancelMeetings(book, ahead) : await confirmMove({
      title: `Finished “${book.title}”?`,
      points: [
        "It moves to Read.",
        "Then you can choose the next book.",
      ],
      ok: "Move to Read",
    });
    if (!confirmed) return;
    cancelMeetings = ahead.length > 0;
  }

  const snapshot = state.books, meetings = state.meetings;
  const stamp = new Date().toISOString();
  state.books = state.books.map((b) => (b.id === book.id ? { ...b, status: "read", finished_at: stamp } : b));
  if (cancelMeetings) state.meetings = meetings.filter((m) => !ahead.includes(m));
  render();
  const { error } = await db.rpc("finish_reading", cancelMeetings ? { p_book: book.id, p_cancel_meetings: true } : { p_book: book.id });
  if (error) {
    state.books = snapshot;
    state.meetings = meetings;
    render();
    toast("Couldn't move the book. Try again.");
    return;
  }
  const said = cancelMeetings ? `${ahead.length === 1 ? "1 meeting" : `${ahead.length} meetings`} cancelled` : "";
  toast(`“${book.title}” moved to Read${said ? `, ${said}` : ""}. Looking up its Hardcover rating…`);
  toast(`“${book.title}” moved to Read${said ? `, ${said}` : ""}. ${(await lookupHardcover(book)).message}`);
}

// A read book can go back if it was moved to Read by mistake: back as the
// current read (when nothing else is) or back among the suggestions.
function openMoveBack(book) {
  const reading = current();
  // Only one book can be read at a time, so Reading now is off while another is.
  const options = [
    { to: "reading", title: "Reading now", off: !!reading },
    { to: "suggested", title: "Suggestions", off: false },
  ];
  const first = options.find((o) => !o.off);
  $("move-back-title").textContent = `Move “${book.title}” out of Read`;
  $("move-back-list").replaceChildren(...options.map((o) =>
    el("label", { class: "pick" + (o.off ? " pick-off" : "") },
      el("input", { type: "radio", name: "move-to", value: o.to, checked: o === first, disabled: o.off }),
      el("span", { class: "pick-title", text: o.title }),
    )));
  const dialog = $("move-back");
  dialog.returnValue = "";
  dialog.dataset.book = book.id;
  dialog.showModal();
  dialog.querySelector('input[name="move-to"]:checked')?.focus();
}

$("move-back-form").addEventListener("submit", (e) => {
  if (e.submitter?.value !== "ok") return;
  const to = $("move-back-form").querySelector('input[name="move-to"]:checked')?.value;
  const book = state.books.find((b) => b.id === $("move-back").dataset.book);
  if (book && to) queueMicrotask(() => moveBack(book, to));
});
$("move-back").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close("cancel");
});

// The book being read goes back among the suggestions. Its meetings stay saved on the book, so
// starting it again finds them; the top 3 lists cleared when it started are not brought back.
async function unstartReading(book) {
  if (!isModerator() || book.status !== "reading") return;
  const meetings = state.meetings.length;
  const confirmed = await confirmMove({
    title: `Move “${book.title}” back to the suggestions?`,
    points: [
      "It stops being the book you're reading.",
      meetings
        ? `Its ${meetings === 1 ? "meeting stays" : `${meetings} meetings stay`} saved and come${meetings === 1 ? "s" : ""} back if you start it again.`
        : `Anyone can put it in their ${topWord()} again.`,
      "The suggestions that moved to Past suggestions when it started come back, unless their suggester has put another book forward since.",
      `${topWord()[0].toUpperCase()}${topWord().slice(1)} lists cleared when it started stay cleared.`,
    ],
    ok: "Move back",
  });
  if (!confirmed) return;
  closeBookScreen();
  await new Promise((r) => setTimeout(r, reduceMotion.matches ? 0 : 260));
  moveBack(book, "suggested");
}

async function moveBack(book, to) {
  if (!isModerator()) return;
  // A read book can go either way; the book being read can only go back to the suggestions.
  if (book.status === "reading" ? to !== "suggested" : book.status !== "read") return;
  if (to === "reading" && current()) return;
  const snapshot = state.books;
  const patch = to === "reading"
    ? { status: "reading", started_at: book.started_at || new Date().toISOString(), finished_at: null }
    : { status: "suggested", started_at: null, finished_at: null };
  state.books = state.books.map((b) => (b.id === book.id ? { ...b, ...patch } : b));
  render();
  const { error } = await db.rpc("move_back", { p_book: book.id, p_to: to });
  if (error) {
    state.books = snapshot;
    render();
    toast(String(error.message).includes("ALREADY_READING") ? "Another book is being read now." : "Couldn't move the book. Try again.");
    scheduleReload();
    return;
  }
  toast(to === "reading" ? `“${book.title}” is back in Reading now.` : `“${book.title}” is back in the suggestions.`);
  // Moving the book being read back brings its Past suggestions with it; the reload shows them.
  if (to === "suggested") scheduleReload();
}

/* ---------- your top 3 (or top 5, see Club settings) ---------- */

// Changes show at once and save in the background; a quick run of changes
// is saved once. A failed save puts the last saved list back.
//
// Saving your list. Every tap changes state.ranking at once; the database hears
// about it 350ms after the last tap. rankSaving stays true until it has heard
// the newest list, so a reload never writes an older list over a newer tap, and
// taps made while a save is in flight are sent by that same save when it ends.
let rankSaving = false;
let rankSaveTimer;
let rankVersion = 0;
let rankSaveRunning = false;
let lastSavedRanking = null;

// The page behind the Top 3 sheet is not redrawn per tap (it flickers under the
// blur); it catches up as the sheet starts to close.
let pageStale = false;

// What changed behind the Top 3 sheet is your list, so only the places that show
// it are touched: the bar, and the number on each card. Nothing else is redrawn.
function renderRankBehind() {
  pageStale = false;
  const { rankOf } = tallies();
  renderTopbar();
  for (const node of $("board").children) {
    const book = state.books.find((b) => b.id === node.dataset.id);
    if (!book) continue;
    const rank = rankOf.get(book.id) || 0;
    const count = node.querySelector(".count");
    if (!count) continue;
    const changed = (prevCounts.get(book.id) || 0) !== rank;
    syncRank(node, book, rank);
    if (changed && !reduceMotion.matches) {
      count.animate(
        [{ opacity: 0, filter: "blur(2px)", transform: "translateY(3px)" }, { opacity: 1, filter: "blur(0)", transform: "none" }],
        { duration: 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
      );
    }
  }
  prevCounts = rankOf;
}

function setRanking(list, { announce } = {}) {
  if (lastSavedRanking === null) lastSavedRanking = [...state.ranking];
  state.ranking = list;
  rankSaving = true;
  rankVersion++;
  if (rankSheet.open) {
    // Redraw the sheet only. Mark the screen as drawn, so the echo of this save
    // coming back from the database is not mistaken for news.
    pageStale = true;
    renderRankSheet();
    renderedSig = stateSig();
  } else {
    render();
  }
  if (announce) $("rank-live").textContent = announce;
  clearTimeout(rankSaveTimer);
  rankSaveTimer = setTimeout(saveRanking, 350);
}

async function saveRanking() {
  if (rankSaveRunning) return; // the running save looks for newer taps when it ends
  rankSaveRunning = true;
  try {
    for (;;) {
      const sent = [...myRanking()];
      const version = rankVersion;
      const { error } = await db.rpc("set_ranking", { p_books: sent, p_club: clubId() });
      if (error) {
        rankSaving = false;
        state.ranking = lastSavedRanking || [];
        lastSavedRanking = null;
        clearTimeout(rankSaveTimer);
        render();
        toast(`Couldn't save your ${topWord()}. Try again.`);
        scheduleReload();
        return;
      }
      lastSavedRanking = sent;
      track("top_list_saved", { picks: sent.length });
      if (version === rankVersion) {
        rankSaving = false;
        lastSavedRanking = null;
        return;
      }
      clearTimeout(rankSaveTimer); // tapped meanwhile: send the newest list now
    }
  } finally {
    rankSaveRunning = false;
  }
}

// Everything that ranks needs a name first. The action runs once you have one.
function withMember(action) {
  if (state.member) return action();
  openJoin(action);
}

function addToRanking(bookId, { quiet = false } = {}) {
  withMember(() => {
    const list = myRanking();
    if (list.includes(bookId)) return;
    const book = state.books.find((b) => b.id === bookId);
    if (!book || isMine(book)) return;
    if (list.length >= topN()) return offerReplace(list, book);
    // From the top 3 sheet the card and the bar are hidden behind it, so the
    // book moves inside the sheet instead.
    if (rankSheet.open) {
      sheetMotion = { travel: 420 };
      return setRanking([...list, bookId], { announce: `${book?.title} added as number ${list.length + 1}` });
    }
    // Going on to the Top 3 screen: the board is out of sight, so nothing flies to the bar.
    if (quiet) return setRanking([...list, bookId], { announce: `${book?.title} added as number ${list.length + 1}` });
    // Read the cover before render moves anything, so the copy starts where it really is.
    const from = document.querySelector(`#board article.book[data-id="${CSS.escape(bookId)}"] .cover`);
    const fromRect = from?.getBoundingClientRect();
    setRanking([...list, bookId], { announce: `${book?.title} added as number ${list.length + 1}` });
    popRank(bookId);
    if (from) flyToSlot(bookId, from, fromRect);
  });
}

// The book card's top 3 button. With room, the book is added; with a full list it asks
// whether to replace number 3 (Cancel leaves the card as it is). Then it shows the Top 3
// screen, where books are rearranged and taken out. Opened from that screen, the card
// just closes back onto it, and the move plays there once the card is out of the way.
function goToTop3(book) {
  withMember(async () => {
    const list = myRanking();
    const fromRank = rankSheet.open;
    const wait = reduceMotion.matches ? 0 : 230;
    if (!list.includes(book.id)) {
      if (list.length >= topN()) {
        const third = await askReplace(list, book);
        if (!third) return;
        if (fromRank) { closeSheet(); setTimeout(() => applyReplace(book, third), wait); return; }
        applyReplace(book, third);
      } else if (fromRank) {
        closeSheet();
        setTimeout(() => addToRanking(book.id), wait);
        return;
      } else addToRanking(book.id, { quiet: true });
    }
    closeSheet();
    if (!fromRank) setTimeout(openRankSheet, wait);
  });
}

// A full top 3: offer to swap the third pick for this one. Cancel keeps the list as it is.
// Resolves to the book that would go back to the suggestions if you said yes, else null.
async function askReplace(list, book) {
  const TOP = topN(); // the last place
  const third = state.books.find((b) => b.id === list[TOP - 1]);
  if (!book || !third) return null;
  const ok = await confirmMove({
    title: `Replace ${third.title}?`,
    points: [`${book.title} becomes your number ${TOP}.`, `${third.title} goes back to the suggestions.`],
    ok: "Replace",
    swap: { keep: list.slice(0, TOP - 1).map((id) => state.books.find((b) => b.id === id)).filter(Boolean), out: third, in: book, number: TOP },
  });
  return ok && myRanking()[TOP - 1] === third.id ? third : null;
}

function applyReplace(book, third) {
  const TOP = topN(); // the last place
  if (myRanking()[TOP - 1] !== third.id) return; // the list moved on while the card was closing
  const announce = `${book.title} replaced ${third.title} as number ${TOP}`;
  if (rankSheet.open) {
    sheetMotion = { travel: 380 };
    return setRanking([...myRanking().slice(0, TOP - 1), book.id], { announce });
  }
  setRanking([...myRanking().slice(0, TOP - 1), book.id], { announce });
  popRank(book.id);
}

async function offerReplace(list, book) {
  const third = await askReplace(list, book);
  if (third) applyReplace(book, third);
}

function removeFromRanking(bookId) {
  const list = myRanking();
  const book = state.books.find((b) => b.id === bookId);
  // In the sheet the book travels back down to its row, the mirror of adding it.
  if (rankSheet.open) sheetMotion = { travel: 380, emptied: list.length - 1 };
  setRanking(list.filter((id) => id !== bookId), { announce: `${book?.title} removed from your ${topWord()}` });
}

// A small pop on the card's corner when a book joins your list.
function popRank(bookId) {
  if (reduceMotion.matches) return;
  document.querySelector(`[data-key="rank-${CSS.escape(bookId)}"] .count`)?.animate(
    [{ transform: "scale(0.6)" }, { transform: "none" }],
    { duration: 260, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
  );
}

// A copy of the cover glides from the card into its slot in the bar, so you
// see where your pick went. The slot stays empty until the copy lands.
const inFlight = new Set();
const slotFor = (bookId) => {
  const i = myRanking().indexOf(bookId);
  return i < 0 ? null : $("topbar-slots").children[i] || null;
};
// Re-renders redraw the bar mid-flight; keep the waiting slot looking empty.
afterRender.push(() => {
  for (const id of inFlight) slotFor(id)?.classList.replace("filled", "awaiting");
});

function flyToSlot(bookId, from, r) {
  const slot = slotFor(bookId);
  if (reduceMotion.matches || !slot || $("topbar").hidden || !r?.width) return;
  const t = slot.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight) return;
  // Lands a touch large, then the slot settles down to size: the second beat.
  const LAND = 1.08;
  const k = (t.width / r.width) * LAND;
  const dx = t.left + t.width / 2 - (r.left + r.width / 2);
  const dy = t.top + t.height / 2 - (r.top + r.height / 2);

  // Two layers so x and y can ease differently: the path bends gently downward.
  const ghost = from.cloneNode(true);
  ghost.removeAttribute("aria-hidden");
  Object.assign(ghost.style, { width: `${r.width}px`, height: `${r.height}px`, margin: "0" });
  const inner = el("div", { class: "rank-flight-y" }, ghost);
  const outer = el("div", { class: "rank-flight", "aria-hidden": "true" }, inner);
  Object.assign(outer.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  document.body.append(outer);

  inFlight.add(bookId);
  slot.classList.replace("filled", "awaiting");

  const TRAVEL = 600;
  outer.animate([{ transform: "none" }, { transform: `translateX(${dx}px)` }],
    { duration: TRAVEL, easing: "cubic-bezier(0.33, 0, 0.2, 1)", fill: "forwards" });
  const fly = inner.animate([
    { transform: "none" },
    { transform: `translateY(${dy}px) scale(${k})` },
  ], { duration: TRAVEL, easing: "cubic-bezier(0.5, 0, 0.25, 1)", fill: "forwards" });

  const land = () => {
    inFlight.delete(bookId);
    outer.remove();
    const now = slotFor(bookId);
    if (!now) return;
    now.classList.replace("awaiting", "filled");
    now.animate([{ transform: `scale(${LAND})` }, { transform: "none" }],
      { duration: 380, easing: "cubic-bezier(0.33, 0, 0.2, 1)" });
    now.querySelector(".mini-num")?.animate([{ opacity: 0 }, { opacity: 1 }],
      { duration: 240, delay: 90, easing: "ease-out", fill: "backwards" });
  };
  fly.finished.then(land, land);
}

const rankSheetEl = byId("rank-sheet");
const rankSheet = bottomSheet(rankSheetEl, "rank-grip", "rank-close", () => {
  byId("topbar-btn").focus({ preventScroll: true });
}, () => {
  if (pageStale) renderRankBehind(); // the board and the bar catch up while the sheet slides away
});

function openRankSheet() {
  withMember(() => {
    renderRankSheet();
    rankSheet.show();
    focusForKeyboard(rankSheetEl.querySelector(".slot-handle, .pool-add"));
  });
}
byId("topbar-btn").addEventListener("click", openRankSheet);

const GRIP_PATH = "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01";
function gripIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": "3", "stroke-linecap": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  const p = document.createElementNS(SVG_NS, "path");
  p.setAttribute("d", GRIP_PATH);
  svg.append(p);
  return svg;
}

/* Moving books inside the top list sheet. A change made in the sheet sets
   sheetMotion; the next rebuild measures every book before and after and
   slides each from where it was: a picked cover travels from its suggestion
   row into its slot (and a replaced number 3 back down to its row), and the
   suggestions below close the gap behind it. Measuring the old nodes as they
   are drawn means a second tap mid-flight carries on from where things are. */
let sheetMotion = null;

function sheetPositions() {
  const at = new Map();
  for (const node of rankSheetEl.querySelectorAll("[data-book]")) {
    at.set(node.dataset.book, {
      inSlot: node.classList.contains("slot"),
      slotIndex: node.classList.contains("slot") ? [...node.parentNode.children].indexOf(node) : -1,
      row: node.getBoundingClientRect(),
      cover: node.querySelector(".cover")?.getBoundingClientRect(),
      // Where the fade-in and the number's fill had got to, if the tap landed mid-way.
      fade: Number(getComputedStyle(node.querySelector(".slot-text")).opacity),
      num: (() => {
        const n = node.querySelector(".slot-num");
        if (!n) return null;
        const cs = getComputedStyle(n);
        return { backgroundColor: cs.backgroundColor, color: cs.color };
      })(),
    });
  }
  return at;
}

const GLIDE = "cubic-bezier(0.33, 0, 0.2, 1)";

// Covers are handed back to the next redraw (see coverNode), so one can still be
// mid-flight when the next tap redraws the sheet. If that tap moves it again, the
// old flight is cancelled and the new one starts from where it was measured, so
// two never fight over it; if not, it carries on.
const flights = new Map();

function animateSheetChange(before, travel, emptied) {
  // The slot that just lost its book settles in once the rows above have closed the gap.
  if (emptied != null && !reduceMotion.matches) {
    byId("rank-slots").children[emptied]?.animate([{ opacity: 0 }, { opacity: 1 }],
      { duration: 260, delay: 140, easing: "ease-out", fill: "backwards" });
  }
  for (const node of rankSheetEl.querySelectorAll("[data-book]")) {
    const was = before.get(node.dataset.book);
    if (!was) continue;
    const inSlot = node.classList.contains("slot");
    const parts = node.querySelectorAll(".slot-text, .slot-remove, .slot-handle, .pool-add");

    if (inSlot !== was.inSlot) {
      // Crossed between the suggestions and the slots: the cover travels, the rest fades in.
      if (reduceMotion.matches) {
        node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "ease" });
        continue;
      }
      const cover = node.querySelector(".cover");
      const now = cover?.getBoundingClientRect();
      if (cover && now?.width && was.cover?.width) {
        const dx = was.cover.left - now.left, dy = was.cover.top - now.top;
        const k = was.cover.width / now.width;
        cover.getAnimations().forEach((a) => a.cancel());
        cover.style.zIndex = "4"; // above the rows it passes over
        cover.style.pointerEvents = "none"; // but taps go to the buttons beneath it
        const fly = cover.animate([
          { transform: `translate(${dx}px, ${dy}px) scale(${k})` }, { transform: "none" },
        ], { duration: travel, easing: GLIDE, fill: "backwards" });
        flights.set(cover, fly);
        const landed = () => {
          if (flights.get(cover) !== fly) return;
          flights.delete(cover);
          cover.style.zIndex = "";
          cover.style.pointerEvents = "";
        };
        fly.finished.then(landed, landed);
      }
      for (const p of parts) {
        p.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, delay: 90, easing: "ease-out", fill: "backwards" });
      }
      // The number is the empty slot's own badge carrying on: it keeps its size and
      // waits in the dim "empty" look while the cover travels, then fills with amber
      // as the cover lands, with a small settle. A replaced number 3 was already
      // amber, so it just settles.
      if (inSlot) {
        const num = node.querySelector(".slot-num");
        const index = [...node.parentNode.children].indexOf(node);
        const wasFilled = [...before.values()].some((w) => w.slotIndex === index);
        const land = { duration: 260, delay: Math.max(0, travel - 140), easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "backwards" };
        if (!wasFilled) {
          num?.animate([
            { backgroundColor: "var(--star-soft)", color: "var(--star)" },
            { backgroundColor: "var(--star)", color: "var(--on-star)" },
          ], { ...land, duration: 220 });
        }
        num?.animate([{ transform: "scale(1)" }, { transform: "scale(1.12)", offset: 0.4 }, { transform: "scale(1)" }], land);
      }
      continue;
    }

    // Caught mid-fade by this tap: carry on from where it had got to, not from a jump to full.
    if (!reduceMotion.matches) {
      if (was.fade < 0.99) {
        for (const p of parts) p.animate([{ opacity: was.fade }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
      }
      const num = node.querySelector(".slot-num");
      if (num && was.num) {
        const now = getComputedStyle(num);
        if (now.backgroundColor !== was.num.backgroundColor) {
          num.animate([{ ...was.num }, { backgroundColor: now.backgroundColor, color: now.color }], { duration: 160, easing: "ease-out" });
        }
      }
    }

    // Stayed where it was but was pushed along: slide from the old spot. Quick and
    // starting at once, because the × or Add under the next tap rides on this row,
    // and a tap that lands while it is still on its way finds nothing there.
    const dy = was.row.top - node.getBoundingClientRect().top;
    if (Math.abs(dy) < 1 || reduceMotion.matches) continue;
    node.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }],
      { duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
  }
}

// The whole row opens the book's card; the controls on it sit above and keep their own taps.
const rowOpen = (book) => el("button", {
  class: "row-open", type: "button", "data-key": `card-${book.id}`,
  "aria-label": `${book.title}: details`, "aria-haspopup": "dialog",
  onclick: () => openSheet(book.id, { solo: true }),
});

function renderRankSheet() {
  if (drag) return; // never rebuild under a finger
  const motion = sheetMotion;
  sheetMotion = null;
  const before = motion ? sheetPositions() : null;
  const list = myRanking();
  const need = needed();
  const { readers } = tallies();
  const focusKey = rankSheetEl.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;

  byId("rank-title").textContent = `Your ${topWord()}`;
  byId("rank-close").setAttribute("aria-label", `Close your ${topWord()}`);
  const slots = Array.from({ length: topN() }, (_, i) => {
    const book = state.books.find((b) => b.id === list[i]);
    if (!book) {
      return el("li", { class: "slot empty" + (i >= need ? " unused" : "") },
        el("span", { class: "slot-num", text: String(i + 1) }),
        el("span", { class: "slot-empty-text", text: i >= need ? "Needs more suggestions" : "Choose a book below" }));
    }
    const handle = el("button", {
      class: "slot-handle", type: "button", "data-key": `handle-${book.id}`,
      "aria-label": `Move ${book.title}, number ${i + 1} of ${list.length}. Use the up and down arrow keys.`,
      onpointerdown: (e) => startDrag(e, i),
      onkeydown: (e) => keyMove(e, i),
    }, gripIcon());
    return el("li", { class: "slot filled", "data-book": book.id },
      rowOpen(book),
      el("span", { class: "slot-num", text: String(i + 1) }),
      bookCover(book, "cover cover-sm", `sheet-${book.id}`),
      el("span", { class: "slot-text" },
        el("span", { class: "slot-title", text: book.title }),
        book.author ? el("span", { class: "slot-author", text: book.author }) : null),
      el("button", {
        class: "slot-remove", type: "button", "data-key": `unrank-${book.id}`,
        "aria-label": `Remove ${book.title} from your ${topWord()}`, onclick: () => removeFromRanking(book.id),
      }, "×"),
      handle,
    );
  });
  byId("rank-slots").replaceChildren(...slots);

  const full = list.length >= topN();
  const pool = rankable()
    .filter((b) => !list.includes(b.id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((book) => {
      const r = readers.get(book.id) || 0;
      return el("li", { class: "pool-row", "data-book": book.id },
        rowOpen(book),
        bookCover(book, "cover cover-sm", `sheet-${book.id}`),
        el("span", { class: "slot-text" },
          el("span", { class: "slot-title", text: book.title }),
          el("span", { class: "slot-author", text: [book.author, r ? readByText(r) : null].filter(Boolean).join(" · ") })),
        el("button", {
          class: "btn btn-sm pool-add", type: "button", "data-key": `add-${book.id}`,
          "aria-label": full ? `Your ${topWord()} is full. Replace your number ${topN()} with ${book.title}.` : `Add ${book.title} to your ${topWord()}`,
          onclick: () => addToRanking(book.id),
        }, "Add"));
    });
  byId("rank-pool").replaceChildren(...(pool.length ? pool
    : [el("li", { class: "pool-empty", text: `Every suggestion is in your ${topWord()}.` })]));
  if (focusKey) rankSheetEl.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  if (before) animateSheetChange(before, motion.travel, motion.emptied);
}

/* Dragging a slot. The row follows the finger one to one; the others slide
   aside to show where it will land; past the ends it meets growing
   resistance instead of a wall. On release it settles into its slot, and it
   can be grabbed again while it is still settling. */
let drag = null;
const SETTLE = "cubic-bezier(0.32, 0.72, 0, 1)";

function currentY(node) {
  const m = new DOMMatrixReadOnly(getComputedStyle(node).transform);
  return m.m42 || 0;
}

function startDrag(e, index) {
  if (e.button > 0 || drag) return;
  const rows = [...byId("rank-slots").querySelectorAll(".slot.filled")];
  const node = rows[index];
  if (!node) return;
  // Grabbed while still settling: carry on from where it is now.
  const already = currentY(node);
  node.getAnimations().forEach((a) => a.cancel());
  const step = rows.length > 1
    ? rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top + (index === 0 ? 0 : 0)
    : node.getBoundingClientRect().height + 8;
  drag = { index, node, rows, step, startY: e.clientY - already, target: index, pointerId: e.pointerId, y: already };
  e.currentTarget.setPointerCapture(e.pointerId);
  e.currentTarget.addEventListener("pointermove", moveDrag);
  e.currentTarget.addEventListener("pointerup", endDrag);
  e.currentTarget.addEventListener("pointercancel", endDrag);
  node.classList.add("dragging");
  node.style.transform = `translateY(${already}px) scale(1.02)`;
  e.preventDefault();
}

function rubber(over) {
  // Moves less the further you pull past the end, like iOS.
  const limit = 60;
  return (1 - 1 / (over / limit + 1)) * limit;
}

function moveDrag(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const { index, rows, step } = drag;
  let y = e.clientY - drag.startY;
  const min = -index * step;
  const max = (rows.length - 1 - index) * step;
  if (y < min) y = min - rubber(min - y);
  if (y > max) y = max + rubber(y - max);
  drag.y = y;
  drag.node.style.transform = `translateY(${y}px) scale(1.02)`;
  const target = Math.max(0, Math.min(rows.length - 1, Math.round(index + y / step)));
  if (target !== drag.target) {
    drag.target = target;
    navigator.vibrate?.(8);
    rows.forEach((row, j) => {
      // Numbers belong to the places, not the books: each row shows where it will land.
      const landing = j === index ? target : j > index && j <= target ? j - 1 : j < index && j >= target ? j + 1 : j;
      row.querySelector(".slot-num").textContent = String(landing + 1);
      if (j === index) return;
      const shift = landing - j;
      row.style.transform = shift ? `translateY(${shift * step}px)` : "";
    });
  }
}

function endDrag(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  e.currentTarget.removeEventListener("pointermove", moveDrag);
  e.currentTarget.removeEventListener("pointerup", endDrag);
  e.currentTarget.removeEventListener("pointercancel", endDrag);
  const { index, target, step, y } = drag;
  const list = myRanking();
  const moved = list[index];
  drag = null;
  const next = [...list];
  next.splice(index, 1);
  next.splice(target, 0, moved);
  const book = state.books.find((b) => b.id === moved);
  setRanking(next, { announce: target !== index ? `${book?.title} moved to number ${target + 1}` : undefined });
  // The list has been rebuilt in the new order. Start the dropped row where
  // the finger left it and let it settle into its slot.
  const fresh = byId("rank-slots").querySelector(`.slot[data-book="${CSS.escape(moved)}"]`);
  if (fresh && !reduceMotion.matches) {
    const from = y - (target - index) * step;
    fresh.animate(
      [{ transform: `translateY(${from}px) scale(1.02)` }, { transform: "none" }],
      { duration: 280, easing: SETTLE },
    );
  }
}

// Keyboard: arrow keys move the focused book, with no animation.
function keyMove(e, index) {
  const dir = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
  if (!dir) return;
  e.preventDefault();
  const list = myRanking();
  const to = index + dir;
  if (to < 0 || to >= list.length) return;
  const next = [...list];
  [next[index], next[to]] = [next[to], next[index]];
  const book = state.books.find((b) => b.id === list[index]);
  setRanking(next, { announce: `${book?.title} moved to number ${to + 1}` });
  rankSheetEl.querySelector(`[data-key="handle-${CSS.escape(list[index])}"]`)?.focus({ preventScroll: true });
}

/* ---------- clubs: Your clubs, the club banner, joining and starting one ---------- */

// Each club has a colour and a badge: a symbol, or an uploaded photo.
const CLUB_COLOURS = ["#7a3e22", "#22577a", "#3d5a40", "#6b3a5b", "#8a6a1f", "#b84f7a", "#9b3d3d", "#4a4e69", "#217a73"];
// The symbols are icons from Lucide (https://lucide.dev, ISC licence, see docs/third-party.md),
// drawn on a 24 x 24 grid. The keys are what the database stores, so they stay as they are.
const SYMBOLS = {
  book: "M12 5v16M20.001 19A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3.002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2 5 5 0 0 1 4-2z",
  moon: "M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401",
  cup: "M10 2v2M14 2v2M6 2v2M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1",
  leaf: "M11 20a10 10 0 0 0 10-10 25.9 25.9 0 0 0-1.04-7.281 1 1 0 0 0-1.755-.325C15.833 5.5 13 5.5 9.8 6.1A7 7 0 0 0 11 20M2 21a5 5 0 0 1 2.911-4.544C7.613 15.212 8.351 15.24 11 13",
  star: "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z",
  bookmarked: "M10 2v7.751a.25.25 0 0 0 .407.195l2.28-1.834a.5.5 0 0 1 .627 0l2.28 1.834A.25.25 0 0 0 16 9.751V2M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20",
  bookmark: "M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z",
  glasses: "M2 15a4 4 0 1 0 8 0a4 4 0 1 0 -8 0M14 15a4 4 0 1 0 8 0a4 4 0 1 0 -8 0M14 15a2 2 0 0 0-2-2 2 2 0 0 0-2 2M2.5 13 5 7c.7-1.3 1.4-2 3-2M21.5 13 19 7c-.7-1.3-1.5-2-3-2",
  feather: "M14.086 18.412A2 2 0 0 1 12.67 19H5v-7.672a2 2 0 0 1 .586-1.414L11.75 3.75a6 6 0 1 1 8.49 8.49zM16 8 2 22M17.488 15H9",
  sparkles: "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594zM20 2v4M22 4h-4M2 20a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
  wand: "M21.64 3.64l-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72M14 7l 3 3M5 6v4M19 14v4M10 2v2M7 8H3M21 16h-4M11 3H9",
  rocket: "M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09M9 12a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.4 22.4 0 0 1-4 2zM9 12H4s.55-3.03 2-4c1.62-1.08 5 .05 5 .05",
  telescope: "M10.065 12.493l-6.18 1.318a.934.934 0 0 1-1.108-.702l-.537-2.15a1.07 1.07 0 0 1 .691-1.265l13.504-4.44M13.56 11.747l 4.332-.924M16 21l-3.105-6.21M16.485 5.94a2 2 0 0 1 1.455-2.425l1.09-.272a1 1 0 0 1 1.212.727l1.515 6.06a1 1 0 0 1-.727 1.213l-1.09.272a2 2 0 0 1-2.425-1.455zM6.158 8.633l 1.114 4.456M8 21l 3.105-6.21M10 13a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
  swords: "M13 19l 6-6M14.5 17.5 3.586 6.586A2 2 0 0 1 3 5.172V3h2.172a2 2 0 0 1 1.414.586L17.5 14.5M14.828 6.172l 2.586-2.586A2 2 0 0 1 18.828 3H21v2.172a2 2 0 0 1-.586 1.414l-2.586 2.586M16 16l 4 4M19 21l 2-2M5 14l 4 4M5 21l-2-2M7.5 16.5 4 20",
  crown: "M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294zM5 21h14",
  ghost: "M15 10v1M7.528 20.472a1.6 1.6 0 0 1 2.277 0l1.057 1.056a1.6 1.6 0 0 0 2.276 0l1.057-1.056a1.6 1.6 0 0 1 2.277 0l1.114 1.114a1.4 1.4 0 0 0 2.414-1V10a8 8 0 0 0-16 0v10.586a1.4 1.4 0 0 0 2.414 1zM9 10v1",
  puzzle: "M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z",
  heart: "M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5",
};
const SYMBOL_NAMES = { book: "Book", moon: "Moon", cup: "Cup", leaf: "Leaf", star: "Star", bookmarked: "Marked book", bookmark: "Bookmark", glasses: "Glasses", feather: "Feather", sparkles: "Sparkles", wand: "Wand", rocket: "Rocket", telescope: "Telescope", swords: "Swords", crown: "Crown", ghost: "Ghost", heart: "Heart", puzzle: "Puzzle" };
// What the badge picker offers, in this order. Wave, key and mountain were dropped and
// the database moved clubs off them (2026-12-13 baseline); an unknown symbol draws as the book.
const PICKER_SYMBOLS = ["book", "bookmarked", "bookmark", "glasses", "feather", "moon", "star", "sparkles", "wand", "rocket", "telescope", "swords", "puzzle", "crown", "ghost", "heart", "cup", "leaf"];

function svgIcon(d, size, stroke = 1.5, cls = "", grid = 16) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${grid} ${grid}`);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  if (cls) svg.setAttribute("class", cls);
  const p = document.createElementNS(SVG_NS, "path");
  p.setAttribute("d", d);
  p.setAttribute("fill", "none");
  p.setAttribute("stroke", "currentColor");
  p.setAttribute("stroke-width", String(stroke));
  p.setAttribute("stroke-linecap", "round");
  p.setAttribute("stroke-linejoin", "round");
  svg.append(p);
  return svg;
}
const ICONS = {
  back: "M10 3.5L5.5 8l4.5 4.5",
  chev: "M6 3.5L10.5 8 6 12.5",
  check: "M3.5 8.5l3 3 6-7",
  plus: "M8 3v10M3 8h10",
  spark: "M8 2l1.4 3.6L13 7l-3.6 1.4L8 12 6.6 8.4 3 7l3.6-1.4zM12.5 11v3M11 12.5h3",
  link: "M7 9a2.5 2.5 0 003.5 0l2-2A2.5 2.5 0 009 3.5l-.7.7M9 7a2.5 2.5 0 00-3.5 0l-2 2A2.5 2.5 0 007 12.5l.7-.7",
  person: "M8 7.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3 13.5c.6-2.4 2.6-4 5-4s4.4 1.6 5 4",
  pin: "M8 14s4.5-4 4.5-7.5a4.5 4.5 0 00-9 0C3.5 10 8 14 8 14zM8 8.5a2 2 0 100-4 2 2 0 000 4z",
  calendar: "M3 4.5h10v9H3zM3 7.5h10M5.5 2.5v3M10.5 2.5v3",
  sync: "M13 8a5 5 0 01-9 3M3 8a5 5 0 019-3M12.5 2.5V5H10M3.5 13.5V11H6",
  trophy: "M5 2.5h6v3.5a3 3 0 01-6 0zM5 4H3a2 2 0 002 2.5M11 4h2a2 2 0 01-2 2.5M8 9v2.5M5.5 13.5h5",
  brush: "M10.5 2.5l3 3-6 6H4.5v-3zM2.5 13.5h4",
  pen: "M10.5 3l2.5 2.5L6 12.5H3.5V10z",
  copy: "M6 6h7v7.5H6zM3 10.5V2.5h7",
  share: "M8 10V2.5M5 5l3-3 3 3M3.5 8v5.5h9V8",
  chat: "M2.5 3h11v7.5H8L5 13v-2.5H2.5z",
  chart: "M3.5 13.5V8.5M8 13.5V3M12.5 13.5V6",
  polls: "M3 4.5h.01M3 8h.01M3 11.5h.01M6 4.5h7M6 8h5M6 11.5h6.5",
};

const PHOTO_ICONS = {
  photo: "M2.5 3.5h11v9h-11zM2.5 11l3.5-3.5 3 3 1.5-1.5 3 3M10.5 6.2h.01",
  trash: "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5M7 7v3.5M9 7v3.5",
};
const isPhotoUrl = (url) => typeof url === "string" && /^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/club-photos\//.test(url);
// A person: their photo, or the first letter of their name on their colour.
// Until someone picks a colour they get one chosen from their id, out of this
// fixed list of eight, all of them colours the pickers offer. Change an entry
// only when a colour is retired, and keep its place, so only the people who had
// that colour move.
// A club can have no colour (null), so a photo badge or banner isn't tinted and its photo has no
// outline. What is drawn on a plain charcoal instead: the symbol badge, a banner of covers, the tile.
// A person can choose no colour too. That is saved as "none", because null means "never chose"
// and gets a colour picked from the account id.
const NO_COLOUR = "#3b342c";
const DEFAULT_AVATAR_COLOURS = ["#7a3e22", "#22577a", "#3d5a40", "#6b3a5b", "#8a6a1f", "#b84f7a", "#9b3d3d", "#4a4e69"];
const isProfilePhoto = (url) => typeof url === "string" && /^(blob:|https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/profile-photos\/)/.test(url);
const personHasColour = (p) => p?.colour !== "none";
function personColour(p) {
  if (p?.colour === "none") return NO_COLOUR;
  if (/^#[0-9a-f]{6}$/.test(p?.colour || "")) return p.colour;
  let h = 0;
  for (const ch of String(p?.id || p?.name || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return DEFAULT_AVATAR_COLOURS[h % DEFAULT_AVATAR_COLOURS.length];
}
// The letter sits under the photo, so a slow photo fades in over it. With a photo the
// colour is a thin outline around it instead of a fill; with no colour there is no outline.
function personAvatar(p, cls = "") {
  const photo = isProfilePhoto(p?.photo);
  const node = el("span", { class: `avatar is-coloured${photo ? (personHasColour(p) ? " has-photo" : " has-photo no-ring") : ""} ${cls}`.trim(), "aria-hidden": "true",
    style: `--av: ${personColour(p)}`, text: (p?.name || "?").slice(0, 1).toUpperCase() });
  if (photo) {
    const img = el("img", { src: p.photo, alt: "", decoding: "async" });
    img.addEventListener("load", () => img.classList.add("is-loaded"));
    img.addEventListener("error", () => img.remove());
    node.append(img);
    if (img.complete && img.naturalWidth) img.classList.add("is-loaded");
  }
  return node;
}
const hasColour = (c) => /^#[0-9a-f]{6}$/.test(c?.colour || "");
const clubColour = (c) => (hasColour(c) ? c.colour : NO_COLOUR);

// The badge: a symbol on the club colour, or a photo cut to a circle.
// Small badges get a heavier stroke so the symbol still reads. The stroke is in
// grid units: 2.1 on the 24 grid is about 1.9 px on a 44 px badge.
function clubBadge(c, size, cls = "club-badge") {
  const photo = c.badge === "photo" && isPhotoUrl(c.badge_url);
  const node = el("span", { class: photo ? `${cls} is-photo${hasColour(c) ? "" : " no-colour"}` : cls, "aria-hidden": "true", style: `--club: ${clubColour(c)}; --size: ${size}px` });
  if (photo) {
    node.append(el("img", { src: c.badge_url, alt: "", loading: "lazy", decoding: "async" }));
  } else {
    node.append(svgIcon(SYMBOLS[c.symbol] || SYMBOLS.book, Math.round(size * 0.52), size <= 32 ? 2.6 : 2.1, "", 24));
  }
  return node;
}

// The banner: the club's covers in two tilted rows (read books first, then the
// current read, then suggestions), tinted with the club colour so white text
// stays readable. No covers: just the colour. A photo, if the club chose one.
function bannerArt(c, coverWidth = 96) {
  const art = el("div", { class: `banner-art${hasColour(c) ? "" : " no-tint"}`, style: `--club: ${clubColour(c)}` });
  if (c.banner === "photo" && isPhotoUrl(c.banner_url)) {
    art.classList.add("is-photo");
    art.append(el("img", { class: "banner-photo", src: c.banner_url, alt: "", decoding: "async" }));
  } else {
    const covers = (c.covers || []).filter(isCoverUrl);
    if (covers.length) {
      // Enough covers to fill a wide row: repeat the few there are.
      const row = (shift) => {
        const list = [];
        for (let i = 0; i < 14; i++) list.push(covers[(i + shift) % covers.length]);
        return el("div", { class: "banner-row" }, ...list.map((src) =>
          el("img", { src, alt: "", loading: "lazy", decoding: "async", style: `width: ${coverWidth}px; height: ${Math.round(coverWidth * 1.52)}px` })));
      };
      art.append(el("div", { class: "banner-rows" }, row(0), row(Math.min(2, covers.length - 1) || 0)));
    }
  }
  art.append(el("div", { class: "banner-tint" }), el("div", { class: "banner-scrim" }));
  return art;
}

const memberLine = (n) => (n === 1 ? "1 member" : `${n} members`);
const clubSub = (c) => (c.reading?.title ? `Reading ${c.reading.title}` : memberLine(c.members || 0));

/* Your clubs */

const homeEl = byId("home");
const clubHead = byId("club-head");
const clubMain = byId("club-main");

// When the clubs were last asked for, so arriving on Your clubs right after the page
// started doesn't ask a second time.
let clubsAskedAt = 0;
async function loadClubs() {
  clubsAskedAt = Date.now();
  const { data, error } = await db.rpc("my_clubs");
  if (error) throw error;
  rememberClubs(data);
  applyClubs(data);
  if (state.account) loadProfileExtra();
  if (state.account && state.tbr == null) loadTbr();
  if (state.account && state.readList == null) loadReadList();
  // A temporary PIN from the admin has to be replaced, also when the page is reopened later.
  if (state.account && !state.pinChecked) {
    state.pinChecked = true;
    db.rpc("must_change_pin").then(({ data: must }) => { if (must === true) openForcedPin(); });
  }
}

function applyClubs(data) {
  state.account = data?.account || null;
  identify(state.account);
  state.profile = { ...(data?.profile || { colour: null, photo: null }), ...(state.profileExtra || {}) };
  state.clubs = data?.clubs || [];
  // The open club's name, look and covers stay fresh too.
  if (state.club) {
    const fresh = state.clubs.find((c) => c.id === state.club.id);
    if (fresh) { state.club = fresh; renderClubHead(); }
  }
  if (!state.club) renderHome();
}

// The clubs fetched behind the last copy: if you've since left the open club, leave it too.
function afterFreshClubs() {
  if (state.club && !state.clubs.some((c) => c.id === state.club.id)) {
    forgetClub(state.club.id);
    toast(`You're no longer in ${state.club.name}`);
    goHome();
  } else if (state.club && state.clubs.find((c) => c.id === state.club.id)?.suspended) {
    forgetClub(state.club.id);
    toast(`${state.club.name} has been suspended`);
    goHome();
  }
}

// A suspended club can't be opened. Its members see why and can leave it.
function suspendedTile(c) {
  return el("div", { class: "club-suspended", "data-key": `club-${c.slug}` },
    el("div", { class: "club-suspended-head" },
      clubBadge(c, 36, "club-badge ringed"),
      el("div", { class: "club-suspended-words" },
        el("strong", { class: "club-suspended-name", text: c.name }),
        el("span", { class: "admin-sub", text: "Suspended" }))),
    el("p", { class: "join-msg profile-note", text: "The admin suspended this club after a report. You can't open it, but you can leave it." }),
    leaveBlock(c));
}

function clubTile(c) {
  if (c.suspended) return suspendedTile(c);
  return el("button", { class: "club-tile", type: "button", "data-key": `club-${c.slug}`,
    style: `--club: ${clubColour(c)}`, onclick: () => enterClub(c) },
    bannerArt(c, 64),
    // The book being read, for wide screens (phones don't show it).
    c.reading?.title ? el("span", { class: "club-tile-book", "aria-hidden": "true" }, coverNode(c.reading.cover_url, c.reading.title, "cover club-tile-cover", `home-${c.id}`, c.reading)) : null,
    el("span", { class: "club-tile-text" },
      clubBadge(c, 44, "club-badge ringed"),
      el("span", { class: "club-tile-words" },
        el("span", { class: "club-tile-name", text: c.name }),
        el("span", { class: "club-tile-sub", text: clubSub(c) })),
      chevronIcon()));
}

// You, as the profile button on Your clubs shows you.
const accountPerson = () => ({ id: state.account, name: state.clubs[0]?.name_here || "?", ...state.profile });
function paintAccount() {
  const acct = byId("account-btn");
  acct.replaceChildren(personAvatar(accountPerson(), "you-avatar"));
  acct.setAttribute("aria-label", "Profile");
}

// The first thing a stranger sees: what the app is for, in a headline and a line. It
// fades up once; later redraws (a slow sign-in check, a theme change) keep it still.
let helloSeen = false;
function welcomeHello() {
  const hello = el("section", { class: "hello" + (helloSeen ? " seen" : ""), "aria-labelledby": "hello-title" },
    el("h2", { id: "hello-title", class: "hello-title", text: "Pick your next book, together." }),
    el("p", { class: "hello-text", text: "A place for you and your friends to gather, share book recommendations and explore stories you'd never have picked alone." }));
  helloSeen = true;
  return hello;
}

const wideHome = matchMedia("(min-width: 900px)");
wideHome.addEventListener("change", () => { if (!state.club && !homeEl.hidden) renderHome(); });
function renderHome() {
  const signedIn = !!state.account;
  byId("home-title").textContent = signedIn ? "Your clubs" : CONFIG.siteName;
  document.title = CONFIG.siteName;
  byId("account-btn").hidden = !signedIn;
  if (signedIn) paintAccount();
  const focusKey = document.activeElement?.dataset?.key;
  let items = state.clubs.map(clubTile);
  if (signedIn) {
    if (!iconVote) loadIconVote();
    const vote = iconVoteTile(), tbr = tbrTile(), read = readListTile();
    const start = el("button", { class: "club-cta", type: "button", "data-key": "club-start", onclick: openStart },
      svgIcon(ICONS.plus, 16, 1.6), el("span", { text: "Start or join a club" }));
    // Wide screens: the clubs and Start or join as one block, your shelves in a column beside it.
    // Phones keep the one plain list.
    if (wideHome.matches) items = [el("div", { class: "home-clubs" }, ...items, start), el("div", { class: "home-shelf" }, tbr, read, vote)];
    else items.push(vote, tbr, read, start);
    loadNews();
    items.push(el("div", { class: "home-foot" },
      el("button", { class: "btn btn-quiet", type: "button", "data-key": "home-feedback", onclick: (e) => openFeedback(e.currentTarget, "start page") }, "Send feedback"),
      el("button", { class: "btn btn-quiet", type: "button", "data-key": "home-news", onclick: openNews }, "What's new", newsDot())));
  } else {
    // No account on this browser yet: say what this is, then look around first (a tour of a made-up club,
    // nothing to fill in), come in with an invite, or start a club or sign in.
    items.push(welcomeHello());
    items.push(el("div", { class: "welcome-actions" },
      el("button", { class: "btn btn-primary", type: "button", "data-key": "welcome-tour", onclick: openTour }, "Look around first"),
      el("button", { class: "btn", type: "button", "data-key": "welcome-join", onclick: () => openJoinFlow("code") }, "I have an invite"),
      el("p", { class: "hello-more" },
        el("button", { class: "btn btn-quiet hello-signin", type: "button", "data-key": "welcome-create", "aria-label": "Start your own club", onclick: () => openJoinFlow("create") }, "Start your own"),
        el("span", { "aria-hidden": "true", text: "·" }),
        el("button", { class: "btn btn-quiet hello-signin", type: "button", "data-key": "welcome-signin", onclick: () => openJoinFlow("signin") }, "Sign in"))));
  }
  byId("club-list").replaceChildren(...items);
  if (focusKey) document.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

/* The club's banner, folding into a slim strip as you scroll */

let drawnClubLook = null;
function renderClubHead() {
  const c = state.club;
  if (!c) return;
  // The banner and badge are pictures: only draw them again when the club's look changed.
  const look = JSON.stringify(c);
  if (look !== drawnClubLook) {
    drawnClubLook = look;
    clubHead.style.setProperty("--club", clubColour(c));
    byId("club-banner").replaceChildren(bannerArt(c));
    byId("club-badge").replaceWith(Object.assign(clubBadge(c, 48, "club-badge ringed"), { id: "club-badge" }));
  }
  $("site-name").textContent = c.name;
  byId("club-name-small").textContent = c.name;
  byId("club-meta").textContent = memberLine(c.members || 0);
  clubHead.classList.add("tappable");
  document.title = c.name;
}
// The fold runs in three overlapping parts as you scroll, so nothing is ever
// shown twice: the big name leaves first (gone before it reaches the back and
// ··· buttons), the banner lifts into the floating island, then the small name
// arrives. FOLD_END is where the banner sticks (it sticks 88 px up).
const FOLD_END = 88;
const range = (y, a, b) => Math.max(0, Math.min(1, (y - a) / (b - a)));
// CALM as a function of x, for progress that follows the scroll.
function calmAt(x) {
  if (x <= 0 || x >= 1) return Math.max(0, Math.min(1, x));
  const bx = (u) => 3 * 0.33 * u * (1 - u) ** 2 + 3 * 0.2 * u * u * (1 - u) + u ** 3;
  const by = (u) => 3 * u * u * (1 - u) + u ** 3;
  let lo = 0, hi = 1, u = x;
  for (let i = 0; i < 20; i++) { u = (lo + hi) / 2; if (bx(u) < x) lo = u; else hi = u; }
  return by(u);
}
const foldVars = {};
function setFoldVar(name, value) {
  if (foldVars[name] === value) return;
  foldVars[name] = value;
  clubHead.style.setProperty(name, value);
}
let foldFrame = 0, foldLastY = 0, foldSlackTimer = 0;
// The banner is cut from the top by how far the header has scrolled off (--cut). While the page
// is moving fast, the header on screen can be a frame ahead of that number, and the cut would
// leave a thin strip of page above the banner (it shows most when a fling reaches the top). So
// while it moves, cut a little less, by a little more than one scroll step: the
// banner then reaches a little above where it should, never short of the top. It is exact again
// once the scroll rests.
function fold() {
  if (foldFrame || clubHead.hidden) return;
  foldFrame = requestAnimationFrame(() => {
    foldFrame = 0;
    const y = Math.max(0, scrollY);
    const slack = Math.min(FOLD_END, Math.abs(foldLastY - y) * 1.25);
    foldLastY = y;
    setFoldVar("--out", calmAt(range(y, 8, 46)).toFixed(3));
    const cutY = Math.max(0, y - slack);
    setFoldVar("--t", calmAt(range(cutY, 20, FOLD_END)).toFixed(3));
    setFoldVar("--in", calmAt(range(y, 50, 84)).toFixed(3));
    setFoldVar("--cut", `${Math.min(cutY, FOLD_END).toFixed(1)}px`);
    clearTimeout(foldSlackTimer);
    if (slack) foldSlackTimer = setTimeout(() => { foldLastY = y; fold(); }, 120);
  });
}
addEventListener("scroll", fold, { passive: true });

// Stopping halfway leaves the banner half folded, so once the scroll settles
// (and no finger is down) it glides to the nearer end, calmly. Any touch, wheel
// or key takes over at once.
let fingers = 0;
let glide = 0;
const stopGlide = () => { cancelAnimationFrame(glide); glide = 0; };
addEventListener("touchstart", (e) => { fingers = e.touches.length; stopGlide(); }, { passive: true });
addEventListener("touchend", (e) => { fingers = e.touches.length; }, { passive: true });
addEventListener("touchcancel", (e) => { fingers = e.touches.length; }, { passive: true });
for (const type of ["wheel", "keydown", "pointerdown"]) addEventListener(type, stopGlide, { passive: true });
function settleFold() {
  const y = scrollY;
  if (glide || fingers || clubHead.hidden || y <= 0 || y >= FOLD_END) return;
  const to = y < FOLD_END / 2 ? 0 : FOLD_END;
  if (reduceMotion.matches) { scrollTo(0, to); return; }
  const from = y, start = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - start) / 380);
    scrollTo(0, from + (to - from) * calmAt(p));
    glide = p < 1 ? requestAnimationFrame(step) : 0;
  };
  glide = requestAnimationFrame(step);
}
let settleTimer = 0;
if ("onscrollend" in window) addEventListener("scrollend", () => { if (!glide) settleFold(); });
else addEventListener("scroll", () => { clearTimeout(settleTimer); if (!glide) settleTimer = setTimeout(settleFold, 140); }, { passive: true });

/* A calm give at the top of a club ------------------------------------------------
   The whole page gives: the banner stretches from its top edge and the title and cards ride
   down with it. Your finger, wheel or trackpad past the top does it 1:1 with rising resistance,
   and a fling that arrives at the top does it by itself, more the faster it was going. Only a
   finger is 1:1; everything else (wheel notches, a fling, letting go) is one critically damped
   spring that keeps the speed it has, so nothing starts or turns with a snap. It never overshoots
   its goal: it grows and eases back, once. Reduced motion turns it off. */
const GIVE = {
  max: 24,         // px the page can give at most
  hardness: 0.55,  // the rubber band's constant for a pull: lower is stiffer
  wheel: 0.5,      // px of pull per px of wheel delta
  leak: 0.18,      // s: wheel pull relaxes this fast unless more wheel arrives
  flingFrom: 300,  // px/s: a fling arriving slower than this just stops
  flingScale: 2200,// px/s: a fling this far above flingFrom gets 63% of max
  follow: 26,      // 1/s: how fast a wheel notch's stretch grows towards its goal (a spring's rate: about 0.15 s)
  rise: 16,        // 1/s: how fast a fling's stretch grows (gentler than a notch; about 0.2 s to its peak)
  hold: 140,       // ms: a fling pushes towards its peak this long, then lets go
  push: 1.36,      // a fling pushes towards this many times its peak, so letting go lands on the peak
  home: 14,        // 1/s: easing back after letting go of a pull (about 0.35 s)
  fall: 11,        // 1/s: easing back after a fling's peak (a little softer)
};
const giveEls = [byId("club-banner"), clubHead.querySelector(".club-hero-inner"), byId("club-main")];
let giveRaw = 0, giveLeaky = false, giveHeld = false;   // a pull in progress: input before the rubber band
let giveShown = 0, giveVel = 0;                         // what is shown, px, and how fast it is moving, px/s
let giveHit = 0, giveHitAt = -1;                        // a fling's stretch: its height and when it arrived
let giveFrame = 0, giveLast = 0, giveTimer = 0, giveApplied = -1;
// Not while a sheet or dialog is open: it holds the finger, and the page behind stays still.
const giveOn = () => !clubHead.hidden && !reduceMotion.matches && !document.querySelector("dialog[open]");
const giveBand = (x) => GIVE.max * (1 - 1 / (x * GIVE.hardness / GIVE.max + 1));
const giveUnband = (p) => (GIVE.max / GIVE.hardness) * (1 / (1 - Math.min(p, GIVE.max * 0.99) / GIVE.max) - 1);
function requestGive() { if (!giveFrame) giveFrame = requestAnimationFrame(giveTick); }
function giveLetGo(now = performance.now()) {
  if (!giveHeld) return;
  giveHeld = false; giveRaw = 0;                        // the spring takes over with the speed it had
  clearTimeout(giveTimer); requestGive();
}
function giveGrab() {                                   // a hand takes over from whatever was moving
  giveRaw = giveUnband(giveShown); giveHeld = true; giveHitAt = -1;
}
function givePaint(px, native) {
  const key = px + native;
  if (key === giveApplied) return;
  giveApplied = key;
  if (key < 0.05) { for (const n of giveEls) n.style.transform = ""; return; }
  const [banner, inner, main] = giveEls;
  // The banner grows from its top edge by the whole stretch. The browser's own overscroll (older
  // iOS) has already moved everything down by `native`, and the banner takes that back; ours moves
  // nothing by itself, so the title and cards ride down by it, keeping the gap under the banner.
  // It also reaches up to 3 px above the screen (growing with the stretch), so a hairline of page
  // can never show along the top edge, however the frames land.
  const bleed = Math.min(3, key);
  banner.style.transform = `translateY(${-native - bleed}px) scale(${1 + (key + bleed) / clubHead.offsetHeight})`;
  inner.style.transform = main.style.transform = `translateY(${px}px)`;
}
function giveTick(now) {
  giveFrame = 0;
  const dt = giveLast ? Math.min(0.032, (now - giveLast) / 1000) : 1 / 60;
  giveLast = now;
  let goal = 0, rate = GIVE.home;                       // letting go: back to rest
  if (giveHeld && (scrollY >= 1 || !giveOn())) giveLetGo(now);
  if (giveHeld) {
    if (giveLeaky) giveRaw *= Math.exp(-dt / GIVE.leak);
    goal = giveBand(giveRaw); rate = GIVE.follow;       // a wheel gives in notches: the spring eases towards each
    if (!giveLeaky) {                                   // a finger is 1:1; the spring only learns how fast it is going
      giveVel += ((goal - giveShown) / dt - giveVel) * 0.5; giveShown = goal; rate = 0;
    }
  } else if (giveHitAt >= 0) {                          // a fling: push towards its peak for a moment, then let go
    const pushing = now - giveHitAt < GIVE.hold;
    goal = pushing ? giveHit * GIVE.push : 0; rate = pushing ? GIVE.rise : GIVE.fall;
    if (!pushing && giveShown < 0.05 && Math.abs(giveVel) < 2) giveHitAt = -1;
  }
  if (rate) {                                           // one critically damped spring, exact for any frame time
    const e = giveShown - goal, k = Math.exp(-rate * dt), c = giveVel + rate * e;
    giveShown = goal + (e + c * dt) * k; giveVel = (giveVel - rate * c * dt) * k;
    if (!giveHeld && giveHitAt < 0 && giveShown < 0.05 && Math.abs(giveVel) < 2) giveShown = giveVel = 0;
    else if (giveShown < 0) giveShown = giveVel = 0;
  }
  givePaint(giveShown, scrollY < 0 ? -scrollY : 0);
  if (giveHeld || giveShown > 0 || giveVel > 0 || giveHitAt >= 0 || scrollY < 0) requestGive(); else giveLast = 0;
}
// Wheel and trackpad: only when already at the top and heading up.
addEventListener("wheel", (e) => {
  if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || !giveOn()) return;
  const d = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1);
  if (d < 0 && scrollY < 1) {
    if (!giveHeld) giveGrab();
    giveLeaky = true;
    giveRaw = Math.min(giveRaw - d * GIVE.wheel, GIVE.max * 8);
    clearTimeout(giveTimer); giveTimer = setTimeout(() => giveLetGo(), 90);
    requestGive();
  }
}, { passive: true });
// A finger: once the page is at the top, pulling down stretches it.
let giveAnchor = null;
addEventListener("touchstart", (e) => { giveAnchor = e.touches.length === 1 && scrollY < 1 ? e.touches[0].clientY : null; }, { passive: true });
addEventListener("touchmove", (e) => {
  if (e.touches.length !== 1 || !giveOn()) return;
  const y = e.touches[0].clientY;
  if (scrollY >= 1) { giveAnchor = null; return; }
  if (giveAnchor === null || y < giveAnchor) giveAnchor = y;
  if (y > giveAnchor) {
    if (!giveHeld) { giveGrab(); giveAnchor = y - giveRaw; }   // picks up where the stretch was
    giveLeaky = false; giveRaw = y - giveAnchor; requestGive();
  } else if (giveHeld) giveLetGo();
}, { passive: true });
for (const type of ["touchend", "touchcancel"]) addEventListener(type, () => { giveAnchor = null; if (giveHeld && !giveLeaky) giveLetGo(); }, { passive: true });
// A fling that reaches the top at speed: the faster, the bigger the stretch, flattening towards
// max. Jumps (scrollTo(0, 0) on changing view), a finger dragging, the fold's own glide and slow
// arrivals give nothing.
let giveLastY = scrollY, giveLastAt = 0, giveSpeed = 0, giveRun = 0;
addEventListener("scroll", () => {
  const now = performance.now(), y = scrollY;
  if (y < 0) { requestGive(); return; }                 // the browser's own overscroll: follow it
  const dy = giveLastY - y, dtMs = now - giveLastAt;
  const smooth = dtMs > 0 && dtMs < 64 && Math.abs(dy) < 200;
  if (y < 1 && giveLastY >= 1 && giveRun >= 3 && giveSpeed > GIVE.flingFrom && !fingers && !giveHeld && !glide && giveOn()) {
    giveHit = GIVE.max * (1 - Math.exp(-(giveSpeed - GIVE.flingFrom) / GIVE.flingScale));
    giveHitAt = now; requestGive();
  }
  giveRun = dy > 0 && smooth ? giveRun + 1 : 0;
  giveSpeed = smooth && dy > 0 ? giveSpeed * 0.4 + (dy / dtMs * 1000) * 0.6 : 0;   // smoothed over a few frames
  giveLastY = y; giveLastAt = now;
}, { passive: true });
byId("club-home").append(svgIcon(ICONS.back, 22, 2));
byId("club-menu-btn").append(Object.assign(dotsIcon(), { style: "width: 22px; height: 22px; fill: currentColor" }));
byId("club-home").addEventListener("click", () => goHome());
byId("club-menu-btn").addEventListener("click", () => openMenu());
// The banner itself is a button. For organisers the member count goes to Members and
// anywhere else on it to Club settings; for everyone else all of it goes to Members.
// Back and ··· keep their own clicks.
clubHead.addEventListener("click", (e) => {
  if (!state.member || e.target.closest(".glyph-btn")) return;
  // Once the big name has faded out on scroll, its count can't be tapped any more.
  const onCount = e.target.closest("#club-meta") && Number(foldVars["--out"] || 0) < 0.5;
  openClubTab(onCount || !isOrganiser() ? "members" : "settings");
});

/* Moving between Your clubs and a club */

// The incoming view settles in: a soft fade, and a club also drifts in a little
// from the right, the way it sits deeper than Your clubs.
function settleIn(nodes, dx) {
  if (firstView) { firstView = false; return; }
  for (const n of nodes) {
    n.animate(reduceMotion.matches ? { opacity: [0, 1] } : { opacity: [0, 1], transform: [`translateX(${dx}px)`, "none"] },
      { duration: reduceMotion.matches ? 200 : 380, easing: CALM });
  }
}
let firstView = true;

function clearClub() {
  closeClubFind(false);
  renderedSig = null;
  freshSeen = false;
  coverKeep.clear();
  cardCache.clear();
  drawnClubLook = null;
  state.books = [];
  state.marks = [];
  state.member = null;
  state.ranking = [];
  state.suggesters = new Map();
  state.scores = new Map();
  state.myRatings = new Map();
  state.meetings = [];
  state.lookback = null;
  state.polls = [];
  pollView = null;
  pollDraft = null;
  state.memberCount = 0;
  meetMembers = null;
  invited = null;
  for (const s of [sheet, rankSheet, statsSheet, clubSheet]) if (s.open) s.close();
  // The book and meeting screens belong to the club too, and so does an open form: leave and come
  // back (back, then forward) and the club starts from its list, not from a half-finished edit.
  if (bookEl.open) hideBookScreen(false);
  if (meetingEl.open) hideMeeting(false);
  state.formOpen = false;
  state.editingId = null;
  state.armedDelete = null;
  if (trimEl.open) { trimAutoClosed = true; trimEl.close(); }
}

const endClubLink = () => document.documentElement.classList.remove("club-link");

async function enterClub(c, { push = true } = {}) {
  if (c.suspended) { toast(`${c.name} is suspended`); return; }
  track("club_opened");
  endClubLink();
  clearClub();
  state.club = c;
  if (push) history.pushState({ club: c.slug }, "", `?club=${encodeURIComponent(c.slug)}`);
  homeEl.hidden = true;
  clubHead.hidden = false;
  clubMain.hidden = false;
  renderClubHead();
  scrollTo(0, 0);
  fold();
  // The last club's books leave at once; the next ones arrive with the load.
  for (const id of ["reading", "board"]) {
    $(id).setAttribute("aria-busy", "true");
    $(id).replaceChildren(...skeletons[id].map((n) => n.cloneNode(true)));
  }
  // The Suggest card is there from the first paint (anyone who can write has it), so it is held a place too.
  if (state.canWrite) $("board").prepend(el("div", { class: "add-card add-skel", "aria-hidden": "true" }));
  byId("shelf").replaceChildren();
  $("shelf-section").hidden = true;
  $("reading-section").hidden = false;
  $("topbar").hidden = true;
  settleIn([clubHead, clubMain], 24);
  subscribe();
  const shown = state.canWrite && showLastSeenClub();
  try {
    await load();
  } catch {
    if (shown) notice("Couldn't refresh the list. Reload the page to try again.");
    else {
      $("loading").hidden = false;
      $("loading").textContent = "Couldn't load the club. Try again in a minute.";
    }
  }
}

function goHome({ push = true } = {}) {
  endClubLink();
  clearClub();
  state.club = null;
  if (push) history.pushState({}, "", location.pathname);
  clubHead.hidden = true;
  clubMain.hidden = true;
  $("topbar").hidden = true;
  document.body.classList.remove("has-topbar");
  homeEl.hidden = false;
  renderHome();
  scrollTo(0, 0);
  settleIn([homeEl], 0);
  subscribe();
  if (Date.now() - clubsAskedAt > 3000) loadClubs().catch(() => {});
}

// The address says where you are: ?club=<name> for a club, ?join=<code> for an invite.
async function route({ push = false } = {}) {
  const q = new URLSearchParams(location.search);
  const slug = q.get("club");
  const code = q.get("join");
  const c = slug && state.clubs.find((x) => x.slug === slug);
  if (c) {
    if (state.club?.id !== c.id) await enterClub(c, { push });
  } else if (state.club || homeEl.hidden) {
    goHome({ push: false });
    if (slug) history.replaceState({}, "", location.pathname);
  }
  if (code) {
    history.replaceState(history.state, "", c ? `?club=${encodeURIComponent(c.slug)}` : location.pathname);
    openJoinFlow("invite", { code });
  }
}
addEventListener("popstate", () => route());

/* Start or join (the button under your clubs) */

const startSheet = bottomSheet(byId("start"), "start-grip", "start-close", () => byId("club-list").querySelector(".club-cta")?.focus({ preventScroll: true }));
function openStart() { startSheet.show(); }
byId("start-create").addEventListener("click", () => { startSheet.close(); openJoinFlow("create"); });
byId("start-join").addEventListener("click", () => { startSheet.close(); openJoinFlow("code"); });
byId("start-find").addEventListener("click", () => { startSheet.close(); openFind(); });

/* Icon vote (temporary): everyone picks up to three of nine icons for the app, in order, and the points
   work like the top 3 books (10, 8, 5), shown 0-100. Scores show once you've voted.
   supabase/migrations/20261216000100_icon-vote.sql */

const VOTE_ICONS = ["k1", "k2", "k3", "h1y", "h2y", "j1y", "h1d", "h2d", "j1d"];
const voteIconSrc = (id) => `icons/vote/${id}.svg`;
let iconVote = null;      // { mine, voters, results } from the database
let votePicks = [];       // what the sheet shows; saved a moment after the last tap
let voteSaveTimer = 0;
let voteSeq = 0;

function iconVoteTile() {
  const mine = iconVote?.mine?.length ? iconVote.mine : null;
  const preview = mine || ["k1", "h1y", "j1y"];
  return el("button", { class: "vote-row" + (mine ? " voted" : ""), type: "button", "data-key": "icon-vote-open", "aria-haspopup": "dialog", onclick: openIconVote },
    el("span", { class: "vote-row-icons", "aria-hidden": "true" }, ...preview.map((id) => el("img", { src: voteIconSrc(id), alt: "", width: 30, height: 30 }))),
    el("span", { class: "tbr-row-text" }, el("b", { text: mine ? "Your Merly icon picks" : "Pick Merly's icon" })),
    chevronIcon());
}

async function loadIconVote() {
  const seq = ++voteSeq;
  const { data, error } = await db.rpc("icon_vote");
  if (seq !== voteSeq || error || !data) return;
  iconVote = data;
  if (!byId("icon-vote").open) votePicks = [...(data.mine || [])];
  paintIconVote();
  const row = byId("club-list").querySelector(".vote-row");
  if (row) row.replaceWith(iconVoteTile());
}

const voteSheet = bottomSheet(byId("icon-vote"), "icon-vote-grip", "icon-vote-close", () => {
  flushIconVote();
  byId("club-list").querySelector(".vote-row")?.focus({ preventScroll: true });
});
function openIconVote() {
  votePicks = [...(iconVote?.mine || [])];
  paintIconVote();
  voteSheet.show();
  loadIconVote();
}

function paintIconVote() {
  const grid = byId("icon-vote-grid");
  if (!grid.children.length) {
    VOTE_ICONS.forEach((id, i) => grid.append(el("button", { class: "vote-pick", type: "button", "data-icon": id, onclick: () => tapIcon(id) },
      el("img", { src: voteIconSrc(id), alt: "", width: 96, height: 96 }),
      el("span", { class: "vote-num", "aria-hidden": "true", text: String(i + 1) }),
      el("span", { class: "vote-rank", "aria-hidden": "true" }),
      el("span", { class: "vote-score", "aria-hidden": "true" }))));
  }
  const saved = !!iconVote?.mine?.length;
  const scores = Object.fromEntries((iconVote?.results || []).map((r) => [r.icon, r]));
  grid.classList.toggle("show-scores", saved);
  grid.querySelectorAll(".vote-pick").forEach((b, i) => {
    const id = b.dataset.icon, at = votePicks.indexOf(id), r = scores[id];
    b.setAttribute("aria-pressed", at >= 0);
    if (at >= 0) b.querySelector(".vote-rank").textContent = String(at + 1);
    b.querySelector(".vote-score").textContent = r && r.points > 0 ? String(r.score) : "–";
    b.setAttribute("aria-label", `Icon ${i + 1}` + (at >= 0 ? `, your pick ${at + 1}` : "") + (saved && r ? `, ${r.points > 0 ? r.score + " points" : "no points yet"}` : ""));
  });
  const n = iconVote?.voters || 0;
  byId("icon-vote-foot").textContent = !votePicks.length ? "Pick up to three icons, your favourite first."
    : saved ? `${n} ${n === 1 ? "person has" : "people have"} voted.` : "";
}

// Tap to pick, tap again to take it back. With three picked, a new one takes the place of your third.
function tapIcon(id) {
  const at = votePicks.indexOf(id);
  if (at >= 0) votePicks.splice(at, 1);
  else if (votePicks.length < 3) votePicks.push(id);
  else votePicks[2] = id;
  paintIconVote();
  clearTimeout(voteSaveTimer);
  voteSaveTimer = setTimeout(saveIconVote, 500);
}

function flushIconVote() {
  if (!voteSaveTimer) return;
  clearTimeout(voteSaveTimer);
  saveIconVote();
}

async function saveIconVote() {
  voteSaveTimer = 0;
  const picks = [...votePicks];
  if (JSON.stringify(picks) === JSON.stringify(iconVote?.mine || [])) return;
  const seq = ++voteSeq;
  const { data, error } = await db.rpc("set_icon_vote", { p_icons: picks });
  if (error) { toast("Couldn't save your vote. Try again in a moment."); return; }
  if (seq !== voteSeq || !data) return;
  iconVote = data;
  paintIconVote();
  const row = byId("club-list").querySelector(".vote-row");
  if (row) row.replaceWith(iconVoteTile());
}

/* Find a club: public clubs, searched by name. Private clubs never show up here. A result opens the
   same invite page as a link would, where someone without an account makes one on the way in. */

const findSheet = bottomSheet(byId("find"), "find-grip", "find-close", () => byId("club-list").querySelector(".club-cta")?.focus({ preventScroll: true }));
const findField = byId("find-input");
let findSeq = 0;
let findTimer;
function openFind() {
  findField.value = "";
  byId("find-results").replaceChildren();
  byId("find-note").textContent = "";
  findSheet.show();
  searchClubs();
}
findField.addEventListener("input", () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(searchClubs, 250);
});
findField.addEventListener("keydown", (e) => { if (e.key === "Enter") { clearTimeout(findTimer); searchClubs(); } });

const findSub = (c) => [memberLine(c.members || 0), c.reading?.title ? `Reading ${c.reading.title}` : null].filter(Boolean).join(" · ");
function findTile(c) {
  return el("button", { class: "club-tile" + (c.description ? " has-about" : ""), type: "button", "data-key": `find-${c.slug}`, style: `--club: ${clubColour(c)}`,
    onclick: () => { findSheet.close(); openJoinFlow("invite", { code: c.code }); } },
    bannerArt(c, 64),
    clubTileText(c, c.member ? `You're in · ${findSub(c)}` : findSub(c), chevronIcon()));
}
// The words on a club's banner tile: badge, name and a line under it, then the club's own description when it
// wrote one, so what the club says about itself sits on its own banner.
function clubTileText(c, sub, end = null, badge = 44) {
  const row = el("span", { class: "club-tile-row" },
    clubBadge(c, badge, "club-badge ringed"),
    el("span", { class: "club-tile-words" },
      el("span", { class: "club-tile-name", text: c.name }),
      el("span", { class: "club-tile-sub", text: sub })),
    end);
  return el("span", { class: "club-tile-text" }, row, c.description ? el("span", { class: "club-tile-about", text: c.description }) : null);
}
async function searchClubs() {
  const seq = ++findSeq;
  const typed = findField.value.trim();
  const { data, error } = await db.rpc("search_clubs", { p_query: typed });
  if (seq !== findSeq) return; // a newer search is on its way
  const note = byId("find-note");
  if (error) {
    note.textContent = /RATE_LIMITED/.test(error.message || "") ? "Too many searches. Wait a few minutes and try again." : "Couldn't search. Try again.";
    byId("find-results").replaceChildren();
    return;
  }
  const clubs = data || [];
  note.textContent = clubs.length ? (typed ? "" : "Public clubs") : typed ? `No public club has “${typed}” in its name.` : "No public clubs yet. A club that is private doesn't show up here.";
  byId("find-results").replaceChildren(...clubs.map(findTile));
}

/* Names, PINs and codes: one small dialog with a few steps */

const joinEl = byId("join");
let flow = null; // { mode: "code" | "invite" | "profile" | "create" | "signin", code, preview, colour, symbol }
let afterJoin = null;

// A field that caused an error gets a red outline that fades in and then out.
function flagField(...ids) {
  for (const id of ids.flat()) {
    const i = typeof id === "string" ? byId(id) : id;
    if (!i) continue;
    i.classList.remove("flag");
    void i.offsetWidth;
    i.classList.add("flag");
    i.addEventListener("animationend", () => i.classList.remove("flag"), { once: true });
  }
}
function joinMessage(text, isError = false, ...fields) {
  if (isError) flagField(...fields);
  const m = byId("join-msg");
  const wrap = m.closest(".join-msg-wrap");
  // Hints and a change of step settle at once; only an error eases open.
  if (!isError) wrap.classList.add("instant");
  m.textContent = text;
  m.classList.toggle("error", isError);
  if (!isError) { void wrap.offsetHeight; wrap.classList.remove("instant"); }
}
const field = (label, input) => el("label", {}, label, input);
const nameInput = (id, value = "") => el("input", { id, maxlength: "30", autocomplete: "nickname", placeholder: "Alex", value });
// The username is how you sign in: lowercase letters, numbers, dot, dash, underscore.
// Typing anything else is quietly dropped, so what you see is what gets sent.
const USERNAME_RE = /^[a-z0-9._-]{3,20}$/;
const usernameInput = (id) => {
  const i = el("input", { id, maxlength: "20", autocomplete: "username", autocapitalize: "none", spellcheck: "false", placeholder: "alex" });
  i.addEventListener("input", () => { i.value = i.value.toLowerCase().replace(/[^a-z0-9._-]/g, ""); });
  return i;
};
const pinInput = (id) => {
  const i = el("input", { id, inputmode: "numeric", pattern: "[0-9]*", maxlength: "4", autocomplete: "off", placeholder: "••••", class: "pin-input" });
  i.addEventListener("input", () => { i.value = i.value.replace(/\D/g, "").slice(0, 4); });
  return i;
};

function colourPicker(selected, onPick, { none = false } = {}) {
  const pick = (e, c) => {
    for (const b of e.currentTarget.parentNode.children) b.setAttribute("aria-checked", String(b === e.currentTarget));
    onPick(c);
  };
  return el("div", { class: "swatches", role: "radiogroup", "aria-label": "Colour" },
    none ? el("button", { type: "button", class: "swatch swatch-none", role: "radio", "aria-checked": String(selected == null),
      "aria-label": "No colour", title: "No colour", onclick: (e) => pick(e, null) }) : null,
    ...CLUB_COLOURS.map((c) => el("button", { type: "button", class: "swatch", role: "radio", style: `--club: ${c}`,
      "aria-checked": String(c === selected), "aria-label": c, onclick: (e) => pick(e, c) })));
}
function symbolPicker(selected, colour, onPick) {
  return el("div", { class: "symbols", role: "radiogroup", "aria-label": "Badge" },
    ...PICKER_SYMBOLS.map((s) => el("button", { type: "button", class: "symbol-pick", role: "radio",
      "aria-checked": String(s === selected), "aria-label": SYMBOL_NAMES[s], style: `--club: ${colour || NO_COLOUR}`, onclick: (e) => {
        for (const b of e.currentTarget.parentNode.children) b.setAttribute("aria-checked", String(b === e.currentTarget));
        onPick(s);
      } }, svgIcon(SYMBOLS[s], 19, 2.3, "", 24))));
}

// Photos for a club that doesn't exist yet. The photo is cut to size here and kept in the browser;
// it goes to storage once the club is made, because only a club's organisers can write to its folder.
function pickCreatePhoto(key) {
  const f = flow;
  const input = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp" });
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const blob = await centreCrop(file, key);
      if (flow !== f) return;
      releaseCreatePhoto(f, key);
      f[`${key}Blob`] = blob;
      f[`${key}Url`] = URL.createObjectURL(blob);
      f[key] = "photo";
      f.redraw();
      joinEl.querySelector(`[data-key="create-${key}-photo"]`)?.focus({ preventScroll: true });
    } catch {
      if (flow === f) joinMessage("That file isn't a photo we can open.", true);
    }
  });
  input.click();
}
function releaseCreatePhoto(f, key) {
  if (f[`${key}Url`]) URL.revokeObjectURL(f[`${key}Url`]);
  f[`${key}Url`] = f[`${key}Blob`] = null;
}
// The middle of a photo, cut to the shape and size a club's badge or banner is stored at.
async function centreCrop(file, key) {
  const bitmap = await createImageBitmap(file);
  try {
    const out = CROP_OUT[key];
    const ratio = out.w / out.h;
    const sw = Math.min(bitmap.width, bitmap.height * ratio);
    const sh = sw / ratio;
    const w = Math.min(out.w, Math.round(sw));
    const canvas = el("canvas", { width: String(w), height: String(Math.round(w / ratio)) });
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, (bitmap.width - sw) / 2, (bitmap.height - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height);
    return await new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("no image"))), "image/jpeg", 0.85));
  } finally { bitmap.close?.(); }
}
// Sends the photos chosen while starting a club, now that it exists. The club is made either way.
async function addNewClubPhotos(f, clubId) {
  const look = { badge: f.badge, symbol: f.symbol, badge_url: null, banner: f.banner, banner_url: null };
  const uploaded = [];
  try {
    for (const key of ["badge", "banner"]) {
      if (f[key] !== "photo" || !f[`${key}Blob`]) continue;
      const path = `${clubId}/${key}-${Date.now()}.jpg`;
      const { error } = await db.storage.from("club-photos").upload(path, f[`${key}Blob`], { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      uploaded.push(path);
      look[`${key}_url`] = db.storage.from("club-photos").getPublicUrl(path).data.publicUrl;
    }
    if (!uploaded.length) return true;
    const { data, error } = await db.rpc("update_club", { p_club: clubId, p_name: f.name.trim(), p_colour: f.colour, p_badge: look.badge === "photo" && look.badge_url ? "photo" : "symbol",
      p_symbol: look.symbol, p_badge_url: look.badge_url, p_banner: look.banner === "photo" && look.banner_url ? "photo" : "covers", p_banner_url: look.banner_url });
    if (error || !data?.ok) throw error || new Error(data?.error);
    return true;
  } catch {
    if (uploaded.length) db.storage.from("club-photos").remove(uploaded);
    return false;
  }
}

// Who is in the club, for the welcome on the invite page: their faces, then a line naming a few of them.
function inviteWelcome(p) {
  const faces = p.faces || [];
  const total = Math.max(p.members || 0, faces.length);
  const shown = faces.map((x) => x.name).slice(0, total > 3 ? 2 : 3);
  const rest = total - shown.length;
  const who = !shown.length ? "" : rest > 0 ? `${shown.join(", ")} and ${rest === 1 ? "1 other" : `${rest} others`}`
    : shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
  const line = [who ? `${who} ${total === 1 ? "is" : "are"} in.` : "", p.reading?.title ? `${total === 1 ? "They're" : "They're"} reading ${p.reading.title}.` : ""].filter(Boolean).join(" ");
  return el("div", { class: "invite-welcome" },
    faces.length ? el("div", { class: "invite-faces" }, ...faces.map((x) => personAvatar(x, "invite-face"))) : null,
    line ? el("p", { class: "invite-who", text: line }) : null);
}

function renderFlow() {
  const f = flow;
  const signedIn = !!state.account;
  const body = byId("join-body");
  const title = byId("join-title");
  const ok = byId("join-ok");
  joinMessage("");
  byId("join-cancel").textContent = "Cancel";
  byId("join-cancel").hidden = false;
  if (f.mode === "code") {
    title.textContent = "Join a club";
    ok.textContent = "Continue";
    body.replaceChildren(field("Invite code", el("input", { id: "join-code", maxlength: "60", autocomplete: "off", autocapitalize: "none", spellcheck: "false", placeholder: "k7m2xq9p", value: f.code || "" })));
    body.append(el("p", { class: "join-alt" }, "No code? ",
      el("button", { class: "link-underlined", type: "button", "data-key": "join-find", onclick: () => { joinEl.close(); openFind(); } }, "Find a public club")));
    joinMessage("Ask your friends for an invite code.");
  } else if (f.mode === "invite") {
    // Three steps for someone new: an account (username and PIN; an existing username signs in),
    // a welcome to the club with who is in it, then the name they go by here, filled in from the username.
    // Someone who already has an account starts at the welcome.
    const p = f.preview;
    const step = p.member ? "open" : !signedIn ? "account" : f.step === "name" ? "name" : "welcome";
    title.textContent = { open: p.name, account: "Create your account", welcome: `Welcome to ${p.name}`, name: "Who should we say has joined?" }[step];
    ok.textContent = { open: "Open", account: "Continue", welcome: "Continue", name: "Join" }[step];
    const tile = el("div", { class: "invite-tile" + (p.description ? " has-about" : ""), style: `--club: ${clubColour(p)}` }, bannerArt(p, 48),
      clubTileText(p, clubSub(p), null, 40));
    if (step === "account") {
      body.replaceChildren(tile,
        field("Username", usernameInput("join-username")),
        field("4-digit PIN", pinInput("join-pin")),
        // Not the point of this screen, so it stays quiet. Typing an existing username and its PIN above also works.
        el("p", { class: "join-alt" }, "Already have an account? ",
          el("button", { class: "link-underlined", type: "button", "data-key": "join-signin", onclick: () => {
            flow = { mode: "signin", code: f.code };
            renderFlow();
            joinEl.querySelector("input")?.focus();
          } }, "Sign in")));
    } else if (step === "welcome") {
      body.replaceChildren(tile, inviteWelcome(p));
    } else if (step === "name") {
      body.replaceChildren(tile, field("Your name", nameInput("join-name", f.myName || p.my_name || "")),
        el("p", { class: "join-hint", text: "That's the name the others will see." }));
    } else body.replaceChildren(tile);
  } else if (f.mode === "profile") {
    // Step one of starting a club: who you are. The club comes next.
    title.textContent = "Create your profile";
    ok.textContent = "Continue";
    body.replaceChildren(field("Username", usernameInput("join-username")), field("4-digit PIN", pinInput("join-pin")));
  } else if (f.mode === "create") {
    title.textContent = "Start a new club";
    ok.textContent = "Start";
    f.badge ||= "symbol";
    f.banner ||= "covers";
    const preview = el("span", { class: "create-badge" });
    const paint = () => preview.replaceChildren(f.badge === "photo" && f.badgeUrl
      ? el("span", { class: `club-badge is-photo${f.colour ? "" : " no-colour"}`, "aria-hidden": "true", style: `--club: ${f.colour || NO_COLOUR}; --size: 44px` }, el("img", { src: f.badgeUrl, alt: "", decoding: "async" }))
      : clubBadge({ colour: f.colour, symbol: f.symbol }, 44, "club-badge"));
    paint();
    const nameField = el("input", { id: "create-name", maxlength: "40", autocomplete: "off", placeholder: "Sci-fi Sundays", value: f.name || "" });
    nameField.addEventListener("input", () => { f.name = nameField.value; });
    // Badge and Banner each have two tabs; Photo shows the photo, or opens the picker when there is none yet.
    const choice = (key, options) => el("div", { class: "seg", role: "group" }, ...options.map(([v, label]) =>
      el("button", { type: "button", "aria-pressed": String(f[key] === v), "data-key": `create-${key}-${v}`, onclick: () => {
        if (v === "photo" && !f[`${key}Url`]) { pickCreatePhoto(key); return; }
        f[key] = v;
        renderCreateFields();
      } }, label)));
    const photoPanel = (key) => {
      const act = (name, icon, label, onclick, cls = "") =>
        el("button", { class: `btn photo-action ${cls}`.trim(), type: "button", "data-key": `create-${key}-${name}`, "aria-label": `${label} ${key} photo`, onclick }, svgIcon(icon, 16, 1.5), el("span", { text: label }));
      if (!f[`${key}Url`]) return el("div", { class: `photo-current is-${key}` }, el("div", { class: "photo-actions" }, act("upload", PHOTO_ICONS.photo, "Choose a photo", () => pickCreatePhoto(key))));
      return el("div", { class: `photo-current is-${key}` },
        el("span", { class: "photo-thumb" }, el("img", { src: f[`${key}Url`], alt: `Chosen ${key} photo`, decoding: "async" })),
        el("div", { class: "photo-actions" },
          act("replace", PHOTO_ICONS.photo, "Replace", () => pickCreatePhoto(key)),
          act("remove", PHOTO_ICONS.trash, "Remove", () => {
            releaseCreatePhoto(f, key);
            f[key] = key === "badge" ? "symbol" : "covers";
            renderCreateFields();
            body.querySelector(`[data-key="create-${key}-${f[key]}"]`)?.focus({ preventScroll: true });
          }, "sheet-remove")));
    };
    const symbols = symbolPicker(f.symbol, f.colour, (s) => { f.symbol = s; paint(); });
    const fields = el("div", { class: "create-fields" });
    function renderCreateFields() {
      paint();
      fields.replaceChildren(
        el("div", { class: "member-field" }, el("span", { class: "member-label", text: "Badge" }),
          choice("badge", [["symbol", "Symbol"], ["photo", "Photo"]]),
          f.badge === "photo" ? photoPanel("badge") : symbols),
        el("div", { class: "member-field" }, el("span", { class: "member-label", text: "Banner" }),
          choice("banner", [["covers", "Covers"], ["photo", "Photo"]]),
          f.banner === "photo" ? photoPanel("banner") : null));
    }
    f.redraw = renderCreateFields; // a photo arriving from the picker redraws just these fields
    body.replaceChildren(
      el("div", { class: "create-name" }, preview, field("Club name", nameField)),
      el("div", { class: "member-field" }, el("span", { class: "member-label", text: "Colour" }),
        colourPicker(f.colour, (c) => { f.colour = c; paint(); symbols.querySelectorAll(".symbol-pick").forEach((b) => b.style.setProperty("--club", c)); })),
      fields);
    renderCreateFields();
  } else if (f.mode === "myname") {
    // Step two of starting a club: the name your friends see. The club details come next.
    title.textContent = "What should the members of the club call you?";
    ok.textContent = "Continue";
    body.replaceChildren(field("Your name", nameInput("join-name", f.myName || "")),
      el("p", { class: "join-hint", text: "That's the name the others will see." }));
  } else if (f.mode === "forgot") {
    title.textContent = "Forgot your PIN?";
    ok.textContent = "Ask my organisers";
    body.replaceChildren(field("Username", usernameInput("join-username")));
    joinMessage("We ask the organisers of your clubs to check it's you. Once one confirms, the admin sends you a temporary PIN.");
  } else if (f.mode === "forgot-sent") {
    title.textContent = "Forgot your PIN?";
    ok.textContent = "Done";
    byId("join-cancel").hidden = true;
    body.replaceChildren(el("p", { class: "join-msg forgot-sent", text: "If that account exists, its organisers have been asked. Once one confirms it's you, the admin sends you a temporary PIN, and you choose your own when you sign in." }));
  } else {
    title.textContent = "Welcome back";
    ok.textContent = "Sign in";
    body.replaceChildren(field("Username", usernameInput("join-username")), field("4-digit PIN", pinInput("join-pin")),
      el("button", { class: "btn btn-quiet", type: "button", "data-key": "join-forgot", onclick: () => {
        flow = { mode: "forgot" };
        renderFlow();
        joinEl.querySelector("input")?.focus();
      } }, "Forgot PIN?"));
  }
}

async function openJoinFlow(mode, { code = "" } = {}) {
  // Starting a club takes an account: someone new makes their profile first, then the club.
  // Either way the name your friends see comes before the club details.
  if (mode === "create") mode = state.account ? "myname" : "profile";
  flow = { mode, code, colour: CLUB_COLOURS[1], symbol: "book", myName: mode === "myname" ? state.clubs[0]?.name_here || "" : "" };
  flowStarted = { mode, done: false };
  track("join_flow_opened", { mode });
  if (mode === "invite") {
    const ok = await loadPreview(code);
    if (!ok) { flow.mode = "code"; renderFlow(); joinMessage(previewLimited ? FLOW_ERRORS.RATE_LIMITED : "That invite doesn't work anymore. Ask for a new link.", true, "join-code"); }
  } else renderFlow();
  if (!joinEl.open) joinEl.showModal();
  joinEl.querySelector("input")?.focus();
}

let flowStarted = null; // { mode, done }: how the open start/join sheet began, and whether it got to the end
let previewLimited = false; // the last invite lookup was refused for too many wrong codes
async function loadPreview(code) {
  const { data, error } = await db.rpc("club_preview", { p_code: code });
  previewLimited = /RATE_LIMITED/.test(error?.message || "");
  if (error || !data) return false;
  flow.mode = "invite";
  flow.code = code;
  flow.preview = data;
  renderFlow();
  return true;
}

// Kept for anything that needs a name first: inside a club you always have one,
// so this only signs someone in.
function openJoin(action) {
  afterJoin = action || null;
  openJoinFlow("signin");
}

byId("join-cancel").addEventListener("click", () => { afterJoin = null; joinEl.close(); });
joinEl.addEventListener("close", () => {
  if (flowStarted && !flowStarted.done) track("join_flow_abandoned", { mode: flowStarted.mode, step: flow?.mode || null });
  flowStarted = null;
  if (flow) for (const key of ["badge", "banner"]) releaseCreatePhoto(flow, key);
});
joinEl.addEventListener("click", (e) => { if (e.target === joinEl) { afterJoin = null; joinEl.close(); } });
// How long a PIN lock lasts: 15 minutes, then 1 hour, then 24 hours.
const lockedText = (min) => {
  const t = !min ? "a while" : min >= 1440 ? "24 hours" : min > 60 ? `${Math.ceil(min / 60)} hours` : min === 60 ? "1 hour" : `${min} minutes`;
  return `Too many wrong PINs. Wait ${t} and try again.`;
};
const ERROR_FIELDS = {
  NAME_TAKEN: "join-name", BAD_YOUR_NAME: "join-name", BAD_NAME: "create-name",
  USERNAME_TAKEN: "join-username", BAD_USERNAME: "join-username", BAD_PIN: "join-pin",
  WRONG_USERNAME_OR_PIN: ["join-username", "join-pin"], LOCKED: ["join-username", "join-pin"], BAD_CODE: "join-code",
};
const FLOW_ERRORS = {
  NAME_TAKEN: "Unfortunately, that name is taken.",
  WRONG_USERNAME_OR_PIN: "That username and PIN don't match. Check both and try again.",
  USERNAME_TAKEN: "That username is taken. Try another.",
  BAD_USERNAME: "A username is 3 to 20 characters: letters, numbers, dots, dashes and underscores.",
  LOCKED: "Too many wrong PINs. Wait a while and try again.",
  RATE_LIMITED: "Too many tries from this phone. Wait a few minutes and try again.",
  BAD_NAME: "Names can be up to 30 characters.",
  BAD_YOUR_NAME: "Your name can be up to 30 characters.",
  BAD_PIN: "The PIN needs exactly 4 digits.",
  BAD_CODE: "That code doesn't match a club. Check it and try again.",
  TOO_MANY_CLUBS: "You can be in up to 3 clubs. Leave one first.",
};

// A new username makes an account; one that exists signs in with its PIN.
async function signInOrUp(username, pin) {
  const made = await db.rpc("create_account", { p_username: username, p_pin: pin });
  if (made.data?.error !== "USERNAME_TAKEN") return made;
  return db.rpc("claim_member", { p_username: username, p_pin: pin });
}

byId("join-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = flow;
  if (!f) return;
  const val = (id) => byId(id)?.value.trim() ?? "";
  const btn = byId("join-ok");
  const needPin = !state.account && (f.mode === "profile" || f.mode === "signin" || (f.mode === "invite" && !f.preview.member));
  const username = val("join-username").toLowerCase();
  if (f.mode === "code") {
    // A pasted link works as well as the code itself.
    const raw = val("join-code");
    const code = (raw.match(/[?&]join=([a-z0-9]+)/i)?.[1] || raw).toLowerCase();
    if (!code) { joinMessage("Add the code first.", true, "join-code"); return; }
    btn.disabled = true;
    const ok = await loadPreview(code);
    btn.disabled = false;
    if (!ok) previewLimited ? joinMessage(FLOW_ERRORS.RATE_LIMITED, true) : joinMessage(FLOW_ERRORS.BAD_CODE, true, "join-code");
    else joinEl.querySelector("input")?.focus();
    return;
  }
  if (f.mode === "invite" && f.preview.member) { if (flowStarted) flowStarted.done = true; track("join_flow_done", { mode: "invite" }); joinEl.close(); await openClubBySlug(f.preview.slug); return; }
  if (f.mode === "invite" && state.account && f.step !== "name") {
    // The welcome is read: on to the name, ready to keep or change.
    f.step = "name";
    renderFlow();
    byId("join-name")?.focus();
    byId("join-name")?.select();
    return;
  }
  if (f.mode === "forgot") {
    if (!USERNAME_RE.test(username)) { joinMessage(FLOW_ERRORS.BAD_USERNAME, true, "join-username"); byId("join-username").focus(); return; }
    btn.disabled = true;
    const { data, error } = await db.rpc("request_pin_reset", { p_username: username });
    btn.disabled = false;
    if (error || !data?.ok) { joinMessage("Couldn't reach the club right now. Try again.", true); return; }
    flow = { mode: "forgot-sent" };
    renderFlow();
    return;
  }
  if (f.mode === "forgot-sent") { afterJoin = null; if (flowStarted) flowStarted.done = true; joinEl.close(); return; }
  if (f.mode === "myname") {
    const name = val("join-name");
    if (!name) { joinMessage("Add your name first.", true, "join-name"); byId("join-name").focus(); return; }
    flow = { mode: "create", myName: name, colour: CLUB_COLOURS[1], symbol: "book" };
    renderFlow();
    joinEl.querySelector("input")?.focus();
    return;
  }
  if (f.mode === "create" && !val("create-name")) { joinMessage("Give the club a name first.", true, "create-name"); byId("create-name").focus(); return; }
  if (needPin && !USERNAME_RE.test(username)) { joinMessage(FLOW_ERRORS.BAD_USERNAME, true, "join-username"); byId("join-username").focus(); return; }
  if (needPin && !/^\d{4}$/.test(val("join-pin"))) { joinMessage(FLOW_ERRORS.BAD_PIN, true, "join-pin"); byId("join-pin").focus(); return; }
  if (f.mode === "invite" && !needPin && !f.preview.member && !val("join-name")) { joinMessage("Add your name first.", true, "join-name"); byId("join-name").focus(); return; }

  btn.disabled = true;
  const pin = needPin ? val("join-pin") : null;
  const { data, error } =
    f.mode === "profile" ? await db.rpc("create_account", { p_username: username, p_pin: pin })
    : f.mode === "invite" ? (needPin ? await signInOrUp(username, pin) : await db.rpc("join_club", { p_code: f.code, p_name: val("join-name"), p_pin: null, p_username: null }))
    : f.mode === "create" ? await db.rpc("create_club", { p_name: val("create-name"), p_colour: f.colour, p_symbol: f.symbol, p_display_name: f.myName || null, p_pin: pin, p_username: needPin ? username : null })
    : await db.rpc("claim_member", { p_username: username, p_pin: pin });
  // The club exists now, so its photos can go to its folder. If they can't, the club is still made.
  let photosFailed = false;
  if (f.mode === "create" && data?.ok && data.id && (f.badge === "photo" || f.banner === "photo")) {
    joinMessage("Adding your photos…");
    f.name = val("create-name");
    photosFailed = !(await addNewClubPhotos(f, data.id));
  }
  btn.disabled = false;
  if (error || !data) { joinMessage("Couldn't reach the club right now. Try again.", true); return; }
  if (!data.ok) {
    const why = data.error === "LOCKED" ? lockedText(data.minutes) : FLOW_ERRORS[data.error] || "Something went wrong. Try again.";
    joinMessage(why, true, ERROR_FIELDS[data.error] || []);
    return;
  }
  track("join_step_done", { mode: f.mode });
  if ((f.mode === "invite" && needPin) || (f.mode === "signin" && f.code)) {
    // Signed in or signed up. On to the welcome, then your name in this club, which starts as your username.
    await loadClubs().catch(() => {});
    f.myName = username;
    f.step = "welcome";
    if (!(await loadPreview(f.code))) { flow = { mode: "code" }; renderFlow(); joinMessage("That invite doesn't work anymore. Ask for a new link.", true, "join-code"); return; }
    joinEl.querySelector("input")?.focus();
    return;
  }
  if (f.mode === "profile") {
    // The profile exists and this phone is signed in. On to your name.
    await loadClubs().catch(() => {});
    flow = { mode: "myname", myName: username };
    renderFlow();
    joinEl.querySelector("input")?.focus();
    return;
  }
  if (flowStarted) flowStarted.done = true;
  track("join_flow_done", { mode: f.mode });
  joinEl.close();
  for (const key of ["badge", "banner"]) releaseCreatePhoto(f, key);
  flow = null;
  await loadClubs().catch(() => {});
  if (photosFailed) toast("Club created, but the photos didn't upload. Add them in Club settings.");
  if (data.must_change_pin) { state.pinChecked = true; openForcedPin(); }
  if (data.slug) await openClubBySlug(data.slug);
  else if (state.club) await load().catch(() => {});
  const action = afterJoin;
  afterJoin = null;
  action?.();
});

async function openClubBySlug(slug) {
  if (!state.clubs.some((c) => c.slug === slug)) await loadClubs().catch(() => {});
  const c = state.clubs.find((x) => x.slug === slug);
  if (c) await enterClub(c);
}

// The tour lives in its own file and only loads when someone asks for it.
async function openTour() {
  const { startTour } = await import("./tour.js?v=20261217-0820");
  startTour({ el, svgIcon, clubBadge, personAvatar, track,
    onInvite: () => openJoinFlow("code"), onFind: openFind, onOwn: () => openJoinFlow("create") });
}

/* ---------- welcome for first-time visitors ---------- */

// Until someone has a name on this device, a quiet line under the title says
// how the club works, and the bar at the bottom says Welcome with Join. Once
// they have a name the intro folds away and the bar becomes Your top 3.
const CALM = "cubic-bezier(0.33, 0, 0.2, 1)";
let introEl = null;
let introLeaving = false;

function welcomeIntro() {
  return el("section", { class: "welcome", "aria-labelledby": "welcome-title" },
    el("h2", { id: "welcome-title", class: "welcome-title", text: "Welcome to the club." }),
    el("p", { class: "welcome-text",
      text: `We each suggest books we’d like to read and pick our ${topCount()} favourites. The book most of us want is the one we read next.` }));
}

const topbarTitle = document.querySelector(".topbar-text strong");
const topbarCta = document.querySelector(".topbar-cta");
let invited = null;

afterRender.push(() => {
  const visitor = state.canWrite && !state.member;
  if (visitor && !introEl) $("intro-slot").append(introEl = welcomeIntro());
  else if (!visitor && introEl && !introLeaving) introFold();

  // The bar: Welcome and Join for a visitor, Your top 3 once they have a name.
  // "What should we read next?" until the first pick, for visitors and new members alike.
  if (visitor || myRanking().length === 0) $("topbar-sub").textContent = "What should we read next?";
  // The bar's name follows the club's settings (top 3 or top 5) once someone is in.
  if (invited === false && !visitor && topbarTitle.textContent !== `Your ${topWord()}`) topbarTitle.textContent = `Your ${topWord()}`;
  if (invited === visitor) return;
  const first = invited === null;
  invited = visitor;
  const apply = () => {
    topbarTitle.textContent = visitor ? "Welcome" : `Your ${topWord()}`;
    topbarCta.textContent = visitor ? "Join" : "Open";
    $("topbar-btn").classList.toggle("invite", visitor);
  };
  if (first || reduceMotion.matches) { apply(); return; }
  barSwap(apply);
});

// The bar's words change in place: a short blur bridges old and new, so it
// reads as one bar changing rather than two swapping.
async function barSwap(apply) {
  const parts = [document.querySelector(".topbar-text"), topbarCta];
  const out = { opacity: [1, 0.2], filter: ["blur(0)", "blur(2px)"] };
  await Promise.all(parts.map((n) => n.animate(out, { duration: 160, easing: CALM, fill: "forwards" }).finished));
  apply();
  for (const n of parts) n.animate({ opacity: [0.2, 1], filter: ["blur(2px)", "blur(0)"] }, { duration: 240, easing: CALM, fill: "forwards" });
}

// The intro fades a little ahead of its space closing, so the page glides up
// into an empty gap instead of pushing text along.
async function introFold() {
  const node = introEl;
  introLeaving = true;
  if (reduceMotion.matches) {
    await node.animate({ opacity: [1, 0] }, { duration: 200, easing: "ease-out", fill: "forwards" }).finished;
  } else {
    const cs = getComputedStyle(node);
    node.animate({ opacity: [1, 0] }, { duration: 200, easing: CALM, fill: "forwards" });
    await node.animate([
      { height: `${node.offsetHeight}px`, marginBottom: cs.marginBottom },
      { height: "0px", marginBottom: "0px" },
    ], { duration: 380, delay: 120, easing: CALM, fill: "forwards" }).finished;
  }
  node.remove();
  introEl = null;
  introLeaving = false;
}

/* ---------- top candidates: a tab beside Suggestions ---------- */

const ORD = ["", "1st", "2nd", "3rd", "4th", "5th"];

// One section, two views: the club's suggestions and who is ahead. Switching swaps the panels in
// place (no sheet to dismiss). Which view is showing is not remembered: a club opens on Suggestions.
let candidatesView = false;
let candidatesClub = null;
let candidatesSeq = 0;
let candidatesSig = "";
let formWasOpen = false;

async function refreshCandidates() {
  const seq = ++candidatesSeq;
  const club = clubId();
  // Everyone gets scores. Who picked what comes with it for organisers and moderators, and for all members when the club shows lists (Club settings).
  const { data, error } = await db.rpc("club_results", { p_club: club });
  if (seq !== candidatesSeq || club !== clubId() || !candidatesView) return;
  if (error) {
    toast("Couldn't load the top candidates.");
    if (!candidatesSig) setBoardView(false, { animate: false });
    return;
  }
  // Only redraw when the answer changed, so a refresh for something else never blinks the list.
  const sig = JSON.stringify(data || {});
  if (sig === candidatesSig) return;
  candidatesSig = sig;
  renderLeaderboard(data || {});
}

function syncBoardTabs({ panels = true } = {}) {
  const tabs = [byId("tab-suggestions"), byId("tab-candidates")];
  const single = byId("tab-candidates").hidden;
  if (panels) {
    byId("board").hidden = candidatesView;
    byId("candidates").hidden = !candidatesView;
  }
  byId("board-tabs").toggleAttribute("data-single", single);
  tabs.forEach((tab, i) => {
    const on = candidatesView === (i === 1);
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on && !single ? 0 : -1;
  });
  if (single) byId("tab-suggestions").tabIndex = -1;
  sortWrap.hidden = candidatesView || suggestions().length < 2;
  if (candidatesView) closeSortMenu(false);
  placeTabLine();
}

// One underline that glides: its place is measured from the active tab, so it follows resizes and hidden/shown tabs.
let tabLineReady = false;
function placeTabLine() {
  const bar = byId("board-tabs");
  const tab = byId(candidatesView && !byId("tab-candidates").hidden ? "tab-candidates" : "tab-suggestions");
  if (!tab.offsetWidth) { tabLineReady = false; return; }
  bar.style.setProperty("--line-x", tab.offsetLeft + "px");
  bar.style.setProperty("--line-w", String(tab.offsetWidth));
  // The first placement (and any after the tabs were hidden) jumps there; later ones glide.
  if (!tabLineReady) { bar.removeAttribute("data-glide"); tabLineReady = true; requestAnimationFrame(() => bar.setAttribute("data-glide", "")); }
}
new ResizeObserver(placeTabLine).observe(byId("board-tabs"));
document.fonts?.ready.then(placeTabLine);

// Panels cross-fade: the one leaving fades out, then the new one fades in; a new tap settles whatever is running.
let panelFade = 0;
function settlePanels() { panelFade++; ["board", "candidates"].forEach((id) => byId(id).getAnimations().forEach((a) => a.cancel())); }
function fadePanels(out, into, reveal) {
  const id = ++panelFade;
  const sec = out.parentElement;
  sec.style.minHeight = sec.offsetHeight + "px"; // the page keeps its height while the panels trade places
  const ease = "cubic-bezier(0.33, 0, 0.2, 1)";
  out.animate({ opacity: [1, 0] }, { duration: 120, easing: ease, fill: "forwards" }).onfinish = () => {
    if (id !== panelFade) return;
    out.getAnimations().forEach((a) => a.cancel());
    syncBoardTabs();
    if (reveal?.()) { sec.style.minHeight = ""; return; }
    into.animate({ opacity: [0, 1] }, { duration: 240, easing: ease }).onfinish = () => { if (id === panelFade) sec.style.minHeight = ""; };
  };
}

function setBoardView(on, { animate = true, focus = false } = {}) {
  if (on === candidatesView) return;
  candidatesView = on;
  if (on) {
    candidatesClub = clubId();
    // Nothing yet for this club: hold the space with a quiet line, so the page doesn't jump.
    if (!candidatesSig) byId("candidates").replaceChildren(el("p", { class: "rank-note", text: "Loading…" }));
    refreshCandidates();
  }
  settlePanels();
  byId("board").parentElement.style.minHeight = "";
  if (!on) { stopCandidatesReveal(); candidatesRevealed = false; } // leaving re-arms the reveal: every visit plays it
  // Rows bring their own entrance when the answer is new; otherwise the panel just fades in.
  const reveal = () => on && animate && candidatesSig && !candidatesRevealed && revealCandidates();
  if (animate && !reduceMotion.matches) {
    syncBoardTabs({ panels: false });
    fadePanels(byId(on ? "board" : "candidates"), byId(on ? "candidates" : "board"), reveal);
  } else { syncBoardTabs(); reveal(); }
  if (focus) byId(on ? "tab-candidates" : "tab-suggestions").focus({ preventScroll: true });
}

// From the club menu: switch to the tab and bring it up under the folded banner.
function showCandidates() {
  setBoardView(true);
  byId("board-tabs").scrollIntoView({ block: "start", behavior: reduceMotion.matches ? "auto" : "smooth" });
}

byId("tab-suggestions").addEventListener("click", () => setBoardView(false));
byId("tab-candidates").addEventListener("click", () => setBoardView(true));
byId("board-tabs").addEventListener("keydown", (e) => {
  if (byId("tab-candidates").hidden) return;
  const go = { ArrowLeft: false, ArrowRight: true, Home: false, End: true }[e.key];
  if (go === undefined) return;
  e.preventDefault();
  setBoardView(go, { focus: true });
});

afterRender.push(() => {
  const club = clubId();
  if (candidatesClub !== club) {
    candidatesClub = club;
    candidatesSig = "";
    candidatesRevealed = false;
    stopCandidatesReveal();
    byId("candidates").replaceChildren();
    if (candidatesView) setBoardView(false, { animate: false });
  }
  const any = suggestions().length > 0;
  byId("tab-candidates").hidden = !any;
  // Nothing left to rank (a book was started), or the suggest form just opened: back to Suggestions.
  const formOpened = state.formOpen && !formWasOpen;
  formWasOpen = state.formOpen;
  if (candidatesView && (!any || formOpened)) setBoardView(false, { animate: false });
  else if (candidatesView) refreshCandidates();
  syncBoardTabs();
});

// Top candidates: a calm reveal every time the tab is shown. Redraws and realtime
// updates while it stays open stay still.
let candidatesRevealed = false, candidatesRun = [];
function stopCandidatesReveal() {
  candidatesRun.forEach((a) => a.cancel?.());
  candidatesRun = [];
}
function revealCandidates() {
  if (!candidatesView || candidatesRevealed || !candidatesSig) return false;
  candidatesRevealed = true;
  const rows = [...byId("candidates").querySelectorAll(".lb-row")];
  if (reduceMotion.matches || !rows.length) return false;
  stopCandidatesReveal();
  const opts = (delay) => ({ duration: 380, delay, easing: CALM, fill: "backwards" });
  rows.forEach((row, i) => {
    const d = Math.min(i, 5) * 40;
    candidatesRun.push(row.animate({ opacity: [0, 1], transform: ["translateY(8px)", "none"] }, opts(d)));
    const bar = row.querySelector(".lb-bar span");
    if (bar) candidatesRun.push(bar.animate({ transform: ["scaleX(0)", bar.style.transform || "none"] }, opts(d + 80)));
    const num = row.querySelector(".lb-points strong");
    const to = Number(num?.textContent);
    if (num && Number.isFinite(to) && to > 0) {
      const t0 = performance.now() + d + 80, token = {};
      num.textContent = "0";
      const tick = (now) => {
        if (token.stop) return;
        const t = Math.min(1, Math.max(0, (now - t0) / 380));
        num.textContent = String(Math.round(to * (1 - (1 - t) ** 3)));
        if (t < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      candidatesRun.push({ cancel: () => { token.stop = true; num.textContent = String(to); } });
    }
  });
  return true;
}

function renderLeaderboard({ books = [], people = null, top: limit = topN() }) {
  const full = Array.isArray(people);
  const places = Array.from({ length: limit }, (_, i) => i);
  const top = books[0]?.score || 0;
  const done = full ? people.filter((p) => p.complete).length : 0;

  // Places come from the database: same score and same first picks share one.
  const place = (b) => b.place;

  const bookRows = books.map((b) => {
    const leads = top > 0 && b.place === 1;
    const voters = (b.voters || []).map((v) => el("span", {
      class: "voter" + (v.position === 1 ? " first" : "") + (v.counted ? "" : " uncounted"),
      title: v.counted ? `${v.name} put this ${ORD[v.position]}` : `${v.name} put this ${ORD[v.position]}. Counts once their list is finished.`,
    },
      el("span", { class: "voter-pos", text: String(v.position) }),
      el("span", { class: "voter-name", text: v.name }),
    ));
    return el("li", { class: "lb-row" + (leads ? " lead" : "") },
      el("span", { class: "lb-place", text: String(place(b)) }),
      bookCover(b, leads ? "cover lb-cover-lg" : "cover cover-sm"),
      el("div", { class: "lb-main" },
        leads ? el("span", { class: "lb-tag", text: books.filter((x) => x.place === 1).length > 1 ? "Tied" : "Most wanted" }) : null,
        el("span", { class: "slot-title", text: b.title }),
        b.author ? el("span", { class: "slot-author", text: b.author }) : null,
        el("div", { class: "lb-bar", "aria-hidden": "true" },
          el("span", { style: `transform: scaleX(${top ? (b.score || 0) / top : 0})` })),
        !full ? null : voters.length ? el("div", { class: "voters" }, ...voters)
          : el("span", { class: "lb-none", text: `Not in anyone's top ${limit} yet` }),
      ),
      el("span", { class: "lb-points" },
        el("strong", { text: candidateScore(b.score) })),
    );
  });

  const personRows = (people || []).map((p) => el("li", { class: "lb-person" },
    personAvatar(p),
    el("span", { class: "lb-main" },
      el("span", { class: "slot-title", text: p.name }),
      el("span", { class: "result-status" + (p.complete ? " done" : ""),
        text: p.complete ? "Done" : p.ranking.length ? `${p.ranking.length} of ${limit} picked, not counted yet` : "Hasn't picked yet" })),
    el("span", { class: "topbar-slots" + (limit === 5 ? " five" : ""), role: "img",
      "aria-label": p.ranking.length ? p.ranking.map((r, i) => `${i + 1}. ${r.title}`).join(", ") : "No picks" },
      ...places.map((i) => {
        const r = p.ranking[i];
        return el("span", { class: "mini-slot" + (r ? " filled" : ""), title: r ? `${i + 1}. ${r.title}` : null },
          r ? bookCover(r, "cover cover-mini") : null,
          el("span", { class: "mini-num", text: String(i + 1) }));
      })),
  ));

  byId("candidates").replaceChildren(...[
    full ? el("h3", { class: "rank-pool-title", text: "Books" }) : null,
    books.length ? el("ol", { class: "lb-books" }, ...bookRows)
      : emptyState("list", "No suggestions yet", null,
        state.canWrite ? { label: "Suggest a book", key: "candidates-suggest", onclick: () => { setBoardView(false, { animate: false }); openForm(); } } : null, !!byId("candidates").querySelector(".empty-state")),
    full ? el("h3", { class: "rank-pool-title", text: people.length ? `People · ${done} of ${people.length} done` : "People" }) : null,
    !full ? null : people.length ? el("ul", { class: "lb-people" }, ...personRows)
      : el("p", { class: "rank-note", text: "Nobody has picked a name yet." }),
    full && isOrganiser() && people.some((p) => p.ranking.length)
      ? el("div", { class: "club-foot" },
          el("button", { class: "btn btn-quiet btn-sm sheet-remove", type: "button", "data-key": "clear-picks", onclick: clearPicks }, "Clear picks"))
      : null,
  ].filter(Boolean));
  // A redraw while the tab is open stays still; one made out of sight is a new answer to reveal.
  stopCandidatesReveal();
  if (!candidatesView) candidatesRevealed = false;
  else revealCandidates();
}

// A new round without starting a book. Organisers only; the database checks too.
async function clearPicks() {
  const ok = await confirmMove({ title: `Clear everyone's ${topWord()}?`, points: [], ok: "Clear picks" });
  if (!ok) return;
  const { error } = await db.rpc("clear_picks", { p_club: clubId() });
  if (error) { toast("Couldn't clear the picks. Try again."); return; }
  state.ranking = [];
  lastSavedRanking = null;
  const { data } = await db.rpc("organiser_results", { p_club: clubId() });
  if (data) renderLeaderboard(data);
  scheduleReload();
  toast("Picks cleared");
}

/* ---------- profile, the club menu, members, history, invite, settings ---------- */

// One sheet with depth. On Your clubs it's your Profile (PIN, log out). In a
// club, ··· opens the club menu: Top candidates, Invite and your name there for
// everyone; Members, History and Club settings for people who manage the club.
// Every action is checked again in the database (supabase/migrations/20261213000000_baseline.sql).
const clubSheet = bottomSheet(byId("club"), "club-grip", "club-close", () =>
  (state.club ? byId("club-menu-btn") : byId("account-btn")).focus({ preventScroll: true }), null, () => {
  if (!settingsOpen() || !settingsChanged()) return true;
  askUnsaved(() => clubSheet.close());
  return false;
});
const ROLE_NAMES = { reader: "Reader", moderator: "Moderator", organiser: "Organiser" };
const TAB_PARENT = { members: "menu", history: "settings", settings: "menu", polls: "menu", poll: "polls", newpoll: "polls", crop: "settings", account: "profile", reading: "profile", usage: "account", admin: "account", favourite: "profile", person: "members" };
let clubTab = "profile";
let profileEdit = false; // Profile shows your card; Edit turns it into the form
let crop = null; // the photo being framed in Club settings, see openCrop
let clubMembers = [];
let historyRows = [];
let historyDone = false;
const HISTORY_PAGE = 60;

function setClubTab(tab) {
  if (tab !== "crop" && crop) { crop.done(); crop = null; }
  clubTab = tab;
  byId("club-title").textContent = {
    profile: profileEdit ? "Edit profile" : "Profile", account: "Settings", reading: "Your reading", usage: "Help improve Merly", admin: "Admin", menu: state.club?.name || "", members: "Invite and members", history: "History", settings: "Club settings",
    crop: crop?.key === "badge" ? "Badge photo" : "Banner photo", favourite: "Favourite book", person: "Members",
    polls: "Polls", poll: "Poll", newpoll: "New poll",
  }[tab];
  byId("club-back").hidden = !TAB_PARENT[tab];
  syncProfileMore();
  syncProfileAct();
}
byId("club-back").replaceChildren(chevronIcon());
byId("club-back").addEventListener("click", () => {
  if (clubTab === "crop") { leaveCrop(); return; }
  if (clubTab === "person") {
    setClubTab("members");
    renderMembers();
    slideView(-1);
    return;
  }
  if (clubTab === "favourite") favDraft = null;
  if (settingsOpen() && settingsChanged()) { askUnsaved(() => byId("club-back").click()); return; }
  const from = clubTab;
  setClubTab(TAB_PARENT[clubTab] || "menu");
  renderMenu();
  slideView(-1);
  (byId("club-body").querySelector(`[data-key="nav-${from}"]`) || (from === "account" ? profileGear : null))?.focus({ preventScroll: true });
});

// Going deeper slides the view in from the right, and Back returns it from the
// left, so the sheet reads as one place with depth.
function slideView(dir) {
  const body = byId("club-body");
  const head = byId("club-title");
  const x = reduceMotion.matches ? 0 : dir * 16;
  for (const node of [body, head]) {
    node.animate({ opacity: [0, 1], transform: [`translateX(${x}px)`, "none"] },
      { duration: reduceMotion.matches ? 160 : 280, easing: CALM });
  }
}

function goTo(tab) {
  setClubTab(tab);
  slideView(1);
  if (tab === "members" || tab === "history") {
    byId("club-body").replaceChildren(el("p", { class: "rank-note club-wait", text: "Loading…" }));
    (tab === "members" ? loadMembers() : loadHistory());
  }
  else if (tab === "admin") renderAdmin();
  else if (tab === "account") renderAccount();
  else if (tab === "usage") renderUsage();
  else if (tab === "reading") renderReading();
  else if (tab === "settings") { clubDraft = null; settingsPane = "details"; renderSettings(); }
  else if (tab === "polls") { renderPollList(); refreshPolls(); }
  else if (tab === "newpoll") { pollDraft = newPollDraft(); renderNewPoll(); }
  byId("club-back").focus({ preventScroll: true });
}

function openClub() {
  clearProfilePreview();
  profileEdit = false;
  setClubTab("profile");
  if (state.stats === null) state.stats = undefined; // a failed ask is tried again
  renderProfile();
  loadStats();
  clubSheet.show();
}
function openMenu() {
  setClubTab("menu");
  renderMenu();
  clubSheet.show();
}
// Straight to Members or Club settings from the banner. Back still returns to the club menu.
function openClubTab(tab) {
  setClubTab(tab);
  if (tab === "members") {
    byId("club-body").replaceChildren(el("p", { class: "rank-note club-wait", text: "Loading…" }));
    loadMembers();
  } else { clubDraft = null; settingsPane = "details"; renderSettings(); }
  clubSheet.show();
}
function renderMenu() {
  if (clubTab === "profile") renderProfile();
  else if (clubTab === "account") renderAccount();
  else if (clubTab === "usage") renderUsage();
  else if (clubTab === "reading") renderReading();
  else if (clubTab === "polls") renderPollList();
  else if (clubTab === "settings") { clubDraft = null; settingsPane = "details"; renderSettings(); }
  else renderClubMenu();
}

/* ---------- polls ---------- */

// A question with 2 to 8 answers that the club votes on (supabase/migrations/20261217000300_polls.sql). Moderators and
// organisers make and close them; everyone votes, and can change their vote until it closes. A poll holds
// its counts back until you have voted or it is closed. Open polls show as a card on the club page;
// every poll is in Polls, in the club menu. Left out until the SQL has been run.
let pollsReady = true;
let pollView = null;  // the poll open in the sheet: { id, changing, picks, armed, busy, error, reveal }
let pollDraft = null; // the poll being made

async function loadPolls() {
  if (!pollsReady) return;
  const club = clubId();
  const { data, error } = await db.rpc("club_polls", { p_club: club });
  if (error) { if (error.code === "PGRST202" || error.code === "42883") pollsReady = false; return; }
  if (clubId() !== club) return;
  state.polls = data || [];
}
// After your own change, or when the sheet opens: fresh polls, then whatever shows them is redrawn.
async function refreshPolls() {
  await loadPolls();
  if (stateSig() !== renderedSig) render();
  if (!clubSheet.open) return;
  if (clubTab === "polls") renderPollList();
  else if (clubTab === "poll") renderPoll();
}

const pollEnds = (p) => new Date(Date.parse(p.closes_at) - 60000);
function pollDay(date) {
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(date) - start(new Date())) / 86400000);
  return diff === 0 ? "today" : diff === 1 ? "tomorrow" : meetDate.format(date);
}
const pollWho = (p) => `${p.voters} of ${p.members} voted`;
function pollSub(p) {
  if (!p.open) return `${pollWho(p)} · closed ${dayMonth.format(new Date(p.closed_at))}`;
  return p.closes_at ? `${pollWho(p)} · closes ${pollDay(pollEnds(p))}` : pollWho(p);
}
// Who is ahead, once the counts are in: the answers with the most votes, if anyone voted.
function pollLeaders(p) {
  const top = Math.max(0, ...p.options.map((o) => o.count ?? 0));
  return top > 0 ? p.options.filter((o) => o.count === top) : [];
}
const pollResultLine = (p) => {
  const lead = pollLeaders(p);
  return !lead.length ? "no votes" : lead.length === 1 ? `${lead[0].label} won` : "a tie";
};

// The card on the club page for an open poll.
const pollCards = new Map();
function pollCard(p) {
  const voted = p.mine.length > 0;
  const sig = JSON.stringify([p.question, pollSub(p), voted]);
  const kept = pollCards.get(p.id);
  if (kept && kept.sig === sig) return kept.node;
  const node = el("button", { class: "poll-card", type: "button", "data-id": p.id, "data-key": `poll-${p.id}`, onclick: () => openPoll(p.id) },
    el("span", { class: "poll-card-text" },
      el("span", { class: "poll-q", text: p.question }),
      el("span", { class: "poll-sub", text: pollSub(p) })),
    voted ? el("span", { class: "poll-go is-done" }, checkIcon(), "Voted") : el("span", { class: "poll-go", text: "Vote" }));
  pollCards.set(p.id, { sig, node });
  return node;
}
function renderPolls() {
  const open = state.canWrite ? state.polls.filter((p) => p.open) : [];
  $("poll-section").hidden = open.length === 0;
  $("poll-title").textContent = open.length > 1 ? "Polls" : "Poll";
  const keep = new Set(open.map((p) => p.id));
  for (const id of pollCards.keys()) if (!keep.has(id)) pollCards.delete(id);
  placeNodes($("polls-home"), open.map(pollCard));
}

function pollsRow() {
  const open = state.polls.filter((p) => p.open).length;
  const row = navRow("polls", "Polls", ICONS.polls);
  if (open) row.querySelector(".club-nav-text").append(el("span", { class: "poll-count", text: `${open} open` }));
  return row;
}

function openPoll(id) {
  pollView = { id };
  setClubTab("poll");
  renderPoll();
  clubSheet.show();
  refreshPolls();
}

// Polls: the open ones, then the earlier ones, and New poll for people who manage the club.
function renderPollList() {
  const open = state.polls.filter((p) => p.open);
  const done = state.polls.filter((p) => !p.open);
  const row = (p) => el("button", { class: "poll-row", type: "button", "data-key": `poll-${p.id}`, onclick: () => {
    pollView = { id: p.id };
    setClubTab("poll");
    renderPoll();
    slideView(1);
    byId("club-back").focus({ preventScroll: true });
  } },
    el("span", { class: "poll-row-text" },
      el("span", { class: "poll-q", text: p.question }),
      el("span", { class: "poll-sub", text: p.open ? pollSub(p) : `Closed ${dayMonth.format(new Date(p.closed_at))} · ${pollResultLine(p)}` })),
    chevronIcon());
  byId("club-body").replaceChildren(...[
    open.length ? el("div", { class: "poll-list" }, ...open.map(row)) : null,
    done.length ? el("p", { class: "member-label poll-earlier", text: "Earlier" }) : null,
    done.length ? el("div", { class: "poll-list" }, ...done.map(row)) : null,
    !state.polls.length ? el("p", { class: "rank-note", text: "No polls yet." }) : null,
    isModerator() && state.canWrite
      ? el("button", { class: "btn btn-primary poll-new", type: "button", "data-key": "poll-new", onclick: () => goTo("newpoll") }, "New poll")
      : null].filter(Boolean));
}

// One poll: vote, or the result.
function renderPoll() {
  const p = state.polls.find((x) => x.id === pollView?.id);
  if (!p) { setClubTab("polls"); renderPollList(); return; }
  const v = pollView;
  const voted = p.mine.length > 0;
  const voting = p.open && state.canWrite && (!voted || v.changing);
  if (voting && !v.picks) v.picks = new Set(p.mine);
  const body = byId("club-body");
  const msg = el("p", { class: "field-error poll-msg", role: "status", text: v.error || "" });

  const options = voting
    ? p.options.map((o) => {
        const on = v.picks.has(o.id);
        const b = el("button", { class: "poll-opt" + (on ? " on" : ""), type: "button", role: p.multi ? "checkbox" : "radio",
          "aria-checked": String(on), "data-key": `poll-opt-${o.id}`, onclick: () => {
            if (p.multi) { if (v.picks.has(o.id)) v.picks.delete(o.id); else v.picks.add(o.id); }
            else v.picks = new Set([o.id]);
            for (const [i, x] of p.options.entries()) {
              const node = list.children[i];
              node.classList.toggle("on", v.picks.has(x.id));
              node.setAttribute("aria-checked", String(v.picks.has(x.id)));
            }
            go.disabled = !v.picks.size;
          } },
          el("span", { class: p.multi ? "poll-box" : "poll-radio", "aria-hidden": "true" }, p.multi ? checkIcon() : null),
          el("span", { class: "poll-label", text: o.label }));
        return b;
      })
    : (() => {
        const lead = !p.open ? new Set(pollLeaders(p).map((o) => o.id)) : new Set();
        const most = Math.max(1, p.voters);
        return p.options.map((o, i) => {
          const mine = p.mine.includes(o.id);
          const bar = el("i", { class: "poll-bar", style: `--w: ${Math.min(1, (o.count || 0) / most)}` });
          if (v.reveal && !reduceMotion.matches) {
            bar.classList.add("from");
            bar.style.transitionDelay = `${i * 50}ms`;
            requestAnimationFrame(() => requestAnimationFrame(() => bar.classList.remove("from")));
          }
          return el("div", { class: "poll-opt res" + (mine ? " mine" : "") + (lead.has(o.id) ? " win" : "") },
            bar,
            el("span", { class: "poll-label" }, o.label, mine ? el("span", { class: "poll-mine", "aria-label": "Your vote" }, checkIcon()) : null,
              o.names?.length ? el("span", { class: "poll-names", text: o.names.join(", ") }) : null),
            el("span", { class: "poll-n", text: String(o.count ?? 0) }));
        });
      })();
  const list = el("div", { class: "poll-opts", role: voting ? (p.multi ? "group" : "radiogroup") : "list", "aria-label": p.question }, ...options);
  v.reveal = false;

  const send = async () => {
    if (!v.picks.size || v.busy) return;
    v.busy = true;
    go.disabled = true;
    const { data, error } = await db.rpc("vote_poll", { p_poll: p.id, p_options: [...v.picks] });
    v.busy = false;
    if (error || !data?.ok) {
      v.error = data?.error === "CLOSED" ? "This poll has just closed." : "Couldn't save your vote. Try again.";
      await refreshPolls();
      if (clubTab === "poll") renderPoll();
      return;
    }
    track("poll_voted", { multi: p.multi });
    v.changing = false; v.picks = null; v.error = ""; v.reveal = true;
    await refreshPolls();
  };
  const go = el("button", { class: "btn btn-primary poll-go-btn", type: "button", "data-key": "poll-vote", disabled: !v.picks?.size, onclick: send }, voted ? "Update my vote" : "Vote");

  const meta = voting
    ? `${p.multi ? "Pick any" : "Pick one"}${p.closes_at ? ` · closes ${pollDay(pollEnds(p))}` : ""}`
    : pollSub(p);
  const act = async (name, then) => {
    const { data, error } = await db.rpc(name, { p_poll: p.id });
    if (error || !data?.ok) { v.armed = null; v.error = "Couldn't do that. Try again."; await refreshPolls(); return; }
    await then();
  };
  const arm = (key, label, armedLabel, run) => el("button", {
    class: "btn btn-quiet btn-sm sheet-remove" + (v.armed === key ? " armed" : ""), type: "button", "data-key": `poll-${key}`,
    onclick: () => { if (v.armed !== key) { v.armed = key; renderPoll(); return; } v.armed = null; run(); },
  }, v.armed === key ? armedLabel : label);
  const manage = state.canWrite ? [
    p.open && isModerator() ? arm("close", "Close poll", "Close it for everyone?", () => act("close_poll", async () => { track("poll_closed"); await refreshPolls(); })) : null,
    isOrganiser() || (isModerator() && p.made_by_me) ? arm("delete", "Delete poll", "Delete it and its votes?", () => act("remove_poll", async () => {
      pollView = null; setClubTab("polls"); await refreshPolls(); renderPollList(); slideView(-1);
    })) : null,
  ].filter(Boolean) : [];

  body.replaceChildren(...[
    el("h3", { class: "poll-title poll-q", text: p.question }),
    list,
    el("p", { class: "poll-meta", text: meta }),
    msg,
    voting ? el("div", { class: "poll-actions" }, go,
      voted ? el("button", { class: "btn btn-quiet", type: "button", onclick: () => { v.changing = false; v.picks = null; renderPoll(); } }, "Cancel") : null)
      : p.open && voted && state.canWrite
        ? el("div", { class: "poll-actions" }, el("button", { class: "btn btn-quiet", type: "button", "data-key": "poll-change", onclick: () => { v.changing = true; v.picks = new Set(p.mine); renderPoll(); } }, "Change my vote"))
        : null,
    manage.length ? el("div", { class: "poll-manage" }, ...manage) : null].filter(Boolean));
}

// Making a poll.
const newPollDraft = () => ({ question: "", answers: ["", ""], multi: false, show: false, dated: false, on: "", busy: false, error: "" });
function pollDraftReady(d) {
  const a = d.answers.map((x) => x.trim()).filter(Boolean);
  return d.question.trim().length > 0 && a.length >= 2 && new Set(a.map((x) => x.toLowerCase())).size === a.length && (!d.dated || !!d.on);
}
function renderNewPoll(focusAt) {
  const d = pollDraft;
  const ready = () => { post.disabled = d.busy || !pollDraftReady(d); };
  const seg = (opts, key, onPick) => {
    const at = Math.max(0, opts.findIndex(([value]) => value === d[key]));
    const group = el("div", { class: "seg seg-slide", role: "group", style: `--i: ${at}; --n: ${opts.length}` },
      el("span", { class: "seg-thumb", "aria-hidden": "true" }),
      ...opts.map(([value, label], i) => el("button", { type: "button", "aria-pressed": String(d[key] === value), onclick: (e) => {
        d[key] = value;
        group.style.setProperty("--i", i);
        for (const b of group.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === e.currentTarget));
        onPick?.();
      } }, label)));
    return group;
  };
  const field = (label, ...kids) => el("div", { class: "member-field" }, el("span", { class: "member-label", text: label }), ...kids);
  const question = el("input", { id: "poll-question", maxlength: "120", autocomplete: "off", placeholder: "How often should we meet?", value: d.question,
    "aria-label": "Question", oninput: (e) => { d.question = e.target.value; ready(); } });
  const answers = d.answers.map((text, i) => {
    const input = el("input", { maxlength: "60", autocomplete: "off", value: text, placeholder: `Answer ${i + 1}`, "aria-label": `Answer ${i + 1}`,
      oninput: (e) => { d.answers[i] = e.target.value; ready(); } });
    return d.answers.length > 2
      ? el("div", { class: "poll-answer" }, input, el("button", { class: "poll-x", type: "button", "aria-label": `Remove answer ${i + 1}`, onclick: () => {
          d.answers.splice(i, 1);
          renderNewPoll(Math.max(0, i - 1));
        } }, svgIcon("M4.5 4.5l7 7M11.5 4.5l-7 7", 14, 1.5)))
      : el("div", { class: "poll-answer" }, input);
  });
  const date = el("input", { type: "date", class: "poll-date", value: d.on, min: new Date().toLocaleDateString("sv-SE"), max: "2099-12-31",
    "aria-label": "Last day to vote", oninput: (e) => { d.on = e.target.value; ready(); } });
  const dateBox = el("div", { class: "poll-date-box", hidden: !d.dated }, date);
  const msg = el("p", { class: "field-error poll-msg", role: "status", text: d.error });
  const post = el("button", { class: "btn btn-primary poll-go-btn", type: "button", "data-key": "poll-post", disabled: !pollDraftReady(d), onclick: async () => {
    if (d.busy || !pollDraftReady(d)) return;
    d.busy = true; ready();
    const { data, error } = await db.rpc("create_poll", {
      p_club: clubId(), p_question: d.question, p_options: d.answers, p_multi: d.multi, p_show_voters: d.show, p_closes_on: d.dated ? d.on : null });
    d.busy = false;
    if (error || !data?.ok) {
      d.error = { DUPLICATE_OPTIONS: "Two answers are the same.", BAD_DATE: "Pick a day that's coming up.",
        TOO_MANY: "There are already 5 open polls. Close one first.", NOT_ALLOWED: "Only moderators and organisers can make polls." }[data?.error]
        || "Couldn't post the poll. Try again.";
      say(msg, d.error, true); ready();
      return;
    }
    track("poll_created", { multi: d.multi, answers: d.answers.filter((x) => x.trim()).length, names: d.show, dated: d.dated });
    pollDraft = null;
    pollView = { id: data.id };
    await loadPolls();
    setClubTab("poll");
    if (stateSig() !== renderedSig) render();
    renderPoll();
    slideView(1);
    byId("club-back").focus({ preventScroll: true });
  } }, "Post poll");
  byId("club-body").replaceChildren(...[
    field("Question", question),
    field("Answers", ...answers, d.answers.length < 8
      ? el("button", { class: "btn btn-quiet btn-sm poll-add", type: "button", "data-key": "poll-add", onclick: () => { d.answers.push(""); renderNewPoll(d.answers.length - 1); } }, "+ Add an answer")
      : null),
    field("Pick", seg([[false, "One"], [true, "Several"]], "multi")),
    field("Who voted", seg([[false, "Hidden"], [true, "Shown"]], "show")),
    field("Closes", seg([[false, "When I close it"], [true, "On a date"]], "dated", () => { dateBox.hidden = !d.dated; ready(); }), dateBox),
    msg,
    el("div", { class: "poll-actions" }, post)].filter(Boolean));
  if (focusAt != null) byId("club-body").querySelectorAll(".poll-answer input")[focusAt]?.focus();
}

// A short status under a field fades in, so a new message is noticed without a jump.
function say(node, text, isError = false) {
  node.textContent = text;
  node.classList.toggle("error", isError);
  if (text && !reduceMotion.matches) node.animate({ opacity: [0, 1] }, { duration: 200, easing: "ease" });
}

// A save button that says it worked, then fades away: nothing below moves.
function savedFlash(btn) {
  btn.replaceChildren(checkIcon(), el("span", { text: "Saved" }));
  btn.classList.add("is-done");
  setTimeout(() => {
    btn.classList.add("is-idle");
    setTimeout(() => { btn.replaceChildren("Save"); btn.classList.remove("is-done"); }, 200);
  }, 1400);
}

const navRow = (tab, label, icon, onclick) => el("button", { class: "club-nav", type: "button", "data-key": `nav-${tab}`, onclick: onclick || (() => goTo(tab)) },
  el("span", { class: "club-nav-icon" }, svgIcon(icon, 16, 1.5)), el("span", { class: "club-nav-text", text: label }), chevronIcon());

// What's new: the changelog page, opened in its own tab. A small gold dot shows while its newest
// chapter is one this browser hasn't opened yet. The date comes from the page itself, so nothing
// here needs updating when a chapter is added.
const NEWS_KEY = "nextread-news-seen";
let newsLatest = null;
let newsAsked = false;
const newsUnseen = () => { try { return !!newsLatest && localStorage.getItem(NEWS_KEY) !== newsLatest; } catch { return false; } };
function paintNewsDots() { for (const d of document.querySelectorAll(".news-dot")) d.hidden = !newsUnseen(); }
function loadNews() {
  if (newsAsked) return;
  newsAsked = true;
  fetch("changelog.html").then((r) => (r.ok ? r.text() : "")).then((t) => {
    newsLatest = t.match(/<time datetime="(\d{4}-\d{2}-\d{2})"/)?.[1] || null;
    paintNewsDots();
  }).catch(() => { /* offline: just no dot */ });
}
function openNews() {
  if (newsLatest) { try { localStorage.setItem(NEWS_KEY, newsLatest); } catch { /* private mode: the dot stays */ } }
  window.open("changelog.html", "_blank", "noopener");
  paintNewsDots();
}
const newsDot = () => el("i", { class: "news-dot", hidden: !newsUnseen(), "aria-hidden": "true" });
const newsRow = () => {
  const row = navRow("news", "What's new", ICONS.spark, openNews);
  row.querySelector(".club-nav-text").append(newsDot());
  loadNews();
  return row;
};

// Storage files can only be removed through the Storage API, and only while you're still allowed to,
// so a club that is about to be deleted has its photos cleared first.
async function removeClubPhotos(id) {
  try {
    const bucket = db.storage.from("club-photos");
    const { data } = await bucket.list(id, { limit: 100 });
    if (data?.length) await bucket.remove(data.map((f) => `${id}/${f.name}`));
  } catch { /* a stray file is not worth blocking the leave */ }
}

// Leave this club: asks what it would do, says so, and needs a second tap.
function leaveBlock(club = state.club) {
  const panel = el("div", { class: "danger-panel settle-in", hidden: true });
  const msg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  const open = el("button", { class: "btn btn-quiet danger", type: "button", "data-key": "leave-club" }, "Leave this club");
  open.addEventListener("click", async () => {
    open.disabled = true;
    const { data } = await db.rpc("leave_info", { p_club: club.id });
    open.disabled = false;
    if (!data?.ok) { say(msg, "Couldn't check. Try again.", true); return; }
    if (data.blocking.length) { say(msg, "You're the only organiser here. Make someone else an organiser under Members first.", true); return; }
    const solo = data.solo.length > 0;
    const cancel = el("button", { class: "btn btn-quiet", type: "button", onclick: () => { panel.hidden = true; open.hidden = false; } }, "Cancel");
    const go = el("button", { class: "btn danger-fill", type: "button", "data-key": "leave-club-go" }, solo ? "Delete club" : "Leave club");
    go.addEventListener("click", async () => {
      go.disabled = true;
      if (solo) await removeClubPhotos(club.id);
      const { data: res, error } = await db.rpc("leave_club", { p_club: club.id });
      if (error || !res?.ok) {
        go.disabled = false;
        say(msg, res?.error === "LAST_ORGANISER" ? "You're the only organiser here. Make someone else an organiser under Members first." : "Couldn't leave. Try again.", true);
        return;
      }
      clubSheet.close();
      forgetClub(club.id);
      goHome();
      loadClubs().catch(() => {});
      toast(res.club_deleted ? `${club.name} was deleted` : `You left ${club.name}`);
    });
    open.hidden = true;
    panel.hidden = false;
    panel.replaceChildren(
      el("p", { class: "join-msg danger-text", text: solo
        ? `You're the only member, so leaving deletes ${club.name} and its books.`
        : `Leaving deletes your top 3, ratings and quotes in ${club.name}. Books you suggested stay. Your name in its History becomes "Former member".` }),
      el("div", { class: "pin-request-actions" }, cancel, go));
  });
  return el("div", { class: "member-field leave-field" }, open, panel, msg);
}

// Report this club: a reason and an optional note go to the admin. Nobody in the club sees who.
const REPORT_REASONS = [["photo", "A photo"], ["content", "Its name or what's written"], ["spam", "Spam"], ["other", "Something else"]];
function reportBlock() {
  const club = state.club;
  const panel = el("div", { class: "danger-panel report-panel settle-in", hidden: true });
  const msg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  const open = el("button", { class: "btn btn-quiet", type: "button", "data-key": "report-club" }, "Report this club");
  open.addEventListener("click", () => {
    let reason = null;
    const note = el("textarea", { maxlength: "300", rows: "3", placeholder: "Add a note (optional)", "aria-label": "Note for the admin" });
    const send = el("button", { class: "btn btn-primary is-idle", type: "button", "data-key": "report-send", disabled: true }, "Send report");
    const chips = REPORT_REASONS.map(([key, label]) => {
      const b = el("button", { class: "btn btn-sm", type: "button", "aria-pressed": "false", "data-key": `report-${key}` }, label);
      b.addEventListener("click", () => {
        reason = key;
        for (const c of chips) { const on = c === b; c.setAttribute("aria-pressed", String(on)); c.classList.toggle("btn-primary", on); }
        send.disabled = false;
        send.classList.remove("is-idle");
      });
      return b;
    });
    const cancel = el("button", { class: "btn btn-quiet", type: "button", onclick: () => { panel.hidden = true; open.hidden = false; say(msg, ""); } }, "Cancel");
    send.addEventListener("click", async () => {
      if (!reason) return;
      send.disabled = true;
      const { data, error } = await db.rpc("report_club", { p_club: club.id, p_reason: reason, p_note: note.value.trim() || null });
      if (error || !data?.ok) {
        send.disabled = false;
        say(msg, data?.error === "RATE_LIMITED" ? FLOW_ERRORS.RATE_LIMITED : "Couldn't send. Try again.", true);
        return;
      }
      panel.hidden = true;
      open.hidden = false;
      say(msg, "");
      toast("Thanks. The admin will look at it.");
    });
    open.hidden = true;
    panel.hidden = false;
    panel.replaceChildren(
      el("p", { class: "join-msg profile-note", text: "What's the problem? The admin reads it. Nobody in the club sees who reported." }),
      el("div", { class: "report-reasons", role: "group", "aria-label": "Reason" }, ...chips),
      note,
      el("div", { class: "pin-request-actions" }, cancel, send));
  });
  return el("div", { class: "member-field leave-field" }, open, panel, msg);
}

function renderClubMenu() {
  const m = state.member;
  if (!m) return;
  // Your name in this club, saved from its own row.
  const nameField = el("input", { id: "profile-name", maxlength: "30", autocomplete: "nickname", value: m.name, "aria-label": "Your name here" });
  const nameSave = el("button", { class: "btn btn-primary is-idle", type: "button", "data-key": "profile-name-save", disabled: true }, "Save");
  const nameMsg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  nameField.addEventListener("input", () => {
    nameSave.disabled = !nameField.value.trim() || nameField.value.trim() === state.member.name;
    nameSave.classList.toggle("is-idle", nameSave.disabled);
    nameMsg.textContent = "";
  });
  const saveName = async () => {
    if (nameSave.disabled) return;
    nameSave.disabled = true;
    const { data, error } = await db.rpc("rename_member", { p_club: clubId(), p_name: nameField.value });
    if (error || !data?.ok) {
      nameSave.disabled = false;
      say(nameMsg, data?.error === "NAME_TAKEN" ? "Unfortunately, that name is taken."
        : data?.error === "BAD_NAME" ? "Names can be up to 30 characters." : "Couldn't save. Try again.", true);
      return;
    }
    state.member = { ...state.member, ...data.member };
    say(nameMsg, "");
    savedFlash(nameSave);
  };
  nameSave.addEventListener("click", saveName);
  nameField.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); saveName(); } });

  byId("club-body").replaceChildren(...[
    el("div", { class: "club-navs compact" },
      ...(suggestions().length ? [navRow("results", "Top candidates", ICONS.trophy, () => { clubSheet.close(); showCandidates(); })] : []),
      ...(state.polls.length || (isModerator() && state.canWrite) ? [pollsRow()] : []),
      navRow("members", "Invite and members", ICONS.person),
      navRow("subscribe", "Subscribe to calendar", ICONS.sync, (e) => openSubscribe(e.currentTarget, state.club)),
      ...(isOrganiser() ? [navRow("settings", "Club settings", ICONS.brush)] : [])),
    el("div", { class: "member-field club-name-field" },
      el("label", { class: "member-label", for: "profile-name", text: "Your name here" }),
      el("div", { class: "field-inline" }, nameField, nameSave), nameMsg),
    el("div", { class: "club-foot-links" }, reportBlock(), leaveBlock()),
  ]);
}

// Profile, on Your clubs: you, your PIN. Everything here belongs to the account,
// so it follows you into every club. Each part is its own section below the
// hero; more (a username, Leave this club, Delete my account) slot in as sections.
let deleteOpen = false;
let deleteInfo = null; // what deleting would do, from leave_info
// What is counted, in a line, and a way to switch it off. Nothing here when no analytics key is set.
// Usage counting. The row in Account shows On/Off and opens a screen that says what is counted and holds the switch.
function usageRow() {
  if (!CONFIG.posthogKey) return null;
  const row = navRow("usage", "Help improve Merly", ICONS.chart, () => goTo("usage"));
  const stateEl = el("span", { class: "club-nav-state", text: isOff() ? "Off" : "On" });
  row.querySelector(".card-chev")?.before(stateEl);
  return row;
}

function renderUsage() {
  const para = (text) => el("p", { class: "usage-text", text });
  const sw = el("button", { class: "switch", type: "button", role: "switch", "data-key": "usage-switch", "aria-labelledby": "usage-switch-label" }, el("span", { class: "switch-knob" }));
  const paint = () => sw.setAttribute("aria-checked", String(!isOff()));
  sw.addEventListener("click", () => { setOff(!isOff()); paint(); });
  paint();
  byId("club-body").replaceChildren(
    el("div", { class: "member-field" },
      el("span", { class: "member-label", text: "What we see" }),
      para("Which screens and buttons get used, and how a visit goes, to make Merly better for everyone.")),
    el("div", { class: "usage-switch-row" }, el("span", { id: "usage-switch-label", class: "usage-switch-label", text: "Help improve Merly" }), sw));
}

function renderAccount() {
  if (!state.account) return;
  const pinRow = el("button", { class: "club-nav set-nav", type: "button", "data-key": "profile-pin-open", onclick: (e) => openChangePin(e.currentTarget) },
    el("span", { class: "club-nav-text", text: "PIN" }), el("span", { class: "club-nav-state", text: "Change PIN" }), chevronIcon());

  const usernameText = el("span", { class: "profile-username", text: state.username || "" });
  if (state.username === undefined) {
    db.rpc("my_username").then(({ data }) => { state.username = data || null; usernameText.textContent = state.username || ""; });
  }

  if (state.isAdmin === undefined) {
    state.isAdmin = false;
    db.rpc("is_admin").then(({ data }) => { if (data === true) { state.isAdmin = true; if (clubTab === "account" && !state.club) renderAccount(); } });
  }

  byId("club-body").replaceChildren(...[
    el("span", { class: "set-label", text: "Sign-in" }),
    el("div", { class: "set-group" },
      el("div", { class: "set-row" }, el("span", { text: "Username" }), usernameText),
      pinRow),
    el("span", { class: "set-label", text: "Help" }),
    el("div", { class: "club-navs" },
      navRow("feedback", "Send feedback", ICONS.chat, (e) => openFeedback(e.currentTarget, "profile")),
      newsRow(),
      usageRow()),
    state.isAdmin ? el("span", { class: "set-label", text: "Admin" }) : null,
    state.isAdmin ? el("div", { class: "club-navs" }, navRow("admin", "Admin", ICONS.person)) : null,
    deleteSection(),
    el("div", { class: "club-foot" },
      el("button", { class: "btn btn-quiet", type: "button", "data-key": "log-out", onclick: logOut }, "Log out")),
  ].filter(Boolean));
  syncProfileMore();
}

// Your reading: one row under your card that opens its own page. Only you see it.
function readingRow() {
  const s = state.stats;
  if (s === null) return null;
  const sum = s ? [tbrCount(Number(s.books_read)), `${Number(s.pages_read).toLocaleString("en-GB")} pages`, s.average != null ? `${oneDecimal(s.average)} ★` : null].filter(Boolean).join(" · ") : "–";
  return el("button", { class: "reading-row", type: "button", "data-key": "nav-reading", onclick: () => goTo("reading") },
    el("span", { class: "reading-text" }, el("span", { class: "reading-title", text: "Your reading" }), el("span", { class: "reading-sum", text: sum })),
    el("span", { class: "only-you" }, svgIcon("M4 7.2h8v5.6H4zM5.8 7.2V5.4a2.2 2.2 0 014.4 0v1.8", 12, 1.4), "Only you"),
    chevronIcon());
}
function renderReading() {
  byId("club-body").replaceChildren(statsSection(false, true));
  syncProfileMore();
  syncProfileAct();
}

// Profile: your card, as the people in your clubs see it. The pencil in the corner turns it into the form and Done
// turns it back; the gear opens Settings (sign-in, meetings, help, Log out). Your reading is one row that opens its own page.
const myName = () => state.clubs[0]?.name_here || state.username || "";
function renderProfile() {
  if (!state.account) return;
  const edit = profileEdit;
  const p = state.profile;
  const links = PROFILE_SITES.filter((s) => p.links?.[s.key]);
  const favs = (p.favourites || []).slice().sort((a, b) => a.slot - b.slot);
  const nothing = !p.bio && !favs.length && !links.length;
  byId("club-body").replaceChildren(...(edit ? [
    el("div", { class: "profile-hero" }),
    linksSection(),
    aboutSection(),
    favouritesSection(),
    el("div", { class: "member-field" },
      el("span", { class: "member-label", text: "Colour" }),
      colourPicker(p.colour === "none" ? null : personColour(accountPerson()), (c) => pickProfileColour(c ?? "none"), { none: true })),
  ] : [
    el("div", { class: "person-hero" },
      personAvatar({ ...accountPerson(), photo: profilePreview || p.photo }, "avatar-xl"),
      el("div", { class: "person-id" },
        el("div", { class: "person-name-row" }, el("h3", { class: "person-name", text: myName() })),
        links.length ? el("div", { class: "profile-links person-links" }, ...links.map((l) => linkChip(l, p.links[l.key], `my-${l.key}`))) : null)),
    p.bio ? el("p", { class: "person-bio", text: p.bio }) : null,
    favs.length ? personFavourites(favs) : null,
    nothing && p.bio !== undefined ? el("p", { class: "person-empty", text: "Nothing here yet. Tap Edit to add a line about you." }) : null,
    readingRow(),
  ]).filter(Boolean));
  paintProfileHero();
  syncProfileMore();
  syncProfileAct();
}

// The pencil and the gear in Profile's heading. Editing swaps the pencil for Done, in the same spot, and hides the gear.
const GEAR = "M12.22 2h-.44a2 2 0 00-2 2v.18a2 2 0 01-1 1.73l-.43.25a2 2 0 01-2 0l-.15-.08a2 2 0 00-2.73.73l-.22.38a2 2 0 00.73 2.73l.15.1a2 2 0 011 1.72v.51a2 2 0 01-1 1.74l-.15.09a2 2 0 00-.73 2.73l.22.38a2 2 0 002.73.73l.15-.08a2 2 0 012 0l.43.25a2 2 0 011 1.73V20a2 2 0 002 2h.44a2 2 0 002-2v-.18a2 2 0 011-1.73l.43-.25a2 2 0 012 0l.15.08a2 2 0 002.73-.73l.22-.39a2 2 0 00-.73-2.73l-.15-.08a2 2 0 01-1-1.74v-.5a2 2 0 011-1.74l.15-.09a2 2 0 00.73-2.73l-.22-.38a2 2 0 00-2.73-.73l-.15.08a2 2 0 01-2 0l-.43-.25a2 2 0 01-1-1.73V4a2 2 0 00-2-2zM15 12a3 3 0 11-6 0 3 3 0 016 0z";
const profileAct = el("button", { class: "profile-act", type: "button", "data-key": "profile-edit" });
const profileGear = el("button", { class: "profile-act", type: "button", "data-key": "profile-settings", "aria-label": "Settings", onclick: () => goTo("account") }, svgIcon(GEAR, 18, 1.8, "", 24));
const profileActs = el("div", { class: "profile-acts", hidden: true }, profileAct, profileGear);
byId("club-title").after(profileActs);
function syncProfileAct() {
  const show = clubTab === "profile" && !state.club && !!state.account;
  profileActs.hidden = !show;
  if (!show) return;
  profileAct.classList.toggle("is-done", profileEdit);
  profileGear.hidden = profileEdit;
  profileAct.replaceChildren(...(profileEdit ? ["Done"] : [svgIcon(ICONS.pen, 16, 1.5)]));
  profileAct.setAttribute("aria-label", profileEdit ? "Done editing" : "Edit profile");
}
profileAct.addEventListener("click", async () => {
  if (profileBusy) return;
  if (profileEdit) {
    // A line typed in About but not saved yet is saved on the way out.
    const box = byId("profile-about");
    if (box && box.value.trim() !== (state.profile.bio || "")) {
      const { data, error } = await db.rpc("set_profile_about", { p_bio: box.value });
      if (error || !data?.ok) { toast("Couldn't save About. Try again."); return; }
      setProfileExtra({ bio: data.bio });
    }
  }
  profileEdit = !profileEdit;
  linksOpen = false;
  byId("club-title").textContent = profileEdit ? "Edit profile" : "Profile";
  renderProfile();
  if (!reduceMotion.matches) byId("club-body").animate({ opacity: [0, 1], transform: ["translateY(6px)", "none"] }, { duration: 300, easing: CALM });
});

// Profile's corner menu (⋯): the rare things, tucked away. For now that's Delete my account.
// It sits in the sheet's header and only shows on your own Profile, not on Admin.
let profileMenuOpen = false;
const profileMore = el("div", { class: "club-more", hidden: true });
byId("club-title").after(profileMore);
function syncProfileMore(enter = false) {
  const show = clubTab === "account" && !state.club && !!state.account && !deleteOpen;
  profileMore.hidden = !show;
  if (!show) { profileMenuOpen = false; profileMore.replaceChildren(); return; }
  profileMore.replaceChildren(...[
    el("button", { class: "sheet-more-btn", type: "button", "data-key": "profile-more", "aria-label": "More", "aria-haspopup": "menu",
      "aria-expanded": String(profileMenuOpen), onclick: () => setProfileMenu(!profileMenuOpen) }, dotsIcon()),
    profileMenuOpen
      ? el("div", { class: "sheet-menu" + (enter ? " enter" : ""), role: "menu" },
          el("button", { class: "sheet-menu-item sheet-remove", type: "button", role: "menuitem", "data-key": "delete-open", onclick: startDelete }, "Delete my account"))
      : null,
  ].filter(Boolean));
}
function setProfileMenu(open, { focus = true } = {}) {
  if (open === profileMenuOpen) return;
  profileMenuOpen = open;
  syncProfileMore(open);
  if (focus) profileMore.querySelector(open ? ".sheet-menu-item" : ".sheet-more-btn")?.focus({ preventScroll: true });
}
// Escape or a tap elsewhere closes the menu first, not the whole sheet.
byId("club").addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !profileMenuOpen) return;
  e.preventDefault();
  e.stopPropagation();
  setProfileMenu(false);
}, true);
byId("club").addEventListener("pointerdown", (e) => {
  if (profileMenuOpen && !e.target.closest(".club-more")) setProfileMenu(false, { focus: false });
});

// Links to your Hardcover and Goodreads profiles. They're private for now: you see them on your own Profile,
// and nobody else in a club does (members.hardcover_url and goodreads_url, supabase/migrations/20261214001200_profile-links.sql).
// A link has to be on that site and is saved as https. The section stays out until the database returns `links`.
const PROFILE_SITES = [
  { key: "hardcover", label: "Hardcover", host: /^(www\.)?hardcover\.app$/, example: "hardcover.app/@yourname" },
  { key: "goodreads", label: "Goodreads", host: /^(www\.)?goodreads\.com$/, example: "goodreads.com/user/show/…" },
];
// "" for nothing typed, the tidy https link, or null when it isn't a profile on that site.
function cleanProfileLink(site, raw) {
  const text = raw.trim();
  if (!text) return "";
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !site.host.test(u.hostname) || u.pathname.length < 2) return null;
  const link = `https://${u.hostname}${u.pathname}${u.search}`;
  return link.length <= 200 ? link : null;
}

// A small outbound link to someone's Hardcover or Goodreads profile.
const linkChip = (site, href, key) => el("a", { class: "profile-link", href, target: "_blank", rel: "noopener noreferrer", "data-key": key },
  el("span", { text: site.label }), svgIcon("M6 3.5H3.5v9h9V10M9 3h4v4M13 3L7.5 8.5", 12, 1.5, "profile-link-icon"));

let linksOpen = false;
function linksSection() {
  const links = state.profile.links;
  if (!links) return null;
  const have = PROFILE_SITES.filter((s) => links[s.key]);
  if (!linksOpen) {
    const edit = () => { linksOpen = true; renderProfile(); byId("link-hardcover")?.focus(); };
    // Right under your photo, small and quiet: where someone looking at your profile sees them first.
    return el("div", { class: "profile-links links-top" },
      ...have.map((s) => linkChip(s, links[s.key], `link-${s.key}`)),
      el("button", { class: "link-edit", type: "button", "data-key": "links-edit", onclick: edit }, have.length ? "Edit" : "Add Hardcover or Goodreads"));
  }
  const msg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  const inputs = PROFILE_SITES.map((s) => el("input", { id: `link-${s.key}`, type: "text", inputmode: "url", autocomplete: "off", autocapitalize: "none", spellcheck: "false",
    maxlength: "200", placeholder: s.example, "aria-label": `${s.label} profile link`, value: links[s.key] ? links[s.key].replace(/^https:\/\//, "") : "" }));
  const save = el("button", { class: "btn btn-primary", type: "button", "data-key": "links-save" }, "Save");
  inputs.forEach((i) => i.addEventListener("input", () => { msg.textContent = ""; }));
  const done = () => { linksOpen = false; renderProfile(); byId("club-body").querySelector('[data-key="links-edit"]')?.focus({ preventScroll: true }); };
  const run = async () => {
    const clean = PROFILE_SITES.map((s, i) => cleanProfileLink(s, inputs[i].value));
    const bad = clean.findIndex((c) => c === null);
    if (bad >= 0) { say(msg, `That doesn't look like a ${PROFILE_SITES[bad].label} profile link.`, true); flagField(inputs[bad]); inputs[bad].focus(); return; }
    save.disabled = true;
    const { data, error } = await db.rpc("set_profile_links", { p_hardcover: clean[0] || null, p_goodreads: clean[1] || null });
    if (error || !data?.ok) {
      save.disabled = false;
      say(msg, data?.error === "BAD_LINK" ? "One of those links isn't one we can save." : "Couldn't save. Try again.", true);
      return;
    }
    setProfileExtra({ links: data.links });
    done();
  };
  save.addEventListener("click", run);
  inputs.forEach((i) => i.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); run(); } }));
  return el("div", { class: "member-field settle-in" },
    el("span", { class: "member-label", text: "Links" }),
    ...PROFILE_SITES.map((s, i) => el("label", { class: "link-field", for: `link-${s.key}` }, el("span", { class: "link-label", text: s.label }), inputs[i])),
    msg,
    el("div", { class: "pin-request-actions" },
      el("button", { class: "btn btn-quiet", type: "button", onclick: done }, "Cancel"), save));
}

// What a person adds to their profile (About, favourite books, links) is shown to the people in their clubs,
// through member_profile, and to nobody else. supabase/migrations/20261214001300_profile-pages.sql. These parts stay out of
// Profile until my_clubs returns them, so the page works before that file has been run.
// My own About, favourite books and links, from my_profile (not from my_clubs, which other changes rewrite).
// Kept in state.profileExtra so a fresh my_clubs answer doesn't drop them. Not in the last-seen copy: they
// appear a moment after Your clubs, which is before anyone can open Profile.
function setProfileExtra(extra) {
  state.profileExtra = { ...(state.profileExtra || {}), ...extra };
  state.profile = { ...state.profile, ...extra };
}
async function loadProfileExtra() {
  const { data, error } = await db.rpc("my_profile");
  if (error || !data) return; // the database doesn't have it yet: Profile leaves those parts out
  const first = state.profileExtra === undefined;
  setProfileExtra({ bio: data.bio, links: data.links, favourites: data.favourites });
  // Only the first answer redraws an open Profile; later ones must not wipe what someone is typing.
  if (first && clubTab === "profile" && !state.club && clubSheet.open) renderProfile();
}

// About: one line (160 characters) in your own words. Save fades in once it changes.
const ABOUT_MAX = 160;
function aboutSection() {
  if (state.profile.bio === undefined) return null;
  const was = state.profile.bio || "";
  const box = el("textarea", { id: "profile-about", rows: "2", maxlength: String(ABOUT_MAX), placeholder: "A line about you and what you read", "aria-label": "About you", class: "about-input" });
  box.value = was;
  const count = el("span", { class: "about-count", "aria-hidden": "true" });
  const save = el("button", { class: "btn btn-sm btn-primary is-idle", type: "button", "data-key": "about-save", disabled: true }, "Save");
  const msg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  const sync = () => {
    const now = box.value.trim();
    save.disabled = now === was;
    save.classList.toggle("is-idle", save.disabled);
    count.textContent = box.value.length >= ABOUT_MAX - 30 ? String(ABOUT_MAX - box.value.length) : "";
    msg.textContent = "";
  };
  box.addEventListener("input", sync);
  sync();
  save.addEventListener("click", async () => {
    save.disabled = true;
    const { data, error } = await db.rpc("set_profile_about", { p_bio: box.value });
    if (error || !data?.ok) { save.disabled = false; say(msg, "Couldn't save. Try again.", true); return; }
    setProfileExtra({ bio: data.bio });
    box.value = data.bio || "";
    renderProfile();
    byId("profile-about")?.focus({ preventScroll: true });
  });
  return el("div", { class: "member-field" },
    el("label", { class: "member-label", for: "profile-about", text: "About" }),
    el("div", { class: "about-wrap" }, box, el("div", { class: "about-foot is-inside" }, count, save)),
    msg);
}

// Three favourite books, each with a few words on why. Tap a slot to pick or change one.
const FAV_SLOTS = [1, 2, 3];
const FAV_NOTE_MAX = 140;
function favCard(f, { onclick, key } = {}) {
  const inner = [
    coverNode(f.cover_url, f.title, "cover cover-md"),
    el("span", { class: "fav-text" },
      el("span", { class: "fav-title", text: f.title }),
      f.author ? el("span", { class: "fav-author", text: f.author }) : null,
      f.note ? el("span", { class: "fav-note", text: f.note }) : null),
  ];
  return onclick
    ? el("button", { class: "fav-card", type: "button", "data-key": key, onclick }, ...inner, chevronIcon())
    : el("div", { class: "fav-card is-static" }, ...inner);
}
// The three favourites as one row of covers. On your Profile a cover opens its editor, an empty one a picker.
// On someone else's, the left cover is selected and shows its title and why they love it under the row; tapping another swaps to it.
function favCover(f, { onclick, key, pressed } = {}) {
  return el("button", { class: "fav-cover", type: "button", "data-key": key, onclick,
    "aria-label": `${f.title}${f.author ? `, ${f.author}` : ""}`, ...(pressed === undefined ? {} : { "aria-pressed": String(pressed) }) },
    coverNode(f.cover_url, f.title, "cover cover-fav"));
}
// One of my three places: the cover (tap to edit, hold for the menu) or the empty place (tap to pick).
function favSlot(slot) {
  const f = (state.profile.favourites || []).find((x) => x.slot === slot);
  if (!f) {
    return el("button", { class: "fav-cover fav-empty", type: "button", "data-key": `fav-${slot}`, "aria-label": `Add favourite ${slot}`, onclick: () => openFavouritePick(slot) },
      el("span", { class: "fav-plus" }, svgIcon(ICONS.plus, 16, 1.6)));
  }
  const node = favCover(f, { key: `fav-${slot}`, onclick: () => openFavouritePick(slot) });
  holdMenus.set(node, { label: `Options for ${f.title}`, items: () => favMenuItems(f) });
  cardGestures(node, f);
  return node;
}
function favouritesSection() {
  const favs = state.profile.favourites;
  if (!favs) return null;
  return el("div", { class: "member-field", id: "fav-section" },
    el("span", { class: "member-label", text: "Favourite books" }),
    el("div", { class: "fav-row" }, ...FAV_SLOTS.map(favSlot)),
    el("p", { class: "fav-hint", id: "fav-hint", hidden: favs.length > 0, text: "Pick up to three books you love. They show as covers on your profile." }));
}
// A place changed (a new cover, removed, put back): only that place is drawn again, so the other covers don't blink.
function repaintFavSlot(slot) {
  const old = byId("club-body").querySelector(`#fav-section [data-key="fav-${slot}"]`);
  if (!old) return;
  const fresh = favSlot(slot);
  old.replaceWith(fresh);
  if (!reduceMotion.matches) fresh.animate({ opacity: [0, 1] }, { duration: 220, easing: "ease-out" });
  const hint = byId("fav-hint");
  if (hint) hint.hidden = (state.profile.favourites || []).length > 0;
}

// Hold a cover on Profile: change what it looks like, swap the book, or take it off.
function favMenuItems(f) {
  return [
    { key: "fav-cover", label: "Change cover", icon: PHOTO_ICONS.photo, grid: 16, run: () => changeFavCover(f) },
    { key: "fav-book", label: "Change book", icon: ICONS.sync, grid: 16, run: () => openFavouritePick(f.slot, { search: true }) },
    { key: "fav-remove", label: "Remove", icon: PHOTO_ICONS.trash, grid: 16, danger: true, run: () => removeFavourite(f) },
  ];
}
const favSave = (f, cover_url) => db.rpc("set_favourite", { p_slot: f.slot, p_title: f.title, p_author: f.author, p_cover_url: cover_url, p_note: f.note });

// The covers Hardcover has for this book go into the cover window, the current one first. It opens at once with the
// current cover and the others slide in behind it when they arrive, so nothing moves under the finger.
async function changeFavCover(f) {
  const cur = isCoverUrl(f.cover_url) ? f.cover_url : null;
  const session = openCoverViewer({ items: cur ? [{ url: cur }] : [], title: f.title, author: f.author || "", current: cur, loading: true,
    onUse: async (it) => {
      if (!it.url || it.url === cur) return;
      const { data, error } = await favSave(f, it.url);
      if (error || !data?.ok) { toast("Couldn't change the cover. Try again."); return; }
      setProfileExtra({ favourites: data.favourites });
      repaintFavSlot(f.slot);
    } });
  const { data } = await db.functions.invoke("book-extras", { body: { title: f.title, author: f.author || null } });
  addViewerCovers(session, data?.ok ? (data.covers || []).filter(isCoverUrl) : []);
}

// Hold the big cover on a book you can edit: a one-row menu, then straight to the cover window. No edit form on the way.
function holdCover(node, book) {
  if (!canEdit(book) || book.status === "past" || !book.id) return node;
  node.classList.add("hold-cover");
  holdMenus.set(node, { label: `Options for ${book.title}`, items: () => [
    { key: "cover-change", label: "Change cover", icon: PHOTO_ICONS.photo, grid: 16, run: () => changeBookCover(book.id) },
  ] });
  cardGestures(node, book);
  return node;
}
const coverItem = (book) => ({ key: "cover-change", label: "Change cover", icon: PHOTO_ICONS.photo, grid: 16, run: () => changeBookCover(book.id) });
// The reading-now card and the tiles on the Read shelf: hold for Change cover or Open. Only on a book you can edit;
// for anyone else the menu would have the one row.
function holdCard(node, book) {
  if (!canEdit(book)) return node;
  holdMenus.set(node, { label: `Options for ${book.title}`, items: () => [coverItem(book), { key: "open", label: "Open details", icon: SYMBOLS.book, run: () => openSheet(book.id) }] });
  cardGestures(node, book);
  return node;
}
// The covers Hardcover has for this book, the current one first. A book with no picture also gets the five drawn covers.
async function changeBookCover(id) {
  const book = state.books.find((b) => b.id === id);
  if (!book) return;
  const cur = isCoverUrl(book.cover_url) ? book.cover_url : null;
  const items = cur ? [{ url: cur }] : factsReady ? Array.from({ length: COVER_STYLES }, (_, i) => ({ style: i + 1 })) : [];
  const session = openCoverViewer({ items, title: book.title, author: book.author || "", current: cur, currentStyle: cur ? 0 : book.cover_style || 0, loading: true,
    onUse: async (it) => {
      if (it.url ? it.url === cur : !cur && it.style === book.cover_style) return; // nothing changed
      const row = it.url ? { cover_url: it.url } : { cover_url: null, cover_style: it.style };
      if (it.url && factsReady) row.cover_style = null;
      const { error } = await db.from("books").update(row).eq("id", id);
      if (error) { toast("Couldn't change the cover. Try again."); return; }
      Object.assign(book, row);
      render();
      if (state.sheetId === id) renderSheet();
      if (bookEl.open) renderBookScreen();
    } });
  const { data } = await db.functions.invoke("book-extras", { body: { hc_url: book.hc_url || null, title: book.title, author: book.author || null } });
  addViewerCovers(session, data?.ok ? (data.covers || []).filter(isCoverUrl) : []);
}

async function removeFavourite(f) {
  const { data, error } = await db.rpc("remove_favourite", { p_slot: f.slot });
  if (error || !data?.ok) { toast("Couldn't remove it. Try again."); return; }
  setProfileExtra({ favourites: data.favourites });
  repaintFavSlot(f.slot);
  toast(`Removed “${f.title}”`, { label: "Undo", run: () => undoFavourite(f) });
}
// Back where it was, with its cover and its words. If that place was filled meanwhile, the first free one.
async function undoFavourite(f) {
  const taken = new Set((state.profile.favourites || []).map((x) => x.slot));
  const slot = taken.has(f.slot) ? FAV_SLOTS.find((n) => !taken.has(n)) : f.slot;
  if (!slot) { toast("Your three places are full."); return; }
  const { data, error } = await favSave({ ...f, slot }, f.cover_url);
  if (error || !data?.ok) { toast(data?.error === "ALREADY_PICKED" ? "That book is already one of your three." : "Couldn't put it back. Try again."); return; }
  setProfileExtra({ favourites: data.favourites });
  if (byId("club-body").querySelector("#fav-section")) repaintFavSlot(slot);
}
function personFavourites(favs) {
  // The leftmost cover is always selected, so its note shows without a tap; tapping another swaps to it.
  let open = favs[0];
  const caption = el("div", { class: "fav-caption open" }, el("div", { class: "fav-caption-in" }));
  const inner = caption.firstChild;
  const buttons = favs.map((f) => favCover(f, { key: `person-fav-${f.slot}`, pressed: f === open, onclick: () => pick(f) }));
  const fill = (f) => inner.replaceChildren(
    el("span", { class: "fav-title", text: f.title }),
    f.author ? el("span", { class: "fav-author", text: f.author }) : null,
    f.note ? el("span", { class: "fav-note", text: f.note }) : null);
  fill(open);
  function pick(f) {
    if (f === open) return;
    open = f;
    favs.forEach((x, i) => buttons[i].setAttribute("aria-pressed", String(x === open)));
    fill(f);
    if (!reduceMotion.matches) inner.animate({ opacity: [0, 1] }, { duration: 160, easing: "ease-out" });
  }
  return el("div", { class: "member-field" },
    el("span", { class: "member-label", text: "Favourite books" }),
    el("div", { class: "fav-row" }, ...buttons),
    caption);
}

let favDraft = null; // { slot, book, note, existing }
let favTimer = 0;
let favSeq = 0;
// search: from "Change book", straight to the search with the words kept.
function openFavouritePick(slot, { search = false } = {}) {
  const cur = (state.profile.favourites || []).find((f) => f.slot === slot);
  favDraft = { slot, book: cur && !search ? { title: cur.title, author: cur.author, cover_url: cur.cover_url } : null, note: cur?.note || "", existing: !!cur };
  setClubTab("favourite");
  renderFavourite();
  slideView(1);
  byId("club-body").querySelector(favDraft.book ? "textarea" : "input")?.focus({ preventScroll: true });
}

function renderFavourite() {
  const d = favDraft;
  if (!d) return;
  if (!d.book) {
    const input = el("input", { id: "fav-search", class: "fav-search", type: "text", enterkeyhint: "search", autocomplete: "off", autocapitalize: "off", spellcheck: "false",
      placeholder: "Search by title or author", "aria-label": "Search for a book" });
    const found = el("div", { class: "fav-results", "aria-live": "polite" });
    const show = ({ busy, list, note }) => {
      found.classList.toggle("busy", !!busy);
      found.replaceChildren(...(list?.length
        ? list.map((b, i) => el("button", { class: "fav-hit", type: "button", "data-key": `fav-hit-${i}`,
            onclick: () => { d.book = { title: b.title, author: b.author, cover_url: isCoverUrl(b.cover_url) ? b.cover_url : null }; renderFavourite(); byId("club-body").querySelector("textarea")?.focus({ preventScroll: true }); } },
            coverNode(b.cover_url, b.title, "cover cover-sm"),
            el("span", { class: "fav-text" },
              el("span", { class: "fav-title", text: b.title }),
              b.author ? el("span", { class: "fav-author", text: b.author }) : null)))
        : note && !busy ? [el("p", { class: "rank-note", text: note })] : []));
    };
    input.addEventListener("input", () => {
      clearTimeout(favTimer);
      const text = input.value.trim();
      const seq = ++favSeq;
      if (text.length < 3) { show({}); return; }
      show({ busy: true, list: [] });
      favTimer = setTimeout(async () => {
        const r = await findBooks(text, { links: false });
        if (seq === favSeq && favDraft === d && !d.book) show(r);
      }, 350);
    });
    byId("club-body").replaceChildren(
      el("p", { class: "fav-help", text: `Pick favourite ${d.slot} of 3. People in your clubs will see it on your profile.` }),
      input, found);
    return;
  }
  const note = el("textarea", { id: "fav-note", rows: "3", maxlength: String(FAV_NOTE_MAX), class: "about-input", placeholder: "Why do you love it? (optional)", "aria-label": "Why you love it" });
  note.value = d.note;
  const count = el("span", { class: "about-count", "aria-hidden": "true" });
  const msg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  const save = el("button", { class: "btn btn-primary", type: "button", "data-key": "fav-save" }, "Save");
  const left = () => { count.textContent = note.value.length >= FAV_NOTE_MAX - 30 ? String(FAV_NOTE_MAX - note.value.length) : ""; };
  note.addEventListener("input", () => { d.note = note.value; msg.textContent = ""; left(); });
  left();
  save.addEventListener("click", async () => {
    save.disabled = true;
    const { data, error } = await db.rpc("set_favourite", { p_slot: d.slot, p_title: d.book.title, p_author: d.book.author, p_cover_url: d.book.cover_url, p_note: note.value });
    if (error || !data?.ok) {
      save.disabled = false;
      say(msg, data?.error === "ALREADY_PICKED" ? "That book is already one of your three." : "Couldn't save. Try again.", true);
      return;
    }
    doneFavourite(data.favourites);
  });
  const remove = d.existing ? el("button", { class: "btn btn-quiet danger", type: "button", "data-key": "fav-remove", onclick: async (e) => {
    e.currentTarget.disabled = true;
    const { data, error } = await db.rpc("remove_favourite", { p_slot: d.slot });
    if (error || !data?.ok) { e.currentTarget.disabled = false; say(msg, "Couldn't remove it. Try again.", true); return; }
    doneFavourite(data.favourites);
  } }, "Remove") : null;
  byId("club-body").replaceChildren(
    el("div", { class: "fav-chosen" },
      favCard({ ...d.book, note: "" }),
      el("button", { class: "btn btn-sm btn-quiet", type: "button", "data-key": "fav-change", onclick: () => { d.book = null; renderFavourite(); byId("fav-search")?.focus({ preventScroll: true }); } }, "Change book")),
    el("div", { class: "member-field" },
      el("label", { class: "member-label", for: "fav-note", text: "Why you love it" }),
      note,
      el("div", { class: "about-foot" }, count),
      msg),
    el("div", { class: "pin-request-actions fav-actions" }, remove, save));
}
function doneFavourite(favourites) {
  setProfileExtra({ favourites });
  favDraft = null;
  setClubTab("profile");
  renderProfile();
  slideView(-1);
}

// One person as their club sees them: opened from Members. Their About, favourite books and links, and
// when they joined. Never their username, PIN or reading stats.
const joinedMonth = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });
async function openPerson(m) {
  setClubTab("person");
  byId("club-body").replaceChildren(el("p", { class: "rank-note club-wait", text: "Loading…" }));
  slideView(1);
  byId("club-back").focus({ preventScroll: true });
  const { data, error } = await db.rpc("member_profile", { p_club: clubId(), p_member: m.id });
  if (clubTab !== "person") return;
  if (error || !data) { byId("club-body").replaceChildren(el("p", { class: "rank-note", text: error ? "Couldn't load this profile." : "They're no longer in this club." })); return; }
  renderPerson(data);
}

function renderPerson(p) {
  const mine = p.id === state.account;
  const links = PROFILE_SITES.filter((s) => p.links?.[s.key]);
  const favs = p.favourites || [];
  const nothing = !p.bio && !favs.length && !links.length;
  const m = clubMembers.find((x) => x.id === p.id);
  const readBox = el("div", { class: "member-field person-read", hidden: true });
  let emptyNote = null;
  const since = p.joined ? `In the club since ${joinedMonth.format(new Date(p.joined))}` : "";
  byId("club-body").replaceChildren(...[
    el("div", { class: "person-hero" },
      personAvatar({ id: p.id, name: p.name, colour: p.colour, photo: p.photo }, "avatar-xl"),
      el("div", { class: "person-id" },
        el("div", { class: "person-name-row" },
          el("h3", { class: "person-name", text: p.name }),
          m?.founder ? el("span", { class: "role-tag organiser", text: "Founder" })
            : p.role !== "reader" ? el("span", { class: "role-tag " + p.role, text: ROLE_NAMES[p.role] }) : null),
        since ? el("p", { class: "person-since", text: since }) : null,
        links.length ? el("div", { class: "profile-links person-links" }, ...links.map((l) => linkChip(l, p.links[l.key], `person-${l.key}`))) : null)),
    p.bio ? el("p", { class: "person-bio", text: p.bio }) : null,
    favs.length ? personFavourites(favs) : null,
    readBox,
    nothing ? (emptyNote = el("p", { class: "person-empty", text: mine ? "You haven't added anything yet. Add an About line, favourite books or links from Profile." : `${p.name} hasn't added anything yet.` })) : null,
    mine ? el("p", { class: "profile-note person-note", text: "This is how people in this club see you." }) : null,
    isOrganiser() && !mine && m ? el("div", { class: "club-foot person-manage" }, el("button", { class: "btn btn-quiet", type: "button", "data-key": "person-manage", onclick: () => openMember(m) }, "Role and removal")) : null,
  ].filter(Boolean));
  loadPersonRead(p, readBox, () => emptyNote?.remove());
}

// Their Read list, under their favourites. It comes in its own call, after the rest of the page, and the
// part stays out if there is nothing to show or the database doesn't have it yet.
async function loadPersonRead(p, box, listed) {
  const { data, error } = await db.rpc("member_read_list", { p_club: clubId(), p_member: p.id });
  if (error || !data?.length || clubTab !== "person" || !box.isConnected) return;
  listed();
  const PREVIEW = 5;
  const show = (all) => {
    const rows = (all ? data : data.slice(0, PREVIEW)).map((b) => el("div", { class: "read-row" },
      coverNode(b.cover_url, b.title, "cover cover-sm"),
      el("span", { class: "fav-text" },
        el("span", { class: "fav-title", text: b.title }),
        [b.author, pagesText(b.pages)].filter(Boolean).length ? el("span", { class: "fav-author", text: [b.author, pagesText(b.pages)].filter(Boolean).join(" · ") }) : null)));
    box.replaceChildren(...[
      el("span", { class: "member-label", text: `Read list · ${tbrCount(data.length)}` }),
      el("div", { class: "read-rows" }, ...rows),
      !all && data.length > PREVIEW
        ? el("button", { class: "btn btn-sm btn-quiet read-more", type: "button", "data-key": "person-read-all", onclick: () => { show(true); box.querySelectorAll(".read-row")[PREVIEW]?.focus({ preventScroll: true }); } }, `Show all ${tbrCount(data.length)}`)
        : null].filter(Boolean));
    box.querySelectorAll(".read-row").forEach((r, i) => { r.tabIndex = -1; if (all && i >= PREVIEW && !reduceMotion.matches) r.classList.add("settle-in"); });
  };
  show(false);
  box.hidden = false;
}

// Your reading, under your photo: what the books you read with your clubs add up to.
// my_reading_stats counts a book only when its club finished it after you joined, so
// joining a club never adds the books it read before you (supabase/migrations/20261214001700_reading-stats.sql).
// Only you see it: the stars in it are your private ratings.
let statsLoading = false;
function loadStats() {
  if (statsLoading || !state.account) return;
  statsLoading = true;
  db.rpc("my_reading_stats").then(({ data, error }) => {
    statsLoading = false;
    const first = state.stats === undefined;
    state.stats = error || !data ? (first ? null : state.stats) : data;
    if (state.club) return;
    if (clubTab === "reading") {
      byId("club-body")?.querySelector(".profile-stats")?.replaceWith(statsSection(first, true));
    } else if (clubTab === "profile" && !profileEdit) {
      const row = readingRow(), old = byId("club-body")?.querySelector(".reading-row");
      if (old && row) old.replaceWith(row); else if (!old && row) byId("club-body")?.append(row);
    }
  });
}

function statsSection(fadeIn = false, page = false) {
  const s = state.stats;
  const root = el("div", { class: "profile-stats" + (page ? " is-page" : "") });
  if (s === null) return root; // not available yet (the database hasn't got it): leave the section out
  const loaded = s !== undefined;
  const num = (n) => (loaded ? Number(n).toLocaleString("en-GB") : "–");
  const tile = (value, label, sub, icon) => el("div", { class: "stat" },
    el("span", { class: "stat-n" }, icon || null, el("span", { text: value })),
    el("span", { class: "stat-l", text: label }),
    sub ? el("span", { class: "stat-sub", text: sub }) : null);
  const avg = loaded && s.average != null ? oneDecimal(s.average) : "–";
  const tiles = el("div", { class: "stat-grid" },
    tile(num(s?.books_read), "Books read"),
    tile(num(s?.pages_read), "Pages read"),
    tile(avg, "Average stars", loaded ? (s.rated ? `from ${countText(s.rated, "rating")}` : "No ratings yet") : " ", avg === "–" ? null : starGlyph()),
    tile(num(s?.suggestions_read), "Your suggestions", loaded ? "read by your clubs" : " "));
  root.append(el("div", { class: "stats-head" }, page ? null : el("span", { class: "member-label", text: "Your reading" }),
    el("span", { class: "member-label only-you" }, svgIcon("M4 7.2h8v5.6H4zM5.8 7.2V5.4a2.2 2.2 0 014.4 0v1.8", 12, 1.4), "Only you")), tiles);
  if (loaded && !s.books_read) {
    root.append(el("p", { class: "stat-note", text: "Books your clubs finish while you're a member add up here." }));
  }
  const f = loaded ? s.favourite : null;
  if (f) {
    root.append(el("button", { class: "stat-top", type: "button", "data-key": "stat-top", "aria-haspopup": "dialog",
        "aria-label": `Top rated: ${f.title}. Open the book.`, onclick: () => openFavourite(f) },
      bookCover(f, "cover cover-stat"),
      el("div", { class: "stat-top-text" },
        el("span", { class: "stat-l", text: "Top rated" }),
        el("span", { class: "stat-top-title", text: f.title }),
        f.author ? el("span", { class: "stat-sub", text: f.author }) : null,
        el("span", { class: "stat-top-score" }, starGlyph(),
          el("span", { text: `${scoreText(Number(f.score))} · ${f.club}` }))),
      chevronIcon()));
  }
  if (loaded && s.clubs.length > 1) {
    root.append(el("span", { class: "stat-l stat-clubs-head", text: "Books read, by club" }));
    root.append(el("ul", { class: "stat-clubs", "aria-label": "Books read by club" },
      ...s.clubs.map((c) => el("li", {}, el("span", { class: "stat-club-name", text: c.name }), el("span", { class: "stat-club-n", text: num(c.books) })))));
  }
  if (fadeIn && !reduceMotion.matches) root.animate({ opacity: [0.35, 1] }, { duration: 220, easing: "ease-out" });
  return root;
}

// Your top rated book opens as a card. The stats carry only the cover and the names, so the rest
// of the book (pages, description, links) is read from its club's shelf and fills in a moment later.
async function openFavourite(f) {
  openBookCard({ title: f.title, author: f.author, cover_url: f.cover_url });
  if (!f.id) return; // the database hasn't got the newer my_reading_stats yet
  const { data } = await db.from("books").select("id,title,author,pages,description,cover_url,link,hc_url").eq("id", f.id).maybeSingle();
  if (data && state.cardBook?.title === f.title && sheet.open) { state.cardBook = data; renderSheet(); }
}

// Delete my account lives behind the ⋯ in Profile's corner, since nobody needs it often. Choosing it opens
// this panel above Log out: it says what goes, asks for the PIN, then removes everything.
async function startDelete() {
  setProfileMenu(false);
  deleteOpen = true;
  deleteInfo = null;
  renderAccount();
  byId("club-body").querySelector(".leave-field")?.scrollIntoView({ block: "nearest", behavior: reduceMotion.matches ? "auto" : "smooth" });
  const { data } = await db.rpc("leave_info");
  deleteInfo = data?.ok ? data : { blocking: [], solo: [] };
  if (deleteOpen) renderAccount();
}

function deleteSection() {
  const msg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  if (!deleteOpen) return null;
  const cancel = el("button", { class: "btn btn-quiet", type: "button", onclick: () => { deleteOpen = false; renderAccount(); } }, "Cancel");
  if (!deleteInfo) return el("div", { class: "member-field leave-field" }, el("p", { class: "join-msg", text: "Checking…" }));
  if (deleteInfo.blocking.length) {
    return el("div", { class: "member-field leave-field" },
      el("p", { class: "join-msg danger-text", text: `You're the only organiser of ${deleteInfo.blocking.join(", ")}, and others are in ${deleteInfo.blocking.length === 1 ? "it" : "them"}. Make someone else an organiser (under Members) first.` }),
      el("div", { class: "pin-request-actions" }, cancel));
  }
  const pin = el("input", { id: "delete-pin", inputmode: "numeric", pattern: "[0-9]*", maxlength: "4", autocomplete: "off", placeholder: "Your PIN", "aria-label": "Your PIN", class: "pin-input" });
  pin.addEventListener("input", () => { pin.value = pin.value.replace(/\D/g, "").slice(0, 4); });
  const go = el("button", { class: "btn danger-fill", type: "button", "data-key": "delete-go" }, "Delete everything");
  go.addEventListener("click", async () => {
    if (!/^\d{4}$/.test(pin.value)) { say(msg, "Enter your 4-digit PIN.", true); flagField(pin); return; }
    go.disabled = true;
    const { data: chk } = await db.rpc("delete_check", { p_pin: pin.value });
    if (!chk?.ok) {
      go.disabled = false;
      say(msg, chk?.error === "WRONG_PIN" ? "That's not your PIN." : chk?.error === "LOCKED" ? lockedText(chk.minutes)
        : chk?.error === "IS_ADMIN" ? "The admin account can't be deleted here." : "Couldn't check. Try again.", true);
      if (chk?.error === "WRONG_PIN" || chk?.error === "LOCKED") flagField(pin);
      return;
    }
    if (chk.blocking.length) { deleteInfo = chk; renderAccount(); return; }
    for (const c of chk.solo) await removeClubPhotos(c.id);
    try { await db.storage.from("profile-photos").remove([photoPath()]); } catch { /* no photo, or no such bucket yet */ }
    await removeFeedbackShots();
    const { data, error } = await db.rpc("delete_account", { p_pin: pin.value });
    if (error || !data?.ok) { go.disabled = false; say(msg, "Couldn't delete the account. Try again.", true); return; }
    try { await db.auth.signOut({ scope: "local" }); } catch { /* the sign-in is gone already */ }
    forgetLastSeen();
    location.replace(location.pathname);
  });
  const solo = deleteInfo.solo.map((c) => c.name);
  return el("div", { class: "member-field leave-field danger-panel settle-in" },
    el("p", { class: "join-msg danger-text", text: "This deletes your account, and your top 3, ratings and quotes in every club. Books you suggested stay. Your name in History becomes \"Former member\". It can't be undone." }),
    solo.length ? el("p", { class: "join-msg danger-text", text: `${solo.join(", ")} will be deleted too, because you're the only member.` }) : null,
    pin, msg,
    el("div", { class: "pin-request-actions" }, cancel, go));
}

/* Your photo and colour. Colour saves the moment you tap it; a photo is cut to
   a square from its middle, shrunk to 256 px and saved as a small JPEG
   (about 30 KB, 256 KB at the very most: the bucket says no to more). Each
   account has one file, replaced in place, so nobody holds more than one. */

const PHOTO_PX = 256;
const PHOTO_MAX_BYTES = 200 * 1024;
const PHOTO_MAX_PICKED = 15 * 1024 * 1024;
const photoPath = () => `${state.account}/avatar.jpg`;
let profilePreview = null; // the photo just picked, shown until it's the saved one
let profileBusy = false;
let avatarSaving = Promise.resolve();

function clearProfilePreview() {
  if (profilePreview) URL.revokeObjectURL(profilePreview);
  profilePreview = null;
}

// Saves whatever the profile holds when its turn comes, one save at a time, so a
// colour tapped during an upload can't undo the photo (or the other way round).
function saveAvatar() {
  const run = () => db.rpc("set_avatar", { p_colour: state.profile.colour, p_photo_url: state.profile.photo });
  const next = avatarSaving.then(run, run);
  avatarSaving = next.catch(() => {});
  return next;
}
const saved = ({ data, error }) => !error && data?.ok;
const photoMsg = () => byId("club-body")?.querySelector(".profile-photo-msg");

function paintProfileHero() {
  const hero = byId("club-body")?.querySelector(".profile-hero");
  if (!hero || clubTab !== "profile") return;
  const who = { ...accountPerson(), photo: profilePreview || state.profile.photo };
  const has = !!who.photo;
  const pick = () => pickProfilePhoto();
  hero.replaceChildren(...[
    el("button", { class: "profile-avatar" + (profileBusy ? " is-busy" : ""), type: "button", "data-key": "profile-photo",
      "aria-label": has ? "Change photo" : "Add photo", "aria-busy": String(profileBusy), onclick: pick },
      personAvatar(who, "avatar-xl"),
      el("span", { class: "profile-avatar-ring", "aria-hidden": "true" }),
      el("span", { class: "profile-cam", "aria-hidden": "true" }, svgIcon("M2.5 5.5a1 1 0 011-1h1.2l.8-1.3h5l.8 1.3h1.2a1 1 0 011 1v6.2a1 1 0 01-1 1h-9a1 1 0 01-1-1zM8 10.8a2.1 2.1 0 100-4.2 2.1 2.1 0 000 4.2z", 16, 1.4))),
    has ? el("div", { class: "profile-photo-actions" },
      el("button", { class: "btn btn-sm btn-quiet", type: "button", "data-key": "profile-photo-remove", disabled: profileBusy, onclick: removeProfilePhoto }, "Remove photo")) : null,
    el("p", { class: "join-msg profile-msg profile-photo-msg", "aria-live": "polite" })].filter(Boolean));
}

async function pickProfileColour(colour) {
  const before = state.profile.colour;
  if (colour === (state.profile.colour ?? personColour(accountPerson()))) return;
  state.profile = { ...state.profile, colour };
  paintProfileHero();
  paintAccount();
  const res = await saveAvatar();
  if (saved(res)) return;
  // Not saved: go back to the colour you had, unless you've tapped another since.
  if (state.profile.colour === colour) {
    state.profile = { ...state.profile, colour: before };
    paintProfileHero();
    paintAccount();
    const now = state.profile.colour === "none" ? null : personColour(accountPerson());
    byId("club-body")?.querySelectorAll(".swatches .swatch").forEach((b) =>
      b.setAttribute("aria-checked", String(b.classList.contains("swatch-none") ? now == null : b.style.getPropertyValue("--club").trim() === now)));
  }
  const msg = photoMsg();
  if (msg) say(msg, "Couldn't save the colour. Try again.", true);
}

function pickProfilePhoto() {
  if (profileBusy) return;
  const input = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp" });
  input.addEventListener("change", () => { if (input.files?.[0]) changeProfilePhoto(input.files[0]); });
  input.click();
}

async function squarePhoto(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const out = Math.min(PHOTO_PX, side);
    const canvas = el("canvas", { width: String(out), height: String(out) });
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; // a see-through PNG becomes white, not black
    ctx.fillRect(0, 0, out, out);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, out, out);
    for (const q of [0.85, 0.7, 0.5]) {
      const blob = await new Promise((ok) => canvas.toBlob(ok, "image/jpeg", q));
      if (blob && blob.size <= PHOTO_MAX_BYTES) return blob;
    }
    throw new Error("too big");
  } finally { bitmap.close?.(); }
}

async function changeProfilePhoto(file) {
  const flash = (text) => { const m = photoMsg(); if (m) say(m, text, true); };
  if (file.size > PHOTO_MAX_PICKED) { flash("That photo is too big. Try one under 15 MB."); return; }
  profileBusy = true;
  let blob;
  try { blob = await squarePhoto(file); }
  catch { profileBusy = false; flash("That file isn't a photo we can open."); return; }
  clearProfilePreview();
  profilePreview = URL.createObjectURL(blob);
  const m = photoMsg();
  if (m) say(m, "");
  paintProfileHero();
  const before = state.profile;
  try {
    const bucket = db.storage.from("profile-photos");
    const { error } = await bucket.upload(photoPath(), blob, { contentType: "image/jpeg", upsert: true });
    if (error) throw error;
    // A new ?v= each time, so nobody keeps seeing the old photo from a cache.
    const photo = `${bucket.getPublicUrl(photoPath()).data.publicUrl}?v=${Date.now()}`;
    state.profile = { ...state.profile, photo };
    if (!saved(await saveAvatar())) throw new Error("not saved");
    new Image().src = photo; // warm, so the profile button shows it at once
    paintAccount();
  } catch {
    state.profile = before;
    clearProfilePreview();
    flash("Couldn't save the photo. Try again.");
  }
  profileBusy = false;
  paintProfileHero();
}

async function removeProfilePhoto() {
  const before = state.profile;
  state.profile = { ...before, photo: null };
  clearProfilePreview();
  paintProfileHero();
  paintAccount();
  if (!saved(await saveAvatar())) {
    state.profile = { ...state.profile, photo: before.photo };
    paintProfileHero();
    paintAccount();
    const m = photoMsg();
    if (m) say(m, "Couldn't remove the photo. Try again.", true);
    return;
  }
  db.storage.from("profile-photos").remove([photoPath()]); // the file goes too; nothing waits on it
}

// Your name opens your Profile.
byId("account-btn").addEventListener("click", () => {
  if (state.account) openClub();
});

async function logOut() {
  const { error } = await db.rpc("forget_device");
  if (error) { toast("Couldn't log out. Try again."); return; }
  forget();
  forgetLastSeen();
  clubSheet.close();
  state.account = null;
  state.username = undefined;
  state.stats = undefined;
  state.isAdmin = undefined;
  deleteOpen = false;
  profileEdit = false;
  state.adminUntil = 0;
  state.pinChecked = false;
  state.profile = { colour: null, photo: null };
  state.profileExtra = undefined;
  state.tbr = null;
  tbrIds = "";
  state.readList = null;
  readIds = "";
  state.clubs = [];
  goHome();
  toast("Logged out");
}

/* Admin: the service owner's own screen. It asks for the PIN again and then stays open for
   15 minutes; the database checks that too, so this screen is only a view. It never shows PINs,
   picks or ratings. A new PIN is shown once and the person has to replace it when they sign in. */
const ADMIN_OPEN_MS = 14 * 60 * 1000;
let adminRequests = [];
let adminReports = { reports: [], suspended: [] }; // open reports by club, and the clubs that are suspended
let adminFeedback = null; // { open: [...], done, urls }: notes people sent, with signed links to their screenshots; null until the SQL has run
let adminFound = null; // { username, created_at, clubs } for the account just looked up
let adminTemp = null;  // { username, pin }: a reset PIN, shown once
const dayShort = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

// Links to the screenshots in the private bucket, good for 15 minutes (as long as the Admin screen stays open).
async function signFeedbackShots(notes) {
  const paths = notes.flatMap((n) => n.screenshots || []);
  if (!paths.length) return {};
  const { data } = await db.storage.from("feedback-screenshots").createSignedUrls(paths, 15 * 60);
  return Object.fromEntries((data || []).filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl]));
}

// One note someone sent, with its screenshots, the details the app attached and a button to mark it done.
function feedbackCard(n, urls, reload, msgNode) {
  const kindLabel = Object.fromEntries(FB_KINDS.map(([k, l]) => [k, l]))[n.kind] || n.kind;
  const ctx = n.context || {};
  const ua = ctx.ua || "";
  const os = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "";
  const details = [ctx.from && `from ${ctx.from}`, ctx.club && `club ${ctx.club}`, [browser, os].filter(Boolean).join(" on "), ctx.viewport, ctx.standalone && "installed app", ctx.theme, ctx.lang, ctx.app && `v${ctx.app}`].filter(Boolean).join(" · ");
  const done = async () => {
    const paths = n.screenshots || [];
    if (paths.length) {
      const { error } = await db.storage.from("feedback-screenshots").remove(paths);
      if (error) { say(msgNode, "Couldn't remove the screenshots. Try again.", true); return; }
    }
    const { data } = await adminCall("admin_resolve_feedback", { p_id: n.id });
    if (!data?.ok) { say(msgNode, "Couldn't mark that done. Try again.", true); return; }
    await reload();
  };
  return el("li", { class: "admin-card fb-card" },
    el("div", { class: "fb-card-head" },
      el("span", { class: `fb-tag fb-tag-${n.kind}`, text: kindLabel }),
      el("span", { class: "admin-sub", text: `${n.username} · ${dayShort.format(new Date(n.at))}` })),
    el("p", { class: "admin-note fb-card-note", text: n.note }),
    (n.screenshots || []).length
      ? el("div", { class: "fb-card-shots" }, ...n.screenshots.map((p, i) => urls[p]
          ? el("a", { class: "fb-card-shot", href: urls[p], target: "_blank", rel: "noopener noreferrer", "aria-label": `Open screenshot ${i + 1}` }, el("img", { src: urls[p], alt: `Screenshot ${i + 1}`, loading: "lazy" }))
          : el("span", { class: "fb-card-shot fb-card-gone", text: "Gone" })))
      : null,
    details ? el("span", { class: "admin-sub fb-card-ctx", text: details }) : null,
    el("div", { class: "pin-request-actions" },
      (n.screenshots || []).length
        ? armButton("Done", "Done? Deletes the screenshots", done, `admin-fb-done-${n.id}`)
        : el("button", { class: "btn", type: "button", "data-key": `admin-fb-done-${n.id}`, onclick: done }, "Done")));
}

// Two taps for anything that can't be taken back: the first only asks.
function armButton(label, sure, action, key) {
  const b = el("button", { class: "btn", type: "button", "data-key": key }, label);
  let timer = 0;
  b.addEventListener("click", async () => {
    if (!b.classList.contains("armed")) {
      b.classList.add("armed");
      b.textContent = sure;
      timer = setTimeout(() => { b.classList.remove("armed"); b.textContent = label; }, 4000);
      return;
    }
    clearTimeout(timer);
    b.disabled = true;
    await action();
    b.disabled = false;
  });
  return b;
}

async function adminCall(name, args) {
  const { data, error } = await db.rpc(name, args);
  if (error) {
    if (/NOT_UNLOCKED/.test(error.message || "")) { state.adminUntil = 0; renderAdmin(); }
    return { data: null, error };
  }
  return { data, error: null };
}

async function renderAdmin() {
  if (clubTab !== "admin") return;
  if (Date.now() >= state.adminUntil) { renderAdminLock(); return; }
  if (!adminRequests.loaded) {
    byId("club-body").replaceChildren(el("p", { class: "rank-note club-wait", text: "Loading…" }));
    const [{ data }, { data: rep }, { data: fbk }] = await Promise.all([adminCall("admin_requests"), adminCall("admin_reports"), adminCall("admin_feedback")]);
    if (clubTab !== "admin" || Date.now() >= state.adminUntil) return;
    adminRequests = Object.assign(data || [], { loaded: true });
    adminReports = rep || { reports: [], suspended: [] };
    adminFeedback = fbk ? { ...fbk, urls: await signFeedbackShots(fbk.open) } : null;
  }
  const msg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  const reset = async (username) => {
    const { data } = await adminCall("admin_reset_pin", { p_username: username });
    if (!data?.ok) { say(msg, "Couldn't reset that PIN. Try again.", true); return; }
    adminTemp = { username, pin: data.pin };
    adminRequests = Object.assign(adminRequests.filter((r) => r.username !== username), { loaded: true });
    renderAdmin();
  };
  const find = el("input", { id: "admin-find", maxlength: "20", autocomplete: "off", autocapitalize: "none", spellcheck: "false", placeholder: "username", "aria-label": "Username" });
  find.addEventListener("input", () => { find.value = find.value.toLowerCase().replace(/[^a-z0-9._-]/g, ""); });
  const findBtn = el("button", { class: "btn btn-primary", type: "button", "data-key": "admin-find-go" }, "Find");
  const doFind = async () => {
    if (!find.value) return;
    findBtn.disabled = true;
    const { data } = await adminCall("admin_find", { p_username: find.value });
    findBtn.disabled = false;
    if (!data) { say(msg, "Couldn't look that up. Try again.", true); return; }
    if (!data.ok) { adminFound = null; await renderAdmin(); say(byId("admin-msg"), "No account has that username.", true); return; }
    adminFound = data;
    renderAdmin();
  };
  findBtn.addEventListener("click", doFind);
  find.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doFind(); } });

  const parts = [];
  if (adminTemp) {
    parts.push(el("div", { class: "admin-card admin-temp-card settle-in" },
      el("span", { class: "member-label", text: `New PIN for ${adminTemp.username}` }),
      el("span", { class: "admin-temp", text: adminTemp.pin }),
      el("p", { class: "join-msg profile-note", text: "Shown once. Tell them this PIN. They choose their own when they sign in." }),
      el("button", { class: "btn btn-primary", type: "button", "data-key": "admin-temp-done", onclick: () => { adminTemp = null; renderAdmin(); } }, "Done")));
  }
  parts.push(el("div", { class: "member-field" },
    el("span", { class: "member-label", text: "Asked for a new PIN" }),
    adminRequests.length
      ? el("ul", { class: "admin-list" }, ...adminRequests.map((r) => el("li", { class: "admin-row" },
          el("span", { class: "admin-row-text" }, el("strong", { text: r.username }),
            el("span", { class: "admin-sub", text: `${r.status === "confirmed" ? "An organiser confirmed" : "No organiser can confirm"} · ${dayShort.format(new Date(r.at))}` })),
          armButton("New PIN", "Sure?", () => reset(r.username), `admin-reset-${r.username}`))))
      : el("p", { class: "join-msg profile-note", text: "No one is waiting." })));
  const REASON_LABELS = Object.fromEntries(REPORT_REASONS);
  const reload = () => { adminRequests = []; return renderAdmin(); };
  const suspend = (id, on) => async () => {
    const { data } = await adminCall("admin_suspend_club", { p_club: id, p_suspend: on });
    if (!data?.ok) { say(msg, "Couldn't change that club. Try again.", true); return; }
    await reload();
  };
  parts.push(el("div", { class: "member-field" },
    el("span", { class: "member-label", text: "Reports" }),
    adminReports.reports.length
      ? el("ul", { class: "admin-list" }, ...adminReports.reports.map((r) => el("li", { class: "admin-card" },
          el("strong", { class: "admin-name", text: r.name }),
          el("span", { class: "admin-sub", text: `${r.count} ${r.count === 1 ? "report" : "reports"} · ${r.members} ${r.members === 1 ? "member" : "members"} · latest ${dayShort.format(new Date(r.latest))}${r.suspended ? " · suspended" : ""}` }),
          el("span", { class: "admin-sub", text: Object.entries(r.reasons || {}).map(([k, n]) => `${REASON_LABELS[k] || k} ×${n}`).join(", ") }),
          ...(r.notes || []).map((n) => el("p", { class: "admin-note", text: `“${n}”` })),
          el("div", { class: "pin-request-actions" },
            ...(r.suspended ? [] : [armButton("Suspend club", "Suspend?", suspend(r.id, true), `admin-suspend-${r.id}`)]),
            ...(r.photos ? [armButton("Remove photos", "Remove?", async () => {
              await removeClubPhotos(r.id);
              const { data } = await adminCall("admin_clear_club_photos", { p_club: r.id });
              if (!data?.ok) { say(msg, "Couldn't remove the photos. Try again.", true); return; }
              await reload();
            }, `admin-photos-${r.id}`)] : []),
            el("button", { class: "btn btn-quiet", type: "button", "data-key": `admin-dismiss-${r.id}`, onclick: async () => {
              const { data } = await adminCall("admin_resolve_reports", { p_club: r.id });
              if (!data?.ok) { say(msg, "Couldn't dismiss. Try again.", true); return; }
              await reload();
            } }, "Dismiss")))))
      : el("p", { class: "join-msg profile-note", text: "No open reports." })));
  if (adminFeedback) {
    parts.push(el("div", { class: "member-field" },
      el("span", { class: "member-label", text: adminFeedback.open.length ? `Feedback · ${adminFeedback.open.length} open` : "Feedback" }),
      adminFeedback.open.length
        ? el("ul", { class: "admin-list" }, ...adminFeedback.open.map((n) => feedbackCard(n, adminFeedback.urls, reload, msg)))
        : el("p", { class: "join-msg profile-note", text: adminFeedback.done ? `Nothing waiting. ${adminFeedback.done} handled so far.` : "No feedback yet." })));
  }
  if (adminReports.suspended.length) {
    parts.push(el("div", { class: "member-field" },
      el("span", { class: "member-label", text: "Suspended clubs" }),
      el("ul", { class: "admin-list" }, ...adminReports.suspended.map((c) => el("li", { class: "admin-row" },
        el("span", { class: "admin-row-text" }, el("strong", { text: c.name }),
          el("span", { class: "admin-sub", text: `Since ${dayShort.format(new Date(c.at))}` })),
        armButton("Restore", "Restore?", suspend(c.id, false), `admin-restore-${c.id}`))))));
  }
  parts.push(el("div", { class: "member-field" },
    el("span", { class: "member-label", text: "Find an account" }),
    el("div", { class: "field-inline" }, find, findBtn),
    el("p", { id: "admin-msg", class: "join-msg profile-msg", "aria-live": "polite" })));
  if (adminFound) {
    const a = adminFound;
    const rename = el("input", { maxlength: "20", autocomplete: "off", autocapitalize: "none", spellcheck: "false", placeholder: "new username", "aria-label": "New username" });
    rename.addEventListener("input", () => { rename.value = rename.value.toLowerCase().replace(/[^a-z0-9._-]/g, ""); });
    const renameBtn = el("button", { class: "btn", type: "button", "data-key": "admin-rename" }, "Rename");
    const renameMsg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
    renameBtn.addEventListener("click", async () => {
      if (!USERNAME_RE.test(rename.value)) { say(renameMsg, FLOW_ERRORS.BAD_USERNAME, true); return; }
      renameBtn.disabled = true;
      const { data } = await adminCall("admin_rename_username", { p_username: a.username, p_new: rename.value });
      renameBtn.disabled = false;
      if (!data?.ok) { say(renameMsg, data?.error === "USERNAME_TAKEN" ? FLOW_ERRORS.USERNAME_TAKEN : data?.error === "BAD_USERNAME" ? FLOW_ERRORS.BAD_USERNAME : "Couldn't rename. Try again.", true); return; }
      adminFound = { ...a, username: data.username };
      adminRequests = [];
      renderAdmin();
    });
    parts.push(el("div", { class: "admin-card" },
      el("strong", { class: "admin-name", text: a.username }),
      el("span", { class: "admin-sub", text: `Joined ${dayShort.format(new Date(a.created_at))}` }),
      a.clubs.length
        ? el("ul", { class: "admin-list" }, ...a.clubs.map((c) => el("li", { class: "admin-club" },
            el("span", { text: c.club }), el("span", { class: "admin-sub", text: `${c.name} · ${ROLE_NAMES[c.role] || c.role}` }))))
        : el("p", { class: "join-msg profile-note", text: "Not in any club." }),
      el("div", { class: "pin-request-actions" },
        armButton("New PIN", "Sure?", () => reset(a.username), "admin-reset-found"),
        armButton("Delete account", "Delete for good?", async () => {
          const { data } = await adminCall("admin_delete_account", { p_username: a.username });
          if (!data?.ok) { say(msg, data?.error === "IS_ADMIN" ? "The admin account can't be deleted." : "Couldn't delete that account. Try again.", true); return; }
          adminFound = null;
          adminRequests = [];
          await renderAdmin();
          say(byId("admin-msg"), `${a.username} is deleted. If they had a profile photo or feedback screenshots, remove them in Storage (profile-photos, feedback-screenshots) by hand.`);
        }, "admin-delete-found")),
      el("div", { class: "field-inline" }, rename, renameBtn), renameMsg));
  }
  parts.push(msg);
  parts.push(el("div", { class: "club-foot" },
    el("button", { class: "btn btn-quiet", type: "button", "data-key": "admin-lock", onclick: () => { state.adminUntil = 0; adminFound = null; adminTemp = null; adminRequests = []; adminReports = { reports: [], suspended: [] }; adminFeedback = null; renderAdmin(); } }, "Lock")));
  byId("club-body").replaceChildren(...parts);
}

function renderAdminLock() {
  const pin = el("input", { id: "admin-pin", inputmode: "numeric", pattern: "[0-9]*", maxlength: "4", autocomplete: "off", placeholder: "••••", "aria-label": "Your PIN", class: "pin-input" });
  pin.addEventListener("input", () => { pin.value = pin.value.replace(/\D/g, "").slice(0, 4); });
  const msg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  const go = el("button", { class: "btn btn-primary", type: "button", "data-key": "admin-open" }, "Open");
  const open = async () => {
    if (!/^\d{4}$/.test(pin.value)) { say(msg, "Your PIN has 4 digits.", true); return; }
    go.disabled = true;
    const { data, error } = await db.rpc("admin_unlock", { p_pin: pin.value });
    go.disabled = false;
    if (error || !data?.ok) {
      say(msg, data?.error === "WRONG_PIN" ? "That's not your PIN." : data?.error === "LOCKED" ? lockedText(data.minutes) : "Couldn't open Admin.", true);
      return;
    }
    state.adminUntil = Date.now() + ADMIN_OPEN_MS;
    adminRequests = [];
    renderAdmin();
  };
  go.addEventListener("click", open);
  pin.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); open(); } });
  byId("club-body").replaceChildren(el("div", { class: "member-field" },
    el("span", { class: "member-label", text: "Enter your PIN to open Admin" }),
    el("div", { class: "field-inline" }, pin, go), msg));
  pin.focus({ preventScroll: true });
}

/* A temporary PIN has to be replaced before anything else. The only ways out are a new PIN or logging out. */
const forcePinEl = byId("force-pin");
function openForcedPin() {
  if (forcePinEl.open) return;
  byId("force-pin-new").value = "";
  byId("force-pin-msg").textContent = "";
  forcePinEl.showModal();
  byId("force-pin-new").focus();
}
byId("force-pin-new").addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 4); });
forcePinEl.addEventListener("cancel", (e) => e.preventDefault());
byId("force-pin-out").addEventListener("click", () => { forcePinEl.close(); logOut(); });
// Signing in with the temporary PIN already proved who this is, so only the new PIN is asked for.
byId("force-pin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const next = byId("force-pin-new").value;
  const msg = byId("force-pin-msg");
  if (!/^\d{4}$/.test(next)) { say(msg, "The PIN needs exactly 4 digits.", true); flagField("force-pin-new"); return; }
  byId("force-pin-ok").disabled = true;
  const { data, error } = await db.rpc("set_new_pin", { p_new: next });
  byId("force-pin-ok").disabled = false;
  // Already replaced (another tab, or an earlier try that went through): nothing left to ask.
  if (!error && data?.error === "NOT_REQUIRED") { forcePinEl.close(); return; }
  if (error || !data?.ok) {
    say(msg, data?.error === "LOCKED" ? lockedText(data.minutes)
      : data?.error === "RATE_LIMITED" ? FLOW_ERRORS.RATE_LIMITED
      : data?.error === "SAME_PIN" ? "Pick a PIN that's different from the temporary one." : "Couldn't save. Try again.", true);
    if (data?.error === "LOCKED" || data?.error === "SAME_PIN") flagField("force-pin-new");
    return;
  }
  forcePinEl.close();
  toast("New PIN saved");
});

/* Change PIN: a floating screen over Settings. It asks for the current PIN and the new one. */
const changePinEl = byId("change-pin");
let changePinFrom = null;
function openChangePin(from) {
  if (changePinEl.open) return;
  changePinFrom = from || null;
  byId("change-pin-old").value = "";
  byId("change-pin-new").value = "";
  byId("change-pin-msg").textContent = "";
  changePinEl.showModal();
  byId("change-pin-old").focus();
}
for (const id of ["change-pin-old", "change-pin-new"]) byId(id).addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 4); byId("change-pin-msg").textContent = ""; });
byId("change-pin-cancel").addEventListener("click", () => changePinEl.close());
changePinEl.addEventListener("close", () => { if (changePinFrom?.isConnected) changePinFrom.focus({ preventScroll: true }); });
byId("change-pin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const oldPin = byId("change-pin-old"), newPin = byId("change-pin-new"), msg = byId("change-pin-msg"), ok = byId("change-pin-ok");
  if (!/^\d{4}$/.test(oldPin.value)) { say(msg, "Enter your current 4-digit PIN.", true); flagField("change-pin-old"); return; }
  if (!/^\d{4}$/.test(newPin.value)) { say(msg, "The new PIN needs exactly 4 digits.", true); flagField("change-pin-new"); return; }
  ok.disabled = true;
  const { data, error } = await db.rpc("change_pin", { p_old: oldPin.value, p_new: newPin.value });
  ok.disabled = false;
  if (error || !data?.ok) {
    say(msg, data?.error === "WRONG_PIN" ? "That's not your current PIN."
      : data?.error === "LOCKED" ? lockedText(data.minutes) : "Couldn't save. Try again.", true);
    if (data?.error === "WRONG_PIN" || data?.error === "LOCKED") flagField("change-pin-old");
    return;
  }
  changePinEl.close();
  toast("New PIN saved");
});

/* Invite: a link anyone in the club can share. It sits at the top of Members. */

let inviteArmed = false;
let inviteCode = null;
function inviteBlock() {
  if (!inviteCode) return [];
  const url = `${location.origin}${location.pathname}?join=${inviteCode}`;
  const msg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  // Copy and Share are icons inside the link field. Copy turns into a check for a moment.
  let copied = 0;
  const copy = el("button", { class: "field-icon", type: "button", "data-key": "invite-copy", "aria-label": "Copy link", onclick: async () => {
    try {
      await navigator.clipboard.writeText(url);
      copy.replaceChildren(checkIcon());
      copy.setAttribute("aria-label", "Copied");
      clearTimeout(copied);
      copied = setTimeout(() => { copy.replaceChildren(svgIcon(ICONS.copy, 18, 1.5)); copy.setAttribute("aria-label", "Copy link"); }, 1500);
    } catch { say(msg, "Couldn't copy. Select the link and copy it.", true); }
  } }, svgIcon(ICONS.copy, 18, 1.5));
  const share = navigator.share ? el("button", { class: "field-icon", type: "button", "data-key": "invite-share", "aria-label": "Share link", onclick: () => {
    navigator.share({ title: state.club.name, url }).catch(() => {});
  } }, svgIcon(ICONS.share, 18, 1.5)) : null;
  const renew = isOrganiser() ? el("button", { class: "btn btn-quiet btn-sm" + (inviteArmed ? " sheet-remove armed" : ""), type: "button", "data-key": "invite-renew", onclick: async () => {
    if (!inviteArmed) { inviteArmed = true; renderMembers(); return; }
    inviteArmed = false;
    const { data, error: err } = await db.rpc("renew_invite", { p_club: clubId() });
    if (err) { toast("Couldn't make a new link. Try again."); renderMembers(); return; }
    const fresh = await db.rpc("club_invite", { p_club: clubId() });
    if (clubTab !== "members") return;
    inviteCode = fresh.data || inviteCode;
    renderMembers();
    say(byId("club-body").querySelector(".profile-msg"), "New link made. The old one stopped working.");
  } }, inviteArmed ? "The old link stops working. New link?" : "New link") : null;
  return [
    el("div", { class: "member-field" },
      el("label", { class: "member-label", for: "invite-link", text: "Invite link" }),
      el("div", { class: "field-with-icons" },
        el("input", { id: "invite-link", class: "invite-link", readonly: true, value: url, onfocus: (e) => e.target.select() }),
        el("div", { class: "field-icons" }, copy, share)),
      msg),
    el("div", { class: "member-field" },
      el("span", { class: "member-label", text: "Code" }),
      el("div", { class: "invite-code-row" }, el("p", { class: "invite-code", text: inviteCode }), renew)),
  ];
}

/* Club settings, for people who manage the club: a Details pane (name, about, colour, badge, banner) and a Rules pane. One draft, one Save. */

let clubDraft = null;
let settingsPane = "details"; // Club settings has two panes: how the club looks, and its rules
const RULE_KEYS = ["max_suggestions", "show_suggester", "show_top3", "top_n", "is_public", "description", "pages_min", "pages_max"];
const RULE_DEFAULTS = { max_suggestions: 1, show_suggester: false, show_top3: false, top_n: 3, is_public: false, description: "", pages_min: null, pages_max: null };
// The target page count in the draft: a number, null when empty, NaN when it isn't a page count (1 to 20,000).
const pagesRangeBad = (d) => Number.isNaN(d.pages_min) || Number.isNaN(d.pages_max) || (d.pages_min != null && d.pages_max != null && d.pages_min > d.pages_max);
const SETTING_KEYS = ["name", "colour", "badge", "symbol", "badge_url", "banner", "banner_url", ...RULE_KEYS];
const savedSetting = (k) => state.club[k] ?? RULE_DEFAULTS[k] ?? null;
const settingsOpen = () => clubSheet.open && (clubTab === "settings" || clubTab === "crop");
const settingsChanged = () => !!clubDraft && clubDraft.id === state.club?.id && SETTING_KEYS.some((k) => (clubDraft[k] ?? null) !== savedSetting(k));
let saveSettings = async () => false; // set by renderSettings: saves the draft, true when it worked

// Leaving Club settings with changes that aren't saved: ask first. Save and Discard
// both carry on to where you were going; Keep editing stays.
const unsavedEl = byId("unsaved");
function askUnsaved(proceed) {
  if (unsavedEl.open) return;
  const ok = byId("unsaved-save");
  ok.disabled = !clubDraft?.name.trim();
  byId("unsaved-text").textContent = ok.disabled ? "The club needs a name before it can be saved." : "You changed the club's settings but haven't saved them yet.";
  unsavedEl.returnValue = "keep";
  unsavedEl.showModal();
  unsavedEl.addEventListener("close", () => {
    if (unsavedEl.returnValue === "discard") {
      // Photos uploaded for this draft and never kept go too.
      if (clubDraft?.uploaded.length) db.storage.from("club-photos").remove(clubDraft.uploaded);
      clubDraft = null;
    }
    if (unsavedEl.returnValue !== "keep") proceed();
  }, { once: true });
}
byId("unsaved-save").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  const saved = await saveSettings();
  btn.disabled = false;
  unsavedEl.returnValue = saved ? "saved" : "keep";
  unsavedEl.close();
});

const clubPhotoPath = (url) => (isPhotoUrl(url) ? decodeURIComponent(url.split("/club-photos/")[1].split("?")[0]) : null);
function renderSettings() {
  const c = state.club;
  if (!clubDraft || clubDraft.id !== c.id) clubDraft = { id: c.id, name: c.name, colour: hasColour(c) ? c.colour : null, badge: c.badge, symbol: c.symbol, badge_url: c.badge_url, banner: c.banner, banner_url: c.banner_url,
    ...Object.fromEntries(RULE_KEYS.map((k) => [k, savedSetting(k)])), uploaded: [] };
  const d = clubDraft;
  const preview = el("div", { class: "settings-preview" });
  const paint = () => preview.replaceChildren(clubTile({ ...c, ...d, covers: c.covers }));
  paint();
  const msg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  const save = el("button", { class: "btn btn-primary", type: "button", "data-key": "settings-save" }, "Save");
  // Save floats at the bottom right once there is something to save, and rests invisible until then.
  const foot = el("div", { class: "settings-foot is-floating" }, msg, save);
  const sync = () => {
    paint();
    const dirty = settingsChanged();
    save.disabled = !dirty || !d.name.trim() || pagesRangeBad(d);
    save.classList.toggle("is-idle", !dirty);
    foot.classList.toggle("has-changes", dirty);
    msg.textContent = "";
  };

  const nameField = el("input", { id: "settings-name", maxlength: "40", autocomplete: "off", value: d.name });
  nameField.addEventListener("input", () => { d.name = nameField.value; sync(); });

  const seg = (key, options) => el("div", { class: "seg", role: "group" }, ...options.map(([v, label]) =>
    el("button", { type: "button", "aria-pressed": String(d[key] === v), "data-key": `${key}-${v}`, onclick: () => {
      if (v === "photo" && !d[`${key}_url`]) { pickPhoto(key); return; }
      d[key] = v; renderSettings();
    } }, label)));

  const symbols = symbolPicker(d.symbol, d.colour, (s) => { d.symbol = s; d.badge = "symbol"; sync(); });
  // The photo tab shows the photo in use, with what you can do about it beside it.
  // Edit frames the stored photo again, Replace picks a new file, and Remove
  // falls back to the other tab (Symbol, Covers); the file itself goes when you save.
  const photoPanel = (key) => {
    const url = d[`${key}_url`];
    const fallback = key === "badge" ? "symbol" : "covers";
    const act = (name, icon, label, onclick, cls = "") =>
      el("button", { class: `btn photo-action ${cls}`.trim(), type: "button", "data-key": `${key}-${name}`, "aria-label": `${label} ${key} photo`, onclick }, svgIcon(icon, 16, 1.5), el("span", { text: label }));
    const edit = async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error("fetch");
        const blob = await res.blob();
        openCrop(key, blob, await createImageBitmap(blob));
      } catch {
        btn.disabled = false;
        say(msg, "Couldn't open the photo. Try again.", true);
      }
    };
    const remove = () => {
      d[`${key}_url`] = null; d[key] = fallback; renderSettings();
      byId("club-body").querySelector(`[data-key="${key}-${fallback}"]`)?.focus({ preventScroll: true });
    };
    if (!url) return el("div", { class: `photo-current is-${key}` }, el("div", { class: "photo-actions" }, act("upload", PHOTO_ICONS.photo, "Choose a photo", () => pickPhoto(key))));
    return el("div", { class: `photo-current is-${key}` },
      el("span", { class: "photo-thumb" }, el("img", { src: url, alt: `Current ${key} photo`, decoding: "async" })),
      el("div", { class: "photo-actions" },
        act("edit", ICONS.pen, "Edit", edit),
        act("replace", PHOTO_ICONS.photo, "Replace", () => pickPhoto(key)),
        act("remove", PHOTO_ICONS.trash, "Remove", remove, "sheet-remove")));
  };

  save.disabled = true;
  saveSettings = async () => {
    if (!d.name.trim()) return false;
    if (pagesRangeBad(d)) return false;
    save.disabled = true;
    const { data, error } = await db.rpc("update_club", { p_club: c.id, p_name: d.name, p_colour: d.colour, p_badge: d.badge,
      p_symbol: d.symbol, p_badge_url: d.badge_url || null, p_banner: d.banner, p_banner_url: d.banner_url || null,
      p_max_suggestions: d.max_suggestions, p_show_suggester: d.show_suggester, p_show_top3: d.show_top3, p_top_n: d.top_n, p_public: d.is_public, p_description: d.description.trim() });
    let pagesSaved = !error && data?.ok && (d.pages_min ?? null) === (c.pages_min ?? null) && (d.pages_max ?? null) === (c.pages_max ?? null);
    if (!error && data?.ok && !pagesSaved) {
      const { data: pd, error: pe } = await db.rpc("set_club_pages", { p_club: c.id, p_min: d.pages_min ?? null, p_max: d.pages_max ?? null });
      pagesSaved = !pe && !!pd?.ok;
    }
    if (error || !data?.ok || !pagesSaved) {
      save.disabled = false;
      say(msg, data?.error === "BAD_NAME" ? "Club names can be up to 40 characters."
        : data?.error === "BAD_DESCRIPTION" ? "The description can be up to 300 characters."
        : "Couldn't save. Try again.", true);
      return false;
    }
    // Photos no longer in use (replaced, removed, or uploaded and never kept) leave storage; nothing waits on it.
    const kept = [d.badge_url, d.banner_url].map(clubPhotoPath);
    const stale = [...new Set([c.badge_url, c.banner_url].map(clubPhotoPath).concat(d.uploaded))].filter((x) => x && !kept.includes(x));
    if (stale.length) db.storage.from("club-photos").remove(stale);
    d.uploaded = [];
    d.description = d.description.trim();
    Object.assign(state.club, { name: d.name.trim(), colour: d.colour, badge: d.badge, symbol: d.symbol, badge_url: d.badge_url, banner: d.banner, banner_url: d.banner_url },
      Object.fromEntries(RULE_KEYS.map((k) => [k, d[k]])));
    renderClubHead();
    scheduleReload(); // the cards and bar follow the new settings
    setClubTab(clubTab === "crop" ? "settings" : clubTab);
    say(msg, "Saved");
    foot.classList.remove("has-changes");
    save.classList.add("is-idle");
    loadClubs().catch(() => {});
    return true;
  };
  save.addEventListener("click", () => { saveSettings(); });

  const about = el("textarea", { id: "settings-about", maxlength: "300", rows: "3", autocomplete: "off",
    placeholder: "What you read, how you meet, who it's for" });
  about.value = d.description; // a textarea's text is set as a property, not an attribute
  about.addEventListener("input", () => { d.description = about.value; sync(); });

  const detailsOnly = settingsPane === "details";
  const panes = el("div", { class: "pane-tabs", role: "tablist" }, ...[["details", "Details"], ["rules", "Rules"]].map(([v, label]) =>
    el("button", { type: "button", role: "tab", "aria-selected": String(settingsPane === v), "data-key": `pane-${v}`,
      onclick: () => { settingsPane = v; renderSettings(); byId("club-body").querySelector(`[data-key="pane-${v}"]`)?.focus({ preventScroll: true }); } }, label)),
    // History opens its own page, and Back comes here.
    el("button", { type: "button", role: "tab", "aria-selected": "false", "data-key": "pane-history",
      onclick: () => (settingsChanged() ? askUnsaved(() => goTo("history")) : goTo("history")) }, "History"));
  const details = [
    preview,
    el("div", { class: "member-field" }, el("label", { class: "member-label", for: "settings-name", text: "Name" }), nameField),
    el("div", { class: "member-field" }, el("label", { class: "member-label", for: "settings-about", text: "About the club" }), about),
    el("div", { class: "member-field" }, el("span", { class: "member-label", text: "Colour" }),
      colourPicker(d.colour, (col) => { d.colour = col; symbols.querySelectorAll(".symbol-pick").forEach((b) => b.style.setProperty("--club", col || NO_COLOUR)); sync(); }, { none: true })),
    el("div", { class: "member-field" }, el("span", { class: "member-label", text: "Badge" }),
      seg("badge", [["symbol", "Symbol"], ["photo", "Photo"]]),
      d.badge === "photo" ? photoPanel("badge") : symbols),
    el("div", { class: "member-field" }, el("span", { class: "member-label", text: "Banner" }),
      seg("banner", [["covers", "Covers"], ["photo", "Photo"]]),
      d.banner === "photo" ? photoPanel("banner") : null),
  ];
  byId("club-body").replaceChildren(panes, ...(detailsOnly ? details : rulesBlock(d, renderSettings, sync)), foot);
  sync();
}

/* The club's rules, in Club settings: how many suggestions each, who sees names and lists, how many
   places a list has, and whether the club can be found. Each is a row of choices like Symbol/Photo. */

// From and To, both optional: a club can set only an upper limit, or only a lower one. Empty means no target.
function pagesRange(d, sync) {
  const err = el("p", { class: "field-error", role: "alert", hidden: true });
  const box = (key, label, ph) => {
    const input = el("input", { id: `settings-${key}`, type: "text", inputmode: "numeric", autocomplete: "off", maxlength: "5", placeholder: ph,
      value: d[key] == null || Number.isNaN(d[key]) ? "" : String(d[key]) });
    input.addEventListener("input", () => {
      const t = input.value.trim();
      d[key] = t === "" ? null : /^\d{1,5}$/.test(t) && +t >= 1 && +t <= 20000 ? +t : NaN;
      const bad = pagesRangeBad(d);
      err.hidden = !bad;
      err.textContent = Number.isNaN(d.pages_min) || Number.isNaN(d.pages_max) ? "Use a number from 1 to 20,000." : "From can't be higher than To.";
      sync();
    });
    return el("label", {}, el("span", { text: label }), input);
  };
  return el("div", { class: "pages-range" },
    el("div", { class: "pages-range-row" }, box("pages_min", "From", "No minimum"), box("pages_max", "To", "No maximum")), err);
}

function rulesBlock(d, redraw, sync) {
  const choice = (key, options) =>
    el("div", { class: "seg rule-seg", role: "group", style: `--n: ${options.length}` }, ...options.map(([v, label]) =>
      el("button", { type: "button", "aria-pressed": String(d[key] === v), "data-key": `${key}-${v}`,
        onclick: () => {
          d[key] = v;
          redraw();
          byId("club-body").querySelector(`[data-key="${key}-${v}"]`)?.focus({ preventScroll: true });
        } }, label)));
  const field = (label, control) => el("div", { class: "member-field" },
    el("span", { class: "member-label", text: label }), control);
  return [
    el("h3", { class: "settings-heading", text: "Suggestions" }),
    field("Each person suggests", choice("max_suggestions", [1, 2, 3].map((n) => [n, String(n)]))),
    field("Suggester names", choice("show_suggester", [[false, "Hidden"], [true, "Shown"]])),
    el("h3", { class: "settings-heading", text: "Top picks" }),
    field("Each person picks", choice("top_n", [[3, "Top 3"], [5, "Top 5"]])),
    field("Everyone's picks", choice("show_top3", [[false, "Hidden"], [true, "Shown"]])),
    el("h3", { class: "settings-heading", text: "Book length" }),
    field("Target page count", pagesRange(d, sync)),
    el("h3", { class: "settings-heading", text: "Finding the club" }),
    field("Who can find this club", choice("is_public", [[false, "Private"], [true, "Public"]])),
  ];
}

// Choosing a photo opens a second view where it is framed: drag to move it,
// pinch, scroll or slide to zoom. What falls outside the frame is dimmed, so
// you see what will be cut off, and the club tile below shows the result live.
// Only the framed part is made small (a badge is a 512 px square, a banner at
// most 1600 x 640) and uploaded, to the club's own folder.
const CROP_OUT = { badge: { w: 512, h: 512 }, banner: { w: 1600, h: 640 } };
const CROP_MAX_ZOOM = 4;

function pickPhoto(key) {
  const input = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp" });
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    let bitmap;
    try { bitmap = await createImageBitmap(file); }
    catch {
      const msg = byId("club-body").querySelector(".profile-msg");
      if (msg) say(msg, "That file isn't a photo we can open.", true);
      return;
    }
    openCrop(key, file, bitmap);
  });
  input.click();
}

function openCrop(key, file, bitmap) {
  const again = clubTab === "crop";
  crop?.done();
  const url = URL.createObjectURL(file);
  crop = { key, bitmap, url, s: 1, x: 0, y: 0, done: () => { URL.revokeObjectURL(url); bitmap.close?.(); } };
  setClubTab("crop");
  renderCrop();
  if (!again) slideView(1);
  byId("club-back").focus({ preventScroll: true });
}

function leaveCrop(used) {
  crop?.done();
  crop = null;
  setClubTab("settings");
  renderSettings();
  slideView(-1);
  if (used) say(byId("club-body").querySelector(".settings-foot .profile-msg"), "Save to use it.");
}

function renderCrop() {
  const k = crop;
  const { key, bitmap } = k;
  const iw = bitmap.width, ih = bitmap.height;
  const c = state.club;

  const img = el("img", { class: "crop-img", src: k.url, alt: "", draggable: "false", width: String(iw), height: String(ih) });
  const frame = el("div", { class: `crop-frame${key === "badge" ? " is-round" : ""}` },
    el("div", { class: "crop-grid", "aria-hidden": "true" }, el("span"), el("span"), el("span"), el("span")));
  const stage = el("div", { class: `crop-stage crop-${key}`, tabindex: "0", role: "application",
    "aria-label": "Photo. Drag to move it, use + and − to zoom, or the arrow keys to move it." }, img, frame);

  // The club tile with the framed photo drawn in, redrawn as it moves.
  const out = CROP_OUT[key];
  const live = el("canvas", { class: key === "badge" ? "" : "banner-photo", width: String(key === "badge" ? 132 : 600), height: String(key === "badge" ? 132 : 240) });
  const tile = clubTile({ ...c, ...clubDraft, covers: c.covers, banner: key === "banner" ? "covers" : clubDraft.banner, badge: key === "badge" ? "symbol" : clubDraft.badge });
  tile.tabIndex = -1;
  if (key === "banner") {
    const art = tile.querySelector(".banner-art");
    art.querySelector(".banner-rows, .banner-photo")?.remove();
    art.classList.add("is-photo");
    art.prepend(live);
  } else {
    tile.querySelector(".club-badge").replaceChildren(live);
  }
  const preview = el("div", { class: "settings-preview crop-preview" }, tile);

  const zoom = el("input", { class: "crop-zoom", type: "range", min: "0", max: "1000", step: "1", value: "0", "aria-label": "Zoom" });
  const zoomRow = el("div", { class: "crop-zoom-row" },
    el("button", { class: "crop-zoom-btn", type: "button", "aria-label": "Zoom out", "data-key": "crop-out", onclick: () => nudgeZoom(-1) }, svgIcon("M3.5 8h9", 16, 1.6)),
    zoom,
    el("button", { class: "crop-zoom-btn", type: "button", "aria-label": "Zoom in", "data-key": "crop-in", onclick: () => nudgeZoom(1) }, svgIcon("M3.5 8h9M8 3.5v9", 16, 1.6)));

  const msg = el("p", { class: "join-msg profile-msg", "aria-live": "polite" });
  const use = el("button", { class: "btn btn-primary", type: "button", "data-key": "crop-use" }, "Use photo");
  const another = el("button", { class: "btn btn-quiet", type: "button", "data-key": "crop-another", onclick: () => pickPhoto(key) }, "Choose another");

  byId("club-body").replaceChildren(stage, zoomRow, preview, el("div", { class: "settings-foot crop-foot" }, another, msg, use));

  // Geometry: s is the photo's scale, (x, y) its centre from the frame's centre.
  let fw = 0, fh = 0, minS = 1;
  const measure = () => {
    const r = frame.getBoundingClientRect();
    fw = r.width; fh = r.height;
    minS = Math.max(fw / iw, fh / ih);
  };
  const limits = (s) => ({ x: Math.max(0, (iw * s - fw) / 2), y: Math.max(0, (ih * s - fh) / 2) });
  const clampS = (s) => Math.min(minS * CROP_MAX_ZOOM, Math.max(minS, s));
  const clampXY = () => { const l = limits(k.s); k.x = Math.max(-l.x, Math.min(l.x, k.x)); k.y = Math.max(-l.y, Math.min(l.y, k.y)); };
  // Past the edge the photo follows with growing resistance, then settles back.
  const rubber = (v, l) => (Math.abs(v) <= l ? v : Math.sign(v) * (l + (Math.abs(v) - l) * 0.35 / (1 + (Math.abs(v) - l) / 120)));
  let shown = { x: 0, y: 0 };
  let frameReq = 0;
  const paint = (soft = false) => {
    const l = limits(k.s);
    shown = { x: rubber(k.x, l.x), y: rubber(k.y, l.y) };
    img.style.transition = soft && !reduceMotion.matches ? `transform 320ms ${CALM}` : "none";
    img.style.transform = `translate(-50%, -50%) translate(${shown.x}px, ${shown.y}px) scale(${k.s})`;
    zoom.value = String(Math.round(Math.log(k.s / minS) / Math.log(CROP_MAX_ZOOM) * 1000));
    if (!frameReq) frameReq = requestAnimationFrame(() => { frameReq = 0; drawLive(); });
  };
  // The part of the photo inside the frame, in the photo's own pixels.
  const source = () => {
    clampXY();
    return { sx: (iw * k.s / 2 - k.x - fw / 2) / k.s, sy: (ih * k.s / 2 - k.y - fh / 2) / k.s, sw: fw / k.s, sh: fh / k.s };
  };
  const drawLive = () => {
    const l = limits(k.s);
    const x = Math.max(-l.x, Math.min(l.x, shown.x)), y = Math.max(-l.y, Math.min(l.y, shown.y));
    const ctx = live.getContext("2d");
    ctx.drawImage(bitmap, (iw * k.s / 2 - x - fw / 2) / k.s, (ih * k.s / 2 - y - fh / 2) / k.s, fw / k.s, fh / k.s, 0, 0, live.width, live.height);
  };
  // Zoom keeps the point under the finger (or the frame's centre) in place.
  const zoomTo = (s, px = 0, py = 0) => {
    const next = clampS(s);
    const f = next / k.s;
    k.x = px - (px - k.x) * f; k.y = py - (py - k.y) * f;
    k.s = next;
  };
  function nudgeZoom(dir) {
    zoomTo(k.s * (dir > 0 ? 1.25 : 0.8));
    clampXY();
    paint(true);
  }
  zoom.addEventListener("input", () => {
    zoomTo(minS * Math.pow(CROP_MAX_ZOOM, Number(zoom.value) / 1000));
    clampXY();
    paint();
  });

  // Drag with one finger, pinch with two; a third finger is ignored.
  const pointers = new Map();
  let start = null;
  const centreOf = (e) => { const r = frame.getBoundingClientRect(); return { x: e.clientX - r.left - fw / 2, y: e.clientY - r.top - fh / 2 }; };
  const begin = () => {
    const pts = [...pointers.values()];
    if (pts.length === 1) start = { mode: "drag", px: pts[0].x, py: pts[0].y, x: k.x, y: k.y };
    else {
      const [a, b] = pts;
      start = { mode: "pinch", d: Math.hypot(b.x - a.x, b.y - a.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, s: k.s, x: k.x, y: k.y };
    }
  };
  stage.addEventListener("pointerdown", (e) => {
    if (pointers.size >= 2) return;
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, centreOf(e));
    stage.classList.add("is-moving");
    // Clamp before taking over, so a photo still settling doesn't jump.
    clampXY();
    begin();
  });
  stage.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, centreOf(e));
    const pts = [...pointers.values()];
    if (start.mode === "drag") {
      k.x = start.x + pts[0].x - start.px; k.y = start.y + pts[0].y - start.py;
    } else if (pts.length === 2) {
      const [a, b] = pts;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      k.s = start.s; k.x = start.x; k.y = start.y;
      zoomTo(start.s * d / start.d, start.mx, start.my);
      k.x += mx - start.mx; k.y += my - start.my;
    }
    paint();
  });
  const end = (e) => {
    if (!pointers.delete(e.pointerId)) return;
    if (pointers.size) { begin(); return; }
    stage.classList.remove("is-moving");
    clampXY();
    paint(true);
  };
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", end);
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const p = centreOf(e);
    zoomTo(k.s * Math.exp(-e.deltaY * 0.0015), p.x, p.y);
    clampXY();
    paint();
  }, { passive: false });
  stage.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 40 : 10;
    const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) { k.x += moves[e.key][0]; k.y += moves[e.key][1]; }
    else if (e.key === "+" || e.key === "=") zoomTo(k.s * 1.1);
    else if (e.key === "-" || e.key === "_") zoomTo(k.s / 1.1);
    else return;
    e.preventDefault();
    clampXY();
    paint();
  });

  use.addEventListener("click", async () => {
    use.disabled = another.disabled = true;
    say(msg, "Uploading…");
    try {
      const { sx, sy, sw, sh } = source();
      const w = Math.max(1, Math.min(out.w, Math.round(sw)));
      const h = Math.round(w * out.h / out.w);
      const canvas = el("canvas", { width: String(w), height: String(h) });
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, w, h);
      const blob = await new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("no image"))), "image/jpeg", 0.85));
      const path = `${clubId()}/${key}-${Date.now()}.jpg`;
      const { error } = await db.storage.from("club-photos").upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      if (crop !== k) return;
      const { data } = db.storage.from("club-photos").getPublicUrl(path);
      clubDraft.uploaded.push(path);
      clubDraft[`${key}_url`] = data.publicUrl;
      clubDraft[key] = "photo";
      leaveCrop(true);
    } catch {
      if (crop !== k) return;
      use.disabled = another.disabled = false;
      say(msg, "Couldn't upload the photo. Try again.", true);
    }
  });

  // Start with the whole frame filled, centred, and fade the photo in.
  const fit = () => {
    measure();
    k.s = clampS(k.fitted ? k.s : minS);
    k.fitted = true;
    clampXY();
    paint();
  };
  fit();
  const ro = new ResizeObserver(() => { if (crop === k) fit(); });
  ro.observe(stage);
  const done = k.done;
  k.done = () => { ro.disconnect(); done(); };
  img.animate({ opacity: [0, 1] }, { duration: 240, easing: CALM });
}

// People who forgot their PIN and asked: an organiser says whether it's really them.
let pinRequests = [];
async function loadMembers() {
  const [{ data, error }, asked, invite] = await Promise.all([
    db.rpc("list_members", { p_club: clubId() }),
    isOrganiser() ? db.rpc("list_pin_requests", { p_club: clubId() }) : Promise.resolve({ data: [] }),
    db.rpc("club_invite", { p_club: clubId() }),
  ]);
  if (clubTab !== "members") return;
  if (error) { byId("club-body").replaceChildren(el("p", { class: "rank-note", text: "Couldn't load the members." })); return; }
  clubMembers = data || [];
  pinRequests = asked.data || [];
  inviteCode = invite.error ? null : invite.data || null;
  renderMembers();
}

async function decidePinRequest(r, confirm) {
  const { data, error } = await db.rpc("decide_pin_request", { p_club: clubId(), p_request: r.id, p_confirm: confirm });
  if (error) { toast("Couldn't save that. Try again."); return; }
  pinRequests = pinRequests.filter((x) => x.id !== r.id);
  renderMembers();
  toast(!data?.ok ? "That request is already closed"
    : confirm ? `Confirmed. The admin will send ${r.name} a temporary PIN.` : "Declined");
}

function renderMembers() {
  byId("club-body").replaceChildren(...[
    ...inviteBlock(),
    pinRequests.length ? el("div", { class: "pin-requests" },
      el("h3", { class: "rank-pool-title", text: "Forgot their PIN" }),
      ...pinRequests.map((r) => el("div", { class: "pin-request" },
        el("p", { class: "pin-request-text" }, el("strong", { text: r.name }), " asked for a new PIN. Is it really them?"),
        el("div", { class: "pin-request-actions" },
          el("button", { class: "btn btn-quiet", type: "button", "data-key": `pin-no-${r.id}`, onclick: () => decidePinRequest(r, false) }, "Not them"),
          el("button", { class: "btn btn-primary", type: "button", "data-key": `pin-yes-${r.id}`, onclick: () => decidePinRequest(r, true) }, "It's them"))))) : null,
    el("h3", { class: "settings-heading members-heading", text: `Members · ${clubMembers.length}` }),
    membersList()].filter(Boolean));
}

function membersList() {
  return (el("ul", { class: "lb-people club-list" }, ...clubMembers.map((m) =>
    el("li", {},
      el("button", { class: "lb-person club-person", type: "button", "data-key": `member-${m.id}`,
        onclick: () => openPerson(m) },
        personAvatar(m),
        el("span", { class: "lb-main" }, el("span", { class: "slot-title", text: m.me ? `${m.name} (you)` : m.name })),
        m.locked ? el("span", { class: "role-tag locked", text: "Locked" }) : null,
        m.founder ? el("span", { class: "role-tag organiser", text: "Founder" })
          : m.role !== "reader" ? el("span", { class: "role-tag " + m.role, text: ROLE_NAMES[m.role] }) : null,
        chevronIcon(),
      )))));
}

// One member: role, or remove. Changes save as they're made.
const memberEl = byId("member");
let memberOpen = null;
let memberArmed = false;
function openMember(m) {
  memberOpen = m;
  memberArmed = false;
  byId("member-title").textContent = m.name;
  syncMemberRole();
  // The person who started the club can't be demoted or removed by anyone else.
  byId("member-role").inert = !!m.founder;
  byId("member-role").classList.toggle("locked", !!m.founder);
  byId("member-founder").hidden = !m.founder;
  byId("member-founder").textContent = `${m.name} started this club, so only they can step down or leave. Nobody else can change their role or remove them.`;
  byId("member-remove").hidden = !!m.founder;
  byId("member-msg").textContent = "";
  byId("member-msg").classList.remove("error");
  syncMemberRemove();
  memberEl.returnValue = "";
  memberEl.showModal();
  memberEl.querySelector('[aria-pressed="true"]')?.focus();
}
function syncMemberRole() {
  const buttons = [...byId("member-role").querySelectorAll("button")];
  buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.role === memberOpen.role)));
  byId("member-role").style.setProperty("--i", String(Math.max(0, buttons.findIndex((b) => b.dataset.role === memberOpen.role))));
}
function syncMemberRemove() {
  byId("member-remove-text").textContent = memberArmed ? `Remove ${memberOpen?.name}?` : "Remove from club";
  byId("member-remove").classList.toggle("armed", memberArmed);
}
function memberMessage(text, isError = false) {
  say(byId("member-msg"), text, isError);
}
byId("member-role").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-role]");
  if (!btn || !memberOpen || btn.dataset.role === memberOpen.role) return;
  const m = memberOpen;
  const was = m.role;
  m.role = btn.dataset.role;
  syncMemberRole();
  renderMembers();
  const { error } = await db.rpc("set_member_role", { p_club: clubId(), p_member: m.id, p_role: m.role });
  if (error) {
    m.role = was;
    if (memberOpen === m) syncMemberRole();
    renderMembers();
    memberMessage(String(error.message).includes("FOUNDER_PROTECTED") ? `${m.name} started this club, so only they can change that.` : "Couldn't change that. Try again.", true);
    return;
  }
  if (memberOpen === m) memberMessage("");
});
byId("member-remove").addEventListener("click", async () => {
  const m = memberOpen;
  if (!m) return;
  if (!memberArmed) { memberArmed = true; syncMemberRemove(); return; }
  const { error } = await db.rpc("remove_member", { p_club: clubId(), p_member: m.id });
  if (error) {
    memberArmed = false;
    syncMemberRemove();
    memberMessage(String(error.message).includes("FOUNDER_PROTECTED") ? `${m.name} started this club, so only they can leave it.` : "Couldn't remove them. Try again.", true);
    return;
  }
  memberEl.close();
  clubMembers = clubMembers.filter((x) => x.id !== m.id);
  renderMembers();
  scheduleReload();
  toast(`Removed ${m.name}`);
});
memberEl.addEventListener("click", (e) => { if (e.target === memberEl) memberEl.close(); });
memberEl.addEventListener("close", () => {
  memberOpen = null;
  if (clubSheet.open) byId("club-body").querySelector("button")?.focus({ preventScroll: true });
});

// History: newest first, a page at a time, under a heading per day.
async function loadHistory({ more = false } = {}) {
  const from = more ? historyRows.length : 0;
  const { data, error } = await db.from("history")
    .select("id,at,who,action,book,detail")
    .eq("club_id", clubId())
    .order("id", { ascending: false })
    .range(from, from + HISTORY_PAGE - 1);
  if (clubTab !== "history") return;
  if (error) { byId("club-body").replaceChildren(el("p", { class: "rank-note", text: "Couldn't load History." })); return; }
  historyRows = more ? historyRows.concat(data || []) : data || [];
  historyDone = (data || []).length < HISTORY_PAGE;
  renderHistory();
}

const timeOfDay = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayLong = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
function dayLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(today) - start(d)) / 86400000);
  return diff === 0 ? "Today" : diff === 1 ? "Yesterday" : dayLong.format(d);
}

// One line per entry: who, what, and the book or member it was about.
function historyText(r) {
  const d = r.detail || {};
  const book = r.book ? `“${r.book}”` : "a book";
  const role = (x) => (x === "organiser" ? "an organiser" : x === "moderator" ? "a moderator" : "a reader");
  const lines = {
    joined: ["joined"],
    suggested: ["suggested", book],
    edited: ["edited", book, [d.was ? `was “${d.was}”` : null, (d.fields || []).join(", ")].filter(Boolean).join(" · ")],
    removed: ["removed", book],
    restored: ["put back", book],
    started: ["started reading", book],
    finished: ["finished", book],
    brought_back: ["brought back", book, "from the past suggestions"],
    moved_back: ["moved", book, d.to === "reading" ? "back to Reading now" : "back to the suggestions"],
    top3: (d.books || []).length ? ["changed their top picks", null, d.books.map((t, i) => `${i + 1}. ${t}`).join(" · ")] : ["emptied their top picks"],
    rated: ["rated", d.score != null ? `${book} ${scoreText(Number(d.score))}` : book],
    rating_cleared: ["cleared their rating of", book],
    skipped: ["didn't read", book],
    role: ["made", d.member ? `${d.member} ${role(d.to)}` : null],
    renamed: ["renamed themselves", null, d.from ? `was ${d.from}` : null],
    pin_changed: ["changed their PIN"],
    pin_reset: ["reset the PIN for", d.member],
    member_removed: ["removed", d.member],
    left: ["left the club"],
    picks_cleared: ["cleared everyone's top picks"],
    session_planned: ["planned a meeting for", book, meetDetail(d)],
    session_changed: ["changed a meeting for", book, meetDetail(d)],
    session_removed: ["removed a meeting for", book, d.meets_at ? meetDate.format(new Date(d.meets_at)) : null],
  };
  const [verb, object, extra] = lines[r.action] || [r.action.replace(/_/g, " "), r.book ? book : null];
  return { verb, object, extra };
}

function renderHistory() {
  if (!historyRows.length) {
    byId("club-body").replaceChildren(el("p", { class: "rank-note", text: "Nothing yet." }));
    return;
  }
  const out = [];
  let day = null;
  let list = null;
  for (const r of historyRows) {
    const label = dayLabel(r.at);
    if (label !== day) {
      day = label;
      list = el("ol", { class: "history-list" });
      out.push(el("h3", { class: "rank-pool-title", text: label }), list);
    }
    const { verb, object, extra } = historyText(r);
    list.append(el("li", { class: "history-row" + (r.who ? "" : " auto") },
      el("p", { class: "history-what" },
        el("strong", { text: r.who || "Automatic" }), ` ${verb}`, object ? ` ${object}` : null),
      el("time", { class: "history-time", datetime: r.at, text: timeOfDay.format(new Date(r.at)) }),
      extra ? el("p", { class: "history-extra", text: extra }) : null,
    ));
  }
  if (!historyDone) out.push(el("div", { class: "club-foot" },
    el("button", { class: "btn btn-quiet btn-sm", type: "button", "data-key": "history-more",
      onclick: () => loadHistory({ more: true }) }, "Show older")));
  byId("club-body").replaceChildren(...out);
}

/* ---------- our books in numbers ---------- */

// What the club has read together, and how its taste compares with
// Hardcover's readers. Scores only count for books this member has rated,
// the same rule as everywhere else, so the sheet never gives one away.
const statsSheet = bottomSheet(byId("stats"), "stats-grip", "stats-close", () => byId("stats-btn").focus({ preventScroll: true }));

byId("stats-btn").addEventListener("click", () => {
  renderStats({ grow: true });
  statsSheet.show();
});
// A live update redraws it settled, without growing the bars again.
afterRender.push(() => { if (statsSheet.open) renderStats(); });

function statCell(value, label) {
  return el("div", { class: "stats-cell" },
    el("p", { class: "stats-value", text: value }),
    el("p", { class: "stats-label", text: label }));
}

// One bar on the 0–5 scale. Drawn with scaleX, so it never changes layout.
function statsBar(value, cls, index) {
  return el("span", { class: "stats-bar " + cls },
    el("span", { style: `transform: scaleX(${value == null ? 0 : value / 5}); --i: ${index}` }));
}

function renderStats({ grow = false } = {}) {
  const books = finished();
  const pages = books.reduce((sum, b) => sum + (b.pages || 0), 0);
  const scored = books
    .filter((b) => scoresVisible(b.id) && state.scores.has(b.id))
    .map((b) => ({ book: b, score: state.scores.get(b.id).average }));
  const average = scored.length ? scored.reduce((sum, s) => sum + s.score, 0) / scored.length : null;
  // Highest first; a tie keeps the newer book first, as the list is newest first.
  const ranked = [...scored].sort((a, b) => b.score - a.score);
  const best = ranked[0];
  const worst = ranked.length > 1 ? ranked[ranked.length - 1] : null;

  const pick = (label, s) => el("li", { class: "stats-pick" },
    bookCover(s.book, "cover cover-sm"),
    el("span", { class: "lb-main" },
      el("span", { class: "stats-pick-label", text: label }),
      el("span", { class: "slot-title", text: s.book.title })),
    el("span", { class: "stats-pick-score", text: oneDecimal(s.score) }));

  const rows = books.map((b, i) => {
    const club = scoresVisible(b.id) ? state.scores.get(b.id)?.average ?? null : null;
    const other = b.hc_rating ?? null;
    const head = el("div", { class: "stats-row-head" }, el("span", { class: "slot-title", text: b.title }));
    if (!scoresVisible(b.id)) {
      head.append(el("span", { class: "stats-hidden", text: "Rate it to see" }));
      return el("li", { class: "stats-row" }, head);
    }
    return el("li", { class: "stats-row", "aria-label": `${b.title}: group ${club == null ? "no score" : oneDecimal(club)}, other ${other == null ? "no score" : oneDecimal(other)}` },
      head,
      el("div", { class: "stats-pair", "aria-hidden": "true" },
        statsBar(club, "group", i * 2), el("span", { class: "stats-num group", text: club == null ? "–" : oneDecimal(club) }),
        statsBar(other, "other", i * 2 + 1), el("span", { class: "stats-num", text: other == null ? "–" : oneDecimal(other) })));
  });

  byId("stats-body").replaceChildren(
    el("div", { class: "stats-trio" },
      statCell(String(books.length), books.length === 1 ? "book read" : "books read"),
      statCell(pages.toLocaleString("en-US"), "pages"),
      statCell(average == null ? "–" : oneDecimal(average), "group average")),
    best ? el("ul", { class: "stats-picks" },
      pick("Favourite", best),
      worst ? pick("Least favourite", worst) : null) : null,
    el("div", { class: "stats-compare-head" },
      el("h3", { class: "rank-pool-title", text: "Group and Hardcover" }),
      el("span", { class: "stats-key", "aria-hidden": "true" },
        el("span", { class: "stats-swatch group" }), "Group",
        el("span", { class: "stats-swatch other" }), "Hardcover")),
    el("ol", { class: "stats-rows" + (grow ? " grow" : "") }, ...rows),
  );
}

/* ---------- remove / undo ---------- */

let armTimer;
function armDelete(id) {
  state.armedDelete = id;
  render();
  clearTimeout(armTimer);
  armTimer = setTimeout(() => { state.armedDelete = null; render(); }, 4000);
}

async function removeBook(book) {
  clearTimeout(armTimer);
  state.armedDelete = null;
  const before = state.books;
  state.books = state.books.filter((b) => b.id !== book.id);
  render();
  const { error } = await db.from("books").update({ deleted_at: new Date().toISOString() }).eq("id", book.id);
  if (error) {
    state.books = before;
    render();
    toast("Couldn't remove the book. Try again.");
    return;
  }
  toast(`Removed “${book.title}”`, { label: "Undo", run: () => restoreBook(book.id) });
}

async function restoreBook(id) {
  const { error } = await db.from("books").update({ deleted_at: null }).eq("id", id);
  if (error) toast("Couldn't undo. Try again.");
  else scheduleReload();
}

/* ---------- form ---------- */

const form = {
  title: $("f-title"),
  author: $("f-author"),
  pages: $("f-pages"),
  description: $("f-description"),
  pitch: $("f-pitch"),
  hcRating: $("f-hc-rating"),
  hcLink: $("f-hc-link"),
  cover: null,
  lookupSeq: 0,
  // What the last pasted link filled in. A field still holding that value can
  // be replaced by the next link; anything typed by hand is kept.
  filled: { author: null, pages: null, description: null },
  // A cover from a pasted link stays put while the title is edited.
  coverFromLink: false,
  // A cover (and match) that a title search suggested. It belongs to the title
  // that was searched, so it goes as soon as that title is cleared or changed.
  coverFromSearch: false,
  searchedTitle: null,
  // The Goodreads or Hardcover page the book was imported from, saved on the book.
  linkUrl: null,
  // How the book was picked: "match" (Suggest or Enter on an offered book), "link" (imported), or not yet.
  pickedBy: null,
  detailsOpen: false,
  // The Hardcover page a pasted link led to, saved on the book.
  hcUrl: null,
  linkSeq: 0,
  linking: false,
  titleLen: 0,
  // The title and author the last cover search used.
  coverKey: null,
  // The Open Library book a typed-in title matched, until it's used or replaced.
  match: null,
  // From Hardcover (book-extras): the series, the genres and the other covers of the book in the form.
  series: null,
  genres: [],
  covers: [],
  // Which drawn cover (1 to 5) a book with no cover picture uses.
  coverStyle: null,
  extrasSeq: 0,
  // The Hardcover page of the book being edited, before any new pick.
  knownHc: null,
};

/* One field starts a suggestion: type a title and it searches, paste a
   Goodreads or Hardcover link and it imports. The book's other details stay
   folded away until a book is picked, or "Add details manually" opens them. */
let openingTimer;
function setDetails(open, animate = true) {
  form.detailsOpen = open;
  const fields = $("book-fields");
  if (!animate) fields.style.transition = "none";
  $("book-form").classList.toggle("details-closed", !open);
  fields.inert = !open;
  if (!animate) {
    void fields.offsetHeight;
    fields.style.transition = "";
  }
  syncForm();
}

const manualLabel = () => (form.pickedBy ? "Edit details" : "Add details yourself");

// Everything the form shows that depends on what has been typed or picked:
// the cover column, the details toggle, the hint line and the Suggest button.
// On a phone, once the details are open the cover sits beside Author and Pages instead of in a row of its own.
// While a title is still being typed it stays below, where the "Is this the one?" prompt has room.
const phone = matchMedia("(max-width: 560px)");
function placeCover() {
  const pick = $("cover-pick");
  const beside = phone.matches && form.detailsOpen;
  // The form card is off the page whenever the form is closed, so look inside the card, not the document.
  const home = formCard.querySelector(beside ? ".book-fields-inner" : ".form-grid");
  if (pick.parentElement === home) return;
  if (beside) home.prepend(pick); else home.append(pick);
}
phone.addEventListener("change", placeCover);
let wasIdle = true;
function syncForm() {
  placeCover();
  const bookForm = $("book-form");
  const editing = !!state.editingId;
  const title = form.title.value.trim();
  const idle = !editing && !title && !form.detailsOpen;
  // The cover and Suggest settle in once, not each time the board redraws.
  if (wasIdle && !idle) {
    clearTimeout(openingTimer);
    bookForm.classList.add("opening");
    openingTimer = setTimeout(() => bookForm.classList.remove("opening"), 500);
  }
  wasIdle = idle;
  bookForm.classList.toggle("idle", idle);
  // With the details open the field is just the title; the link is for the start.
  $("title-label").textContent = form.detailsOpen || editing ? "Title" : "Title or link";
  const manual = $("manual-entry");
  // Once the details are open there's no reason to go back, so the toggle goes.
  manual.hidden = editing || form.detailsOpen;
  manual.textContent = manualLabel();
  const tooLong = title.length > 200 && !isLinkText(title);
  const errorSpan = $("f-title-error");
  errorSpan.textContent = "Keep it under 200 characters.";
  errorSpan.hidden = !tooLong;
  $("save-form").disabled = !canSuggest();
  // A drawn cover shows the title as it is typed.
  if (form.coverStyle && !form.cover) showCover($("cover-status").textContent);
  else showCoverChoices();
  refreshStatus();
  renderPicked();
}

const isLinkText = (t) => /^https?:\/\//i.test(t);

function parsePages() {
  // "1,200" and "1 200" are fine; "1e3" or "300.5" are not.
  const raw = form.pages.value.replace(/[\s,]/g, "");
  const value = raw === "" ? null : Number(raw);
  const bad = value != null && !(/^\d+$/.test(raw) && value >= 1 && value <= 20000);
  return { value, bad, missing: value == null };
}

// A book needs a title and a page count (the meeting screen shows how far into the
// book each meeting reads). A new suggestion also needs a book picked (a search
// match or an imported link), or manual details that stand on their own.
function canSubmit() {
  const title = form.title.value.trim();
  if (!title || title.length > 200 || isLinkText(title) || form.linking) return false;
  const { bad, missing } = parsePages();
  if (bad || missing) return false;
  if (state.editingId) return true;
  return !!form.pickedBy || form.detailsOpen;
}

// While the search offers a book, pressing Suggest takes it: Suggest never sits dead
// next to a cover that's waiting for an answer.
const matchOffered = () => !!form.match && !form.coverFromLink && !form.pickedBy && !state.editingId;
function canSuggest() {
  if (canSubmit()) return true;
  const title = form.title.value.trim();
  return matchOffered() && !!title && title.length <= 200 && !isLinkText(title) && !form.linking;
}

// The line under the field: what a pasted link is doing, or a quiet hint while it's empty.
let statusText = "";
function setStatus(text) {
  statusText = text;
  refreshStatus();
}
function refreshStatus() {
  const empty = !form.title.value.trim();
  // The link tip is for the start; someone adding details by hand isn't pasting one.
  // A picked or typed book with no page count yet says what's missing, since Suggest stays off.
  const needsPages = !empty && form.detailsOpen && !form.linking && parsePages().missing;
  // A book the club already has is said as soon as it can be told, before Suggest is pressed.
  const dupe = statusText ? null : duplicateOnShelf();
  const status = $("title-status");
  status.textContent = statusText || (dupe ? `“${dupe.title}”${dupe.author ? ` by ${dupe.author}` : ""} is already ${where(dupe)}.` : needsPages ? "Add the page count to continue." : "");
  status.classList.toggle("dupe", !!dupe);
  // Nothing else to say: tell how the book sits against the club's target page count, if it has one.
  const fit = !status.textContent && !state.editingId ? pageNote(parsePages().bad ? null : parsePages().value) : null;
  if (fit) status.replaceChildren(el("span", { class: fit.level ? `pg-${fit.level}` : "", text: fit.pages }), fit.rest);
}

// "116 pages, a bit under your club's 200 to 300." The page count alone carries the colour.
function pageNote(pages) {
  const f = pageFit(pages);
  if (!f) return null;
  const range = pageRangeText();
  const how = f.side === "within" ? "within" : `${f.level === "far" ? "far" : "a bit"} ${f.side}`;
  return { level: f.level, pages: pagesText(pages), rest: `, ${how} your club's ${range}.${f.level === "far" ? " You can still suggest it." : ""}` };
}

// The book on the club's shelf that this form is about to repeat: what is typed, or the
// match the search is offering. Only for a new suggestion (an edit may keep its own title).
function duplicateOnShelf() {
  if (state.editingId) return null;
  const title = form.title.value.trim();
  if (!title || isLinkText(title)) return null;
  const guesses = [{ title, author: form.author.value }];
  if (form.match && !form.pickedBy) guesses.push({ title: form.match.title, author: form.match.author });
  return state.books.find((b) => guesses.some((g) => sameBook(b, g))) || null;
}

function openForm(book = null, { fromScreen = false } = {}) {
  if (!state.canWrite) return;
  state.editingId = book ? book.id : null;
  track(book ? "edit_form_opened" : "suggest_opened", { from_screen: fromScreen });
  syncTbrPick();
  $("form-title").textContent = book ? "Edit book" : "Suggest a book";
  $("save-form").textContent = book ? "Save changes" : "Suggest";
  form.title.value = book?.title || "";
  form.author.value = book?.author || "";
  form.pages.value = book?.pages ? String(book.pages) : "";
  form.description.value = book?.description || "";
  form.pitch.value = book?.pitch || "";
  // A pitch belongs to a suggestion: a book being read or already read has none to write.
  $("pitch-field").hidden = !!book && book.status !== "suggested";
  form.cover = book?.cover_url || null;
  form.coverKey = null;
  form.match = null;
  form.filled = { author: null, pages: null, description: null };
  form.coverFromLink = !!form.cover?.startsWith("https://assets.hardcover.app/");
  form.coverFromSearch = false;
  form.searchedTitle = null;
  form.series = book?.series_name ? { name: book.series_name, position: book.series_position, books: book.series_books } : null;
  form.genres = Array.isArray(book?.genres) ? [...book.genres] : [];
  form.covers = [];
  form.coverStyle = book && !isCoverUrl(book.cover_url) ? book.cover_style ?? null : null;
  form.knownHc = book?.hc_url || null;
  form.extrasSeq++;
  form.linkUrl = book?.link || null;
  form.pickedBy = null;
  form.hcUrl = null;
  form.hcFromMatch = false;
  form.linkSeq++;
  form.linking = false;
  form.titleLen = form.title.value.length;
  // A search or import still on its way from an earlier visit must not land here.
  clearTimeout(lookupTimer);
  clearTimeout(linkTimer);
  form.lookupSeq++;
  setLooking(false);
  statusText = "";
  // A book being edited shows all its details; a new suggestion starts with the one field.
  setDetails(!!book, false);
  // Read books also carry the Hardcover rating, which anyone can correct here.
  const isRead = book?.status === "read";
  const showHc = isRead && scoresVisible(book.id);
  $("hc-fields").hidden = !showHc;
  $("hc-lookup").hidden = !(showHc && isModerator());
  form.hcRating.value = isRead && book.hc_rating != null ? String(Number(book.hc_rating)) : "";
  form.hcLink.value = isRead ? book.hc_url || "" : "";
  $("f-pages-error").hidden = true;
  $("f-hc-error").hidden = true;
  $("f-hc-link-error").hidden = true;
  // From the screen the form is revealed by the screen leaving, so it gets no entrance of its own.
  if (fromScreen) formCard.style.transition = "none";
  state.formOpen = true;
  state.armedDelete = null;
  formCard.hidden = false;
  render();
  if (fromScreen) { void formCard.offsetHeight; formCard.style.transition = ""; }
  showCover("", false, fromScreen);
  if (fromScreen) wasIdle = false;
  syncForm();
  // The other covers Hardcover has for a book being edited.
  if (book) loadExtras();
  formCard.scrollIntoView({ behavior: fromScreen ? "instant" : "smooth", block: "nearest" });
  // Typing a title is the way in. (From the screen, focus waits until the screen has gone.)
  if (!fromScreen) form.title.focus({ preventScroll: true });
}

// The covers the person can choose between for the book in the form: Hardcover's, or for a book with no cover
// picture the five drawn ones (made from its title and author). Empty when there is nothing to choose.
function coverOptions() {
  const title = form.title.value.trim();
  const list = form.covers;
  if (list.length >= 2) return list.map((url) => ({ url }));
  const searching = $("cover-pick").classList.contains("searching");
  const drawn = !isCoverUrl(form.cover) && !list.length && title.length >= 2 && !searching && (state.editingId || form.pickedBy || form.detailsOpen);
  return drawn ? Array.from({ length: COVER_STYLES }, (_, i) => ({ style: i + 1 })) : [];
}
// With something to choose, the cover itself is the button: a small badge on it says so, and a line beside it
// says how many there are.
function showCoverChoices() {
  const options = coverOptions();
  const preview = $("cover-preview");
  $("cover-pick").classList.toggle("choosable", options.length > 0);
  if (options.length) {
    preview.setAttribute("role", "button");
    preview.tabIndex = 0;
    preview.setAttribute("aria-haspopup", "dialog");
    preview.setAttribute("aria-label", "Choose another cover");
  } else {
    for (const a of ["role", "tabindex", "aria-haspopup", "aria-label"]) preview.removeAttribute(a);
  }
  // An empty cover says it can be tapped: the five drawn ones are behind it.
  const blank = preview.querySelector(":scope > span:only-child");
  if (blank && options.length) blank.textContent = "Tap to choose a cover";
  const hint = $("cover-hint");
  hint.hidden = !options.length;
  hint.textContent = options.length ? `Tap the cover to choose another. ${options[0].url ? `${options.length} covers on Hardcover.` : `${options.length} drawn covers.`}` : "";
  renderPicked();
}

/* The picked book. Once a book is picked the title box and its links give way to the book itself: its covers
   side by side (the ones beside the middle one peek out, so it reads as swipeable), then title, author and
   pages, with Edit details for anything the search got wrong. The middle cover is the one that is kept. */
const pickedOn = () => !state.editingId && !!form.pickedBy && !form.detailsOpen && !!form.title.value.trim();
const picked = { key: "", index: 0, frame: 0, timer: 0 };
function renderPicked() {
  const on = pickedOn();
  $("book-form").classList.toggle("picked-book", on);
  $("picked").hidden = !on;
  if (!on) { picked.key = ""; return; }
  const title = form.title.value.trim();
  const author = form.author.value.trim();
  const { value: pages, bad } = parsePages();
  $("picked-title").textContent = title;
  $("picked-sub").textContent = [author, pages && !bad ? `${pages} pages` : null].filter(Boolean).join(" · ");
  const options = coverOptions();
  const items = options.length ? options : [isCoverUrl(form.cover) ? { url: form.cover } : form.coverStyle ? { style: form.coverStyle } : {}];
  const key = JSON.stringify([items, title, author]);
  if (key === picked.key) return;
  picked.key = key;
  picked.items = items;
  const track = $("picked-track");
  track.replaceChildren(...items.map((it, i) => el("div", { class: "pk-slide", role: "group", "aria-roledescription": "slide", "aria-label": `Cover ${i + 1} of ${items.length}` },
    it.url ? el("div", { class: "cover pk-cover has-img" }, el("img", { src: it.url, alt: "", decoding: "async", draggable: "false" }))
      : it.style ? drawnCover({ title, author, cover_style: it.style }, "cover pk-cover")
      : coverNode(null, "No cover", "cover pk-cover"))));
  const dots = $("picked-dots");
  dots.replaceChildren(...(items.length > 1 ? items.map(() => el("i")) : []));
  track.classList.toggle("single", items.length < 2);
  // Start on the cover that is in use; a book with only drawn covers starts on the first and keeps it.
  const at = Math.max(0, items.findIndex((it) => (it.url ? it.url === form.cover : !form.cover && it.style === form.coverStyle)));
  track.style.scrollBehavior = "auto";
  track.scrollLeft = track.children[at].offsetLeft + track.children[at].offsetWidth / 2 - track.clientWidth / 2;
  track.style.scrollBehavior = "";
  markPicked();
  settlePicked();
}
function markPicked() {
  const track = $("picked-track");
  const mid = track.scrollLeft + track.clientWidth / 2;
  let best = 0, gap = Infinity;
  for (const [i, slide] of [...track.children].entries()) {
    const d = Math.abs(slide.offsetLeft + slide.offsetWidth / 2 - mid);
    if (d < gap) { gap = d; best = i; }
  }
  picked.index = best;
  [...track.children].forEach((slide, i) => slide.classList.toggle("on", i === best));
  [...$("picked-dots").children].forEach((dot, i) => dot.classList.toggle("on", i === best));
}
// Whatever cover rests in the middle becomes the book's cover.
function settlePicked() {
  const it = picked.items?.[picked.index];
  if (!it) return;
  if (it.url) { if (form.cover !== it.url) chooseCover(it.url); }
  else if (it.style && (form.cover || form.coverStyle !== it.style)) chooseStyle(it.style);
}
function stepPicked(by) {
  const slide = $("picked-track").children[Math.min(Math.max(picked.index + by, 0), $("picked-track").children.length - 1)];
  slide?.scrollIntoView({ inline: "center", block: "nearest", behavior: reduceMotion.matches ? "instant" : "smooth" });
}
$("picked-track").addEventListener("scroll", () => {
  cancelAnimationFrame(picked.frame);
  picked.frame = requestAnimationFrame(markPicked);
  clearTimeout(picked.timer);
  picked.timer = setTimeout(settlePicked, 140);
}, { passive: true });
$("picked-track").addEventListener("click", (e) => {
  const slide = e.target.closest(".pk-slide");
  if (slide && !slide.classList.contains("on")) slide.scrollIntoView({ inline: "center", block: "nearest", behavior: reduceMotion.matches ? "instant" : "smooth" });
});
$("picked-track").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  e.preventDefault();
  stepPicked(e.key === "ArrowRight" ? 1 : -1);
});
$("picked-edit").addEventListener("click", () => {
  setDetails(true);
  form.author.focus({ preventScroll: true });
});

// The cover viewer: a window with the covers side by side to swipe through; Use this cover keeps the one in the middle.
const viewer = { items: [], index: 0, frame: 0, title: "", author: "", onUse: null, loading: false, session: 0 };
const viewerSlide = (it) => el("div", { class: "cv-slide", role: "group", "aria-roledescription": "slide" },
  it.url
    ? el("div", { class: "cover cv-cover has-img" }, el("img", { src: it.url, alt: "", decoding: "async", draggable: "false" }))
    : drawnCover({ title: viewer.title || "Title", author: viewer.author, cover_style: it.style }, "cover cv-cover"));
const labelViewerSlides = () => [...$("cover-viewer-track").children].forEach((s, i, all) => s.setAttribute("aria-label", `Cover ${i + 1} of ${all.length}`));
// With no options it chooses the cover of the book in the form. A profile favourite passes its own: { items, title,
// author, current, onUse, loading }; loading means more covers are coming (see addViewerCovers). Returns this opening's id.
function openCoverViewer(o = null) {
  const items = o ? o.items : coverOptions();
  if (!items.length && !o?.loading) return 0;
  viewer.title = o ? o.title : form.title.value.trim();
  viewer.author = o ? o.author : form.author.value.trim();
  viewer.items = items;
  viewer.onUse = o ? o.onUse : (it) => (it.url ? chooseCover(it.url) : chooseStyle(it.style));
  viewer.loading = !!o?.loading;
  const at = items.findIndex((it) => (o ? (o.current ? it.url === o.current : !!o.currentStyle && it.style === o.currentStyle) : it.url ? it.url === form.cover : !form.cover && it.style === form.coverStyle));
  viewer.index = Math.max(0, at);
  viewer.goal = null;
  const track = $("cover-viewer-track");
  track.replaceChildren(...items.map(viewerSlide));
  labelViewerSlides();
  const dialog = $("cover-viewer");
  dialog.returnValue = "";
  dialog.showModal();
  track.children[viewer.index]?.scrollIntoView({ inline: "center", block: "nearest", behavior: "instant" });
  markViewerSlide();
  track.focus({ preventScroll: true });
  return ++viewer.session;
}
// More covers arrived for the window that is open. They join after the ones already there, so what you are looking at stays put.
function addViewerCovers(session, urls) {
  if (session !== viewer.session || !$("cover-viewer").open) return;
  viewer.loading = false;
  const fresh = urls.filter((u) => !viewer.items.some((it) => it.url === u)).map((url) => ({ url }));
  viewer.items.push(...fresh);
  const track = $("cover-viewer-track");
  const added = fresh.map(viewerSlide);
  track.append(...added);
  labelViewerSlides();
  if (!reduceMotion.matches) added.forEach((s) => s.animate({ opacity: [0, 1] }, { duration: 260, easing: "ease-out" }));
  markViewerSlide();
}
// Which slide is in the middle, from where the track is scrolled to.
function markViewerSlide() {
  const track = $("cover-viewer-track");
  const mid = track.scrollLeft + track.clientWidth / 2;
  let best = 0, gap = Infinity;
  for (const [i, slide] of [...track.children].entries()) {
    const d = Math.abs(slide.offsetLeft + slide.offsetWidth / 2 - mid);
    if (d < gap) { gap = d; best = i; }
  }
  viewer.index = best;
  if (viewer.goal === best) viewer.goal = null;
  [...track.children].forEach((slide, i) => slide.classList.toggle("on", i === best));
  const n = viewer.items.length;
  $("cover-viewer-count").textContent = !n ? (viewer.loading ? "Finding covers…" : "No covers found")
    : n === 1 ? (viewer.loading ? "Finding more…" : "Just this one") : `${best + 1} of ${n}`;
  $("cover-viewer-form").querySelector('[value="ok"]').disabled = !n;
  $("cover-viewer-prev").disabled = best === 0;
  $("cover-viewer-next").disabled = best === viewer.items.length - 1;
}
// Steps from where the last step is heading, so two quick taps move two covers, not one.
function stepViewer(by) {
  const goal = Math.min(Math.max((viewer.goal ?? viewer.index) + by, 0), viewer.items.length - 1);
  viewer.goal = goal;
  const slide = $("cover-viewer-track").children[goal];
  slide?.scrollIntoView({ inline: "center", block: "nearest", behavior: reduceMotion.matches ? "instant" : "smooth" });
}
$("cover-viewer-track").addEventListener("pointerdown", () => { viewer.goal = null; });
$("cover-viewer-track").addEventListener("scroll", () => {
  cancelAnimationFrame(viewer.frame);
  viewer.frame = requestAnimationFrame(markViewerSlide);
}, { passive: true });
$("cover-viewer-track").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  e.preventDefault();
  stepViewer(e.key === "ArrowRight" ? 1 : -1);
});
$("cover-viewer-prev").addEventListener("click", () => stepViewer(-1));
$("cover-viewer-next").addEventListener("click", () => stepViewer(1));
$("cover-viewer-form").addEventListener("submit", (e) => {
  if (e.submitter?.value !== "ok") return;
  const item = viewer.items[viewer.index];
  if (item) queueMicrotask(() => viewer.onUse(item));
});
$("cover-viewer").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close("cancel"); });
// Tapping the cover itself does the same (the preview is replaced as the picture changes, so listen on its frame).
$("cover-pick").addEventListener("click", (e) => { if (e.target.closest("#cover-preview") && $("cover-pick").classList.contains("choosable")) openCoverViewer(); });
$("cover-pick").addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.id === "cover-preview" && $("cover-pick").classList.contains("choosable")) { e.preventDefault(); openCoverViewer(); }
});

function chooseCover(url) {
  if (form.cover === url) return;
  form.cover = url;
  form.coverStyle = null;
  // A cover picked by hand stays put while the title is edited.
  form.coverFromLink = true;
  form.coverFromSearch = false;
  showCover($("cover-status").textContent);
}
function chooseStyle(n) {
  form.cover = null;
  form.coverStyle = n;
  form.coverFromLink = false;
  form.coverFromSearch = false;
  showCover($("cover-status").textContent);
}
// Nothing from the last book carries over to a newly picked one.
function resetExtras() {
  form.extrasSeq++;
  form.series = null;
  form.genres = [];
  form.covers = [];
  showCoverChoices();
}
// Ask Hardcover (book-extras) for the series, genres and covers of the book in the form. What the book
// already has is kept; a book picked fresh starts empty (resetExtras) and takes what comes.
async function loadExtras() {
  const hcUrl = form.hcUrl || form.knownHc;
  const title = form.title.value.trim();
  if (!hcUrl && !(state.editingId && title)) return;
  const seq = ++form.extrasSeq;
  const { data } = await db.functions.invoke("book-extras", { body: { hc_url: hcUrl, title, author: form.author.value.trim() || null } });
  if (seq !== form.extrasSeq || !state.formOpen || !data?.ok) return;
  if (!form.series && data.series?.name) form.series = data.series;
  if (!form.genres.length && Array.isArray(data.genres)) form.genres = data.genres.filter((g) => typeof g === "string").slice(0, 2);
  const covers = (data.covers || []).filter(isCoverUrl);
  form.covers = [...new Set([form.cover, ...covers].filter(isCoverUrl))].slice(0, 12);
  showCoverChoices();
}

function closeForm() {
  const wasAdding = state.formOpen && !state.editingId;
  state.formOpen = false;
  state.editingId = null;
  render();
  if (wasAdding) document.querySelector('[data-key="add"]')?.focus({ preventScroll: true });
}

// The cover only changes when its picture does, and a new picture fades in
// once it has loaded, so nothing pops while the title is being typed.
function showCover(status, searching = false, instant = false) {
  const preview = $("cover-preview");
  const url = form.cover;
  const stamp = !url && form.coverStyle ? `drawn-${form.coverStyle}|${form.title.value.trim()}|${form.author.value.trim()}` : String(url);
  if (preview.dataset.url !== stamp) {
    const drawn = !url && form.coverStyle ? { title: form.title.value.trim() || "Title", author: form.author.value.trim(), cover_style: form.coverStyle } : null;
    const fresh = coverNode(url, url ? form.title.value || "Cover" : "No cover", "cover cover-lg", null, drawn);
    fresh.id = "cover-preview";
    fresh.dataset.url = stamp;
    const img = fresh.querySelector("img");
    if (img && !instant) {
      fresh.classList.add("fading");
      const shown = () => fresh.classList.add("loaded");
      if (img.complete && img.naturalWidth) requestAnimationFrame(shown);
      else img.addEventListener("load", shown, { once: true });
    }
    preview.replaceWith(fresh);
  }
  $("cover-pick").classList.toggle("searching", searching);
  $("cover-status").textContent = status;
  showCoverChoices();
  showMatch();
  // What the search offers can be a book the club already has.
  refreshStatus();
}

// Offer the match: its cover and author tell books apart, and Suggest takes it.
function showMatch() {
  const m = form.match;
  // Saying yes is how a typed title becomes a picked book, so any match is offered.
  const useful = m && !form.coverFromLink && !form.pickedBy;
  $("cover-match").hidden = !useful;
  $("cover-side").classList.toggle("matched", !!useful);
  if (!useful) return;
  // The title was just typed: the cover and author are what tell books apart.
  $("cover-match-info").textContent = m.author ? `by ${m.author}` : "";
  $("save-form").disabled = !canSuggest();
}

function clearFilled() {
  for (const key of Object.keys(form.filled)) {
    if (form.filled[key] && form[key].value.trim() === form.filled[key]) form[key].value = "";
    form.filled[key] = null;
  }
}

// The title was cleared or changed: what a search suggested for the old one goes
// with it, and an answer still on its way can't bring it back.
function dropSuggestion() {
  // What the old pick filled in goes with it; anything typed by hand stays.
  if (form.pickedBy === "match") clearFilled();
  clearTimeout(lookupTimer);
  form.lookupSeq++;
  form.coverKey = null;
  form.searchedTitle = null;
  form.match = null;
  if (form.pickedBy === "match") form.pickedBy = null;
  if (form.hcFromMatch) { form.hcUrl = null; form.hcFromMatch = false; }
  if (form.coverFromSearch) { form.cover = null; form.coverFromSearch = false; }
  // The series, genres and covers came with the pick (a book being edited keeps its own).
  if (!state.editingId) resetExtras();
  showCover("");
}

const plainTitle = (t) => (t || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
// Only a book whose title is what was typed counts, with or without its
// subtitle: "The" or "The Disp" never match a book that merely starts so.
const sameTitle = (found, typed) => [found, (found || "").split(/[:;(]/)[0]]
  .some((t) => plainTitle(t) === plainTitle(typed));

// Open Library's blurb, without the source notes some of them end with.
async function workDescription(key) {
  try {
    const res = await fetch(`https://openlibrary.org${key}.json`);
    if (!res.ok) return null;
    const work = await res.json();
    const text = typeof work.description === "string" ? work.description : work.description?.value;
    return text ? text.split(/\n\s*-{3,}|\n\s*\(\[source\]/)[0].trim().slice(0, 5000) || null : null;
  } catch {
    return null;
  }
}

async function useMatch(thenSuggest = false) {
  const m = form.match;
  if (!m) return;
  track("match_confirmed");
  resetExtras();
  // Taking the match means this book: its own spelling of the title replaces a typo or half a title.
  if (m.title) form.title.value = m.title;
  fillField("author", m.author);
  fillField("pages", m.pages ? String(m.pages) : null);
  fillField("description", m.description);
  // The rating lookup at Read then finds this exact Hardcover book.
  if (m.hcUrl) { form.hcUrl = m.hcUrl; form.hcFromMatch = true; }
  if (m.key && !form.description.value.trim()) {
    const text = await workDescription(m.key);
    if (form.match !== m) return;
    fillField("description", text);
  }
  // The author is in now, but the cover already came from this same book.
  form.coverKey = `${form.title.value.trim()}\n${form.author.value.trim()}`;
  form.searchedTitle = form.title.value.trim();
  form.match = null;
  form.pickedBy = "match";
  showCover(m.author ? `by ${m.author}` : "");
  syncForm();
  loadExtras();
  if (state.editingId || thenSuggest) return;
  // A yes fills the book in but doesn't suggest it yet: the pitch comes next, and Suggest saves with
  // or without one. A missing page count opens the details on the Pages field first.
  if (!canSubmit() && parsePages().missing) {
    setDetails(true);
    form.pages.focus({ preventScroll: true });
  } else offerPitch();
}

// Brings the pitch box and Suggest into view, ready to type. On a touch screen the keyboard stays down
// until the box is tapped, so Suggest isn't pushed off the screen.
function offerPitch() {
  const field = $("pitch-field");
  if (field.hidden) return;
  requestAnimationFrame(() => {
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    $("save-form").scrollIntoView({ block: "end", behavior: reduce ? "auto" : "smooth" });
    if (!matchMedia("(pointer: coarse)").matches) form.pitch.focus({ preventScroll: true });
  });
}

// Search once the typing has settled: a pause, or leaving the field.
let lookupTimer;
function queueCoverLookup(now = false) {
  clearTimeout(lookupTimer);
  if (form.coverFromLink) return;
  const title = form.title.value.trim();
  const author = form.author.value.trim();
  // A link in the field is imported, never searched for.
  if (title.length < 3 || isLinkText(title)) return;
  const key = `${title}\n${author}`;
  if (key === form.coverKey) return;
  lookupTimer = setTimeout(() => { form.coverKey = key; form.searchedTitle = title; lookupCover(title, author, now); }, now ? 0 : 1100);
}

// settled: the person has left the field, so a miss can be said out loud.
// Enough typed to say which book is meant: a real word beyond "The", "A" or "An".
const enoughTyped = (t) => plainTitle(t).replace(/^(the|a|an) /, "").replace(/ /g, "").length >= 4;

async function lookupCover(title, author, settled = false) {
  const seq = ++form.lookupSeq;
  form.match = null;
  if (!enoughTyped(title) && !settled) return;
  showCover("Finding a cover…", true);
  // Hardcover (through book-search) knows a title from its start and forgives
  // typos; Open Library, with exact titles only, stands in when it can't answer
  // (the token is reset, Hardcover is down, or it has no such book).
  let found = null;
  let reached = false;
  if (enoughTyped(title)) {
    const { data, error } = await db.functions.invoke("book-search", { body: { title, author: author || null } });
    if (seq !== form.lookupSeq || !state.formOpen) return;
    reached = !error && (data?.ok || data?.error === "NOT_FOUND");
    if (data?.ok) found = { title: data.title || null, cover: isCoverUrl(data.cover_url) ? data.cover_url : null, author: data.author || null,
      pages: data.pages || null, description: data.description || null, hcUrl: data.hc_url || null };
  }
  // Open Library also answers when Hardcover has no such book, or knows it without a cover.
  if (!found || !found.cover) {
    try {
      const ol = await openLibraryMatch(title, author);
      if (!found) found = ol;
      else if (ol?.cover) found = { ...found, cover: ol.cover };
    } catch {
      if (seq !== form.lookupSeq) return;
      if (!found && !reached) {
        form.coverKey = null;
        showCover(settled ? "Couldn't look for a cover. You can still suggest it." : "");
        return;
      }
    }
    if (seq !== form.lookupSeq) return;
  }
  form.cover = found?.cover || null;
  form.coverFromSearch = !!form.cover;
  form.match = found;
  showCover(found || !settled ? "" : "No cover found. You can still suggest it.");
}

async function openLibraryMatch(title, author) {
  const params = new URLSearchParams({ title, limit: "5", fields: "cover_i,title,author_name,number_of_pages_median,key" });
  if (author) params.set("author", author);
  const res = await fetch(`https://openlibrary.org/search.json?${params}`);
  if (!res.ok) throw new Error(String(res.status));
  const data = await res.json();
  // Only the very title typed: a looser hit is a guess, so it stays unasked.
  const hit = (data.docs || []).find((d) => Number.isInteger(d.cover_i) && sameTitle(d.title, title));
  return hit ? { title: hit.title, cover: `https://covers.openlibrary.org/b/id/${hit.cover_i}-M.jpg`, author: hit.author_name?.[0] || null,
    pages: Number.isInteger(hit.number_of_pages_median) && hit.number_of_pages_median > 0 ? hit.number_of_pages_median : null,
    key: /^\/works\/OL\d+W$/.test(hit.key || "") ? hit.key : null } : null;
}

/* Pasting a Goodreads or Hardcover link into the title field imports the book,
   through the book-from-link Edge Function (Hardcover's token can't be used here). */

const BOOK_LINK = /^https?:\/\/(www\.)?(goodreads\.com\/([a-z]{2}\/)?book\/show\/\d+|hardcover\.app\/books\/[^/?#\s]+)/i;
const linkSite = (url) => (/goodreads\.com/i.test(url) ? "Goodreads" : "Hardcover");

let linkTimer;
// The field holds a title or a link. Anything that isn't a book link is a title,
// and a title is searched for the way it always was.
function onTitleInput(e) {
  clearTimeout(linkTimer);
  const grew = form.title.value.length - form.titleLen;
  form.titleLen = form.title.value.length;
  // A link that arrives whole (pasted, dropped, picked from autofill) is
  // imported at once, even among other text; typing one out waits until it looks finished.
  const whole = grew > 1 || /paste|drop|replacement/i.test(e?.inputType || "");
  const found = form.title.value.match(/https?:\/\/\S+/);
  const url = found && BOOK_LINK.test(found[0]) && (whole || found[0] === form.title.value.trim()) ? found[0] : null;
  if (url) {
    // The field shows just the link while it's imported.
    if (form.title.value !== url) { form.title.value = url; form.titleLen = url.length; }
    form.hcUrl = null;
    form.linking = true;
    if (whole) lookupLink(url);
    else linkTimer = setTimeout(() => lookupLink(url), 700);
    setStatus(`Importing from ${linkSite(url)}…`);
    syncForm();
    return;
  }
  // Not a book link: whatever an import was doing is over.
  form.linkSeq++;
  form.linking = false;
  setLooking(false);
  const text = form.title.value.trim();
  setStatus(isLinkText(text) ? "Only Goodreads and Hardcover links work here." : "");
  if (!text) {
    // Cleared: nothing is picked anymore, and neither is anything it brought along.
    dropSuggestion();
    form.coverFromLink = false;
    if (!state.editingId) {
      clearFilled();
      form.pickedBy = null;
      form.linkUrl = null;
      form.hcUrl = null;
      if (form.cover) { form.cover = null; showCover(""); }
    }
  } else if (plainTitle(text) !== plainTitle(form.searchedTitle || "")) {
    // A different title is no longer the book that was matched.
    dropSuggestion();
  }
  queueCoverLookup();
  syncForm();
}

function fillField(key, value) {
  const field = form[key];
  const current = field.value.trim();
  if (!value || (current && current !== form.filled[key])) return false;
  field.value = value;
  form.filled[key] = value;
  return current !== value;
}

// A spinner turns in the title field while a link is imported.
function setLooking(looking) {
  $("title-field").classList.toggle("looking", looking);
  form.title.toggleAttribute("aria-busy", looking);
}

async function lookupLink(url) {
  const seq = ++form.linkSeq;
  const site = linkSite(url);
  setStatus(`Importing from ${site}…`);
  setLooking(true);
  form.linking = true;
  syncForm();
  const { data, error } = await db.functions.invoke("book-from-link", { body: { url } });
  // A newer link, a changed field or a closed form wins over a late answer.
  if (seq !== form.linkSeq || !state.formOpen) return;
  setLooking(false);
  form.linking = false;
  if (error || !data?.ok || !data.title) {
    const code = data?.error;
    setStatus(code === "NOT_FOUND" || (data?.ok && !data.title) ? "Couldn’t find that book. Clear the link and type its title."
      : code === "NO_TOKEN" ? "Links can’t be imported right now. Clear the link and type the title."
      : "Couldn’t import that link. Clear the link and type the title.");
    syncForm();
    return;
  }
  // The imported book replaces whatever a title search had suggested.
  dropSuggestion();
  resetExtras();
  form.title.value = data.title;
  form.titleLen = data.title.length;
  fillField("author", data.author);
  fillField("pages", data.pages ? String(data.pages) : null);
  fillField("description", data.description);
  form.linkUrl = url;
  form.pickedBy = "link";
  form.searchedTitle = data.title;
  form.hcUrl = data.hc_url || null;
  if (form.hcUrl && !$("hc-fields").hidden && !form.hcLink.value.trim()) form.hcLink.value = form.hcUrl;
  if (isCoverUrl(data.cover_url)) {
    form.cover = data.cover_url;
    form.coverFromLink = true;
  } else {
    form.coverFromLink = false;
  }
  showCover(form.author.value.trim() ? `by ${form.author.value.trim()}` : "");
  if (!form.coverFromLink) queueCoverLookup();
  setStatus("");
  // The book is found: open its details so the title, author, pages and description show.
  setDetails(true);
  loadExtras();
}

// Two spellings of one title or name compare equal: capitals, accents, punctuation,
// spacing and a leading "The" or "A" don't make a different book.
const bookKey = (t) => (t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().replace(/^(the|a|an) /, "");
const authorKey = (a) => bookKey(a).replace(/ /g, "");

// Same title, and the same author when both books name one. Without an author on
// either side the title alone decides.
function sameBook(a, b) {
  if (!bookKey(a.title) || bookKey(a.title) !== bookKey(b.title)) return false;
  const x = authorKey(a.author), y = authorKey(b.author);
  return !x || !y || x === y || x.endsWith(y) || y.endsWith(x);
}

const where = (b) => b.status === "reading" ? "being read" : b.status === "read" ? "on the Read shelf"
  : b.status === "past" ? "among the past suggestions" : "suggested";

// The book already in this club, if any. Asks the database for the club's books
// and falls back to the ones on screen if that fails (the insert is still allowed then).
async function findExistingBook(title, author) {
  const { data, error } = await db.from("books").select("id,title,author,status")
    .eq("club_id", clubId()).is("deleted_at", null);
  const books = error ? state.books : data;
  return books.find((b) => sameBook(b, { title, author })) || null;
}

async function saveForm(event) {
  event.preventDefault();
  // Enter before there's a book to suggest does nothing.
  if (!canSuggest()) return;
  // Suggest with a match on offer takes it first. A match with no page count stops there,
  // with the details open on Pages.
  if (!canSubmit()) {
    const btn = $("save-form");
    btn.disabled = true;
    await useMatch(true);
    if (!canSubmit()) {
      btn.disabled = !canSuggest();
      if (parsePages().missing) { setDetails(true); form.pages.focus({ preventScroll: true }); }
      return;
    }
  }
  const title = form.title.value.trim();
  const link = form.linkUrl || "";
  let ok = true;
  const { value: pages, bad: pagesBad } = parsePages();
  $("f-pages-error").hidden = !pagesBad;
  if (pagesBad) ok = false;

  const editing = state.editingId ? state.books.find((b) => b.id === state.editingId) : null;
  const hcRaw = form.hcRating.value.trim().replace(",", ".");
  const hcRating = hcRaw === "" ? null : Number(hcRaw);
  const hcLink = form.hcLink.value.trim();
  const hcShown = editing?.status === "read" && !$("hc-fields").hidden;
  if (hcShown) {
    const ratingBad = hcRating != null && !(Number.isFinite(hcRating) && hcRating >= 0 && hcRating <= 5);
    const hcLinkBad = hcLink && !hcLink.startsWith("https://hardcover.app/");
    $("f-hc-error").hidden = !ratingBad;
    $("f-hc-link-error").hidden = !hcLinkBad;
    if (ratingBad || hcLinkBad) ok = false;
  }
  if (!ok) return;

  if (!ok) return;

  const row = {
    title,
    author: form.author.value.trim() || null,
    pages,
    description: form.description.value.trim() || null,
    link: link || null,
    cover_url: isCoverUrl(form.cover) ? form.cover : null,
  };
  // Series, genres and cover style need their columns (supabase/migrations/20261214000200_book-facts.sql).
  if (factsReady) {
    row.series_name = form.series?.name || null;
    row.series_position = form.series?.name ? form.series.position ?? null : null;
    row.series_books = form.series?.name ? form.series.books ?? null : null;
    row.genres = form.genres.slice(0, 2);
    row.cover_style = isCoverUrl(form.cover) ? null : form.coverStyle ?? null;
  }
  if (!editing || editing.status === "suggested") row.pitch = form.pitch.value.trim() || null;
  // A pasted link names the exact Hardcover book, so the rating lookup at Read
  // won't have to search for it. A read book's link is set in its own field.
  if (form.hcUrl && editing?.status !== "read") row.hc_url = form.hcUrl;
  if (hcShown) {
    const rounded = hcRating == null ? null : Math.round(hcRating * 100) / 100;
    row.hc_rating = rounded;
    row.hc_url = hcLink || null;
    // A number typed by hand isn't backed by Hardcover's count anymore.
    if (rounded !== (editing.hc_rating == null ? null : Number(editing.hc_rating))) row.hc_ratings_count = null;
  }

  const btn = $("save-form");
  btn.disabled = true;
  // A new suggestion first checks the club's shelf, fresh from the database, so a
  // book someone else added a moment ago is caught too.
  if (!state.editingId) {
    if (suggestionsUsedUp()) {
      btn.disabled = false;
      toast(suggestionLimitText());
      return;
    }
    const dupe = await findExistingBook(title, row.author);
    if (dupe) {
      btn.disabled = false;
      toast(`“${dupe.title}” is already ${where(dupe)}.`);
      return;
    }
  }
  const { error } = state.editingId
    ? await db.from("books").update(row).eq("id", state.editingId)
    : await db.from("books").insert({ ...row, club_id: clubId() });
  btn.disabled = false;

  if (error) {
    toast(String(error.message).includes("ALREADY_SUGGESTED")
      ? suggestionLimitText()
      : "Couldn't save the book. Try again.");
    if (String(error.message).includes("ALREADY_SUGGESTED")) scheduleReload();
    return;
  }
  if (state.editingId) toast("Changes saved");
  else { toast(`Suggested “${title}”`); track("book_suggested", { pages_known: !!row.pages }); }
  closeForm();
  scheduleReload();
}

form.title.addEventListener("input", onTitleInput);
// Enter suggests like the button does; with nothing to suggest it does nothing.
form.title.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing) return;
  e.preventDefault();
  if (canSuggest()) $("book-form").requestSubmit();
});
form.pages.addEventListener("input", () => { $("f-pages-error").hidden = !parsePages().bad; syncForm(); });
form.author.addEventListener("input", () => { queueCoverLookup(); syncForm(); });
form.title.addEventListener("change", () => queueCoverLookup(true));
form.author.addEventListener("change", () => queueCoverLookup(true));
form.hcRating.addEventListener("input", () => { $("f-hc-error").hidden = true; });
form.hcLink.addEventListener("input", () => { $("f-hc-link-error").hidden = true; });
$("hc-lookup").addEventListener("click", async () => {
  const book = state.books.find((b) => b.id === state.editingId);
  if (!book) return;
  const btn = $("hc-lookup");
  btn.disabled = true;
  btn.textContent = "Looking it up…";
  const { found, message } = await lookupHardcover(book);
  btn.disabled = false;
  btn.textContent = "Look up rating";
  if (found) {
    form.hcRating.value = found.hc_rating != null ? String(found.hc_rating) : "";
    form.hcLink.value = found.hc_url || "";
    // The function already saved these; keep the count it found when the form is saved.
    book.hc_rating = found.hc_rating;
    book.hc_ratings_count = found.hc_ratings_count;
    book.hc_url = found.hc_url;
  }
  toast(message);
});
$("book-form").addEventListener("submit", saveForm);
$("manual-entry").addEventListener("click", () => {
  setDetails(true);
  // Opening the details is for typing in what the search didn't find.
  form.author.focus({ preventScroll: true });
});
$("cancel-form").addEventListener("click", closeForm);
onKey("Escape", () => { if (state.formOpen) closeForm(); });

/* ---------- subscribe to all meetings ---------- */

// A page of its own, for one club, that explains how to put every meeting of that club into your calendar
// app and keep it there. The link is private to the account (my_calendar_link) and is served by the
// `calendar` Edge Function, which builds the calendar from the club's meetings each time the calendar
// app asks, so a moved or cancelled meeting follows without anyone doing anything.
// Opens from the meeting screen and the club menu; Back returns to wherever it came from.
// `supabase/migrations/20261214000300_calendar-feed.sql`, `supabase/functions/calendar/`.
const subEl = byId("subscribe");
const subBody = byId("subscribe-body");
let subLink = undefined;   // your link's token: undefined while asking, null when it couldn't be had
let subArmed = false;      // Make a new link, asked once more before it stops the old one
let subFrom = null;        // the button that opened the page, which gets the focus back
let subCloseTimer = 0;
const feedUrl = (token, club) => `${CONFIG.supabaseUrl}/functions/v1/calendar/${token}/${encodeURIComponent(club.slug)}.ics`;
let subClub = null;        // the club the page is for: a link is always for one club

async function loadSubLink(again = false) {
  if (subLink !== undefined && !again) return;
  subLink = undefined;
  const { data, error } = await db.rpc("my_calendar_link");
  subLink = error || !data ? null : data;
  if (subEl.open) paintSubscribe();
}

function openSubscribe(from, club = state.club) {
  if (!state.account || !club) return;
  subClub = { slug: club.slug, name: club.name };
  if (subNudge) endSubNudge();
  clearTimeout(subCloseTimer);
  subFrom = from || null;
  subArmed = false;
  subEl.classList.remove("closing");
  paintSubscribe();
  if (!subEl.open) subEl.showModal();
  subBody.scrollTop = 0;
  loadSubLink();
}
function closeSubscribe() {
  if (!subEl.open || subEl.classList.contains("closing")) return;
  subEl.classList.add("closing");
  subCloseTimer = setTimeout(() => {
    subEl.close();
    subEl.classList.remove("closing");
    if (subFrom?.isConnected) subFrom.focus({ preventScroll: true });
  }, reduceMotion.matches ? 150 : 200);
}
subEl.addEventListener("cancel", (e) => { e.preventDefault(); closeSubscribe(); });

function paintSubscribe() {
  const focusKey = subBody.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;
  const url = subLink && subClub ? feedUrl(subLink, subClub) : "";
  const back = el("button", { class: "mt-back", type: "button", "data-key": "sub-back", onclick: closeSubscribe },
    svgIcon(ICONS.back, 16, 1.7), el("span", { text: "Back" }));
  const copyMsg = el("span", { class: "sr-only", role: "status" });
  const copy = el("button", { class: "mt-btn", type: "button", "data-key": "sub-copy", disabled: !subLink, onclick: async (e) => {
    const btn = e.currentTarget;
    try { await navigator.clipboard.writeText(url); } catch { copyMsg.textContent = "Couldn't copy. Select the link and copy it."; byId("sub-link")?.select(); return; }
    const was = [...btn.childNodes];
    btn.style.minWidth = `${btn.offsetWidth}px`;
    btn.replaceChildren(checkIcon(), "Copied");
    copyMsg.textContent = "Link copied";
    setTimeout(() => { btn.replaceChildren(...was); btn.style.minWidth = ""; copyMsg.textContent = ""; }, 1800);
  } }, "Copy link");
  const linkField = el("input", { id: "sub-link", class: "sub-link", readonly: true, value: url || (subLink === null ? "" : "Getting your link…"),
    "aria-label": "Your calendar link", onfocus: (e) => e.target.select() });
  const apple = subLink
    ? el("a", { class: "mt-btn pri sub-go", href: url.replace(/^https:/, "webcal:"), "data-key": "sub-apple" }, "Subscribe")
    : el("button", { class: "mt-btn pri sub-go", type: "button", disabled: true }, "Subscribe");
  const reset = el("button", { class: "mt-btn quiet sub-reset" + (subArmed ? " armed" : ""), type: "button", "data-key": "sub-reset", disabled: !subLink, onclick: async () => {
    // Asking again changes this button in place, so its colour eases over instead of the page redrawing.
    if (!subArmed) { subArmed = true; reset.classList.add("armed"); reset.textContent = "Calendars using the old link stop updating. Make a new link?"; return; }
    subArmed = false;
    const { data, error } = await db.rpc("reset_calendar_link");
    if (error || !data) { toast("Couldn't make a new link. Try again."); paintSubscribe(); return; }
    subLink = data;
    paintSubscribe();
    toast("New link made. The old one stopped working.");
  } }, subArmed ? "Calendars using the old link stop updating. Make a new link?" : "Make a new link");

  subBody.replaceChildren(
    el("div", { class: "mt-top" }, back),
    el("div", { class: "mt-main" },
      el("div", { class: "tbr-hero" },
        el("p", { class: "mt-label mt-gold", text: "Calendar" }),
        el("h1", { id: "subscribe-title", class: "tbr-title", text: `Subscribe to ${subClub?.name || "this club"}` }),
        el("p", { class: "sub-lead", text: `Every meeting of ${subClub?.name || "this club"}, in your own calendar. When a time changes or a meeting is cancelled, your calendar follows. You do nothing.` })),
      subLink === null ? el("p", { class: "sub-note sub-error", role: "alert", text: "Couldn't get your link. Check your connection and try again." }) : null,
      subLink === null ? el("div", { class: "sub-section" }, el("button", { class: "mt-btn", type: "button", "data-key": "sub-retry", onclick: () => { paintSubscribe(); loadSubLink(true); } }, "Try again")) : null,
      el("section", { class: "sub-section", "aria-labelledby": "sub-apple-h" },
        el("h2", { id: "sub-apple-h", class: "sub-h", text: "iPhone, iPad and Mac" }),
        el("p", { class: "sub-text", text: "Tap Subscribe, then Subscribe again in Calendar." }),
        apple),
      el("section", { class: "sub-section", "aria-labelledby": "sub-google-h" },
        el("h2", { id: "sub-google-h", class: "sub-h", text: "Google Calendar" }),
        el("ol", { class: "sub-steps" },
          el("li", { text: "Copy your link." }),
          el("li", { text: "On a computer, open Google Calendar. Next to Other calendars, choose + and then From URL." }),
          el("li", { text: "Paste the link and choose Add calendar. It shows up on your phone too." })),
        el("div", { class: "sub-copy" }, linkField, copy), copyMsg),
      el("section", { class: "sub-section", "aria-labelledby": "sub-other-h" },
        el("h2", { id: "sub-other-h", class: "sub-h", text: "Outlook and others" }),
        el("p", { class: "sub-text", text: "Look for Subscribe from web, or Add calendar from URL, and paste the same link." })),
      el("p", { class: "sub-note", text: "Calendars check for changes on their own schedule. Apple usually within the hour, Google up to a day." }),
      el("p", { class: "sub-note", text: "Want one meeting only? Use Add to calendar on the meeting. If its time changes, add it again and it updates." }),
      el("section", { class: "sub-section sub-private", "aria-labelledby": "sub-private-h" },
        el("h2", { id: "sub-private-h", class: "sub-h", text: "Keep the link to yourself" }),
        el("p", { class: "sub-text", text: "Anyone with it can see your meetings. If it gets out, make a new one." }),
        reset)));
  if (focusKey) subBody.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

/* ---------- send feedback ---------- */

// A page of its own for telling the admin something broke or could be better: a kind, a note and up to three
// screenshots. Opens from Profile and the club menu; Back returns there. A draft is kept until it is sent, so
// closing the page by accident loses nothing. Screenshots are shrunk in the browser (1600 px on the long side,
// a JPEG under 900 KB), uploaded to the private `feedback-screenshots` bucket under your own folder, and only
// then does `send_feedback` save the note with their paths. If saving fails the uploads are removed again.
// The admin reads them on the Admin screen. `supabase/migrations/20261215000300_feedback.sql`.
const fbEl = byId("feedback");
const fbBody = byId("feedback-body");
const FB_KINDS = [
  ["bug", "A problem", "What happened? What did you expect instead?"],
  ["idea", "An idea", "What would make Merly better for you?"],
  ["other", "Other", "What's on your mind?"],
];
const FB_MAX_SHOTS = 3;
const FB_SHOT_PX = 1600;
const FB_SHOT_BYTES = 900 * 1024;
const FB_PICKED_MAX = 25 * 1024 * 1024;
const FB_NOTE_MAX = 2000;
let fb = { kind: "bug", note: "", shots: [], sending: false, error: "" }; // the draft; shots: { id, blob, url, leaving }
let fbFrom = null;       // the button that opened the page, which gets the focus back
let fbWhere = "";        // where it was opened from, sent along so the admin knows
let fbCloseTimer = 0;
let fbAdding = 0;        // screenshots still being shrunk

function openFeedback(from, where) {
  if (!state.account) return;
  clearTimeout(fbCloseTimer);
  fbFrom = from || null;
  fbWhere = where || "";
  fbEl.classList.remove("closing");
  paintFeedback();
  if (!fbEl.open) fbEl.showModal();
  fbBody.scrollTop = 0;
}
function closeFeedback() {
  if (!fbEl.open || fbEl.classList.contains("closing")) return;
  fbEl.classList.add("closing");
  fbCloseTimer = setTimeout(() => {
    fbEl.close();
    fbEl.classList.remove("closing");
    if (fbFrom?.isConnected) fbFrom.focus({ preventScroll: true });
  }, reduceMotion.matches ? 150 : 200);
}
fbEl.addEventListener("cancel", (e) => { e.preventDefault(); if (!fb.sending) closeFeedback(); });

function resetFeedback() {
  for (const s of fb.shots) URL.revokeObjectURL(s.url);
  fb = { kind: fb.kind, note: "", shots: [], sending: false, error: "" };
}

// A screenshot, shrunk to a JPEG that fits the bucket (1 MB). A see-through PNG goes on white.
async function shrinkScreenshot(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, FB_SHOT_PX / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale)), h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = el("canvas", { width: String(w), height: String(h) });
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, w, h);
    for (const q of [0.82, 0.68, 0.5, 0.35]) {
      const blob = await new Promise((ok) => canvas.toBlob(ok, "image/jpeg", q));
      if (blob && blob.size <= FB_SHOT_BYTES) return blob;
    }
    throw new Error("too big");
  } finally { bitmap.close?.(); }
}

async function addScreenshots(files) {
  const room = FB_MAX_SHOTS - fb.shots.length - fbAdding;
  const list = [...files].filter((f) => f.type.startsWith("image/"));
  if (!list.length) { fb.error = "That isn't a picture. Choose a screenshot or a photo."; paintFeedback(); return; }
  fb.error = list.length > room ? `You can add ${FB_MAX_SHOTS} screenshots. The first ${room} were kept.` : "";
  if (room <= 0) { fb.error = `You can add ${FB_MAX_SHOTS} screenshots at most.`; paintFeedback(); return; }
  fbAdding += Math.min(room, list.length);
  paintFeedback();
  for (const f of list.slice(0, room)) {
    try {
      if (f.size > FB_PICKED_MAX) throw new Error("big");
      const blob = await shrinkScreenshot(f);
      fb.shots.push({ id: crypto.randomUUID(), blob, url: URL.createObjectURL(blob), fresh: true });
    } catch {
      fb.error = "One picture couldn't be opened, so it was left out.";
    }
    fbAdding--;
    paintFeedback();
  }
}

function pickScreenshots() {
  const input = el("input", { type: "file", accept: "image/*", multiple: true });
  input.addEventListener("change", () => { if (input.files?.length) addScreenshots(input.files); });
  input.click();
}

function removeScreenshot(id) {
  const shot = fb.shots.find((s) => s.id === id);
  if (!shot || fb.sending) return;
  const drop = () => { fb.shots = fb.shots.filter((s) => s.id !== id); URL.revokeObjectURL(shot.url); fb.error = ""; paintFeedback(); byId("fb-add")?.focus({ preventScroll: true }); };
  const node = fbBody.querySelector(`[data-shot="${id}"]`);
  if (!node || reduceMotion.matches) { drop(); return; }
  node.classList.add("leaving");
  setTimeout(drop, 150);
}

// What the admin gets besides the words: where the page was opened from, what was open behind it, the
// screen and the browser. Nothing in it names anyone.
function feedbackContext() {
  const behind = ["club", "meeting", "bookscreen", "tbr", "readlist", "sheet"].filter((id) => byId(id)?.open);
  const theme = document.documentElement.dataset.theme || document.body.dataset.theme || "";
  const ctx = {
    from: fbWhere,
    behind: behind.join(","),
    club: state.club?.name?.slice(0, 40) || "",
    tab: clubTab || "",
    viewport: `${innerWidth}x${innerHeight}@${devicePixelRatio}`,
    standalone: matchMedia("(display-mode: standalone)").matches,
    theme,
    lang: navigator.language,
    ua: navigator.userAgent.slice(0, 200),
    app: new URL(import.meta.url).searchParams.get("v") || "",
  };
  return Object.fromEntries(Object.entries(ctx).filter(([, v]) => v !== "" && v !== false));
}

async function sendFeedback() {
  const note = fb.note.trim();
  if (fb.sending || !note || fbAdding) return;
  fb.sending = true;
  fb.error = "";
  paintFeedback();
  const bucket = db.storage.from("feedback-screenshots");
  const paths = [];
  try {
    for (const s of fb.shots) {
      const path = `${state.account}/${s.id}.jpg`;
      const { error } = await bucket.upload(path, s.blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      paths.push(path);
    }
    const { data, error } = await db.rpc("send_feedback", { p_kind: fb.kind, p_note: note, p_screenshots: paths, p_context: feedbackContext() });
    if (error || !data?.ok) throw Object.assign(new Error(data?.error || error?.message || "failed"), { code: data?.error });
  } catch (err) {
    if (paths.length) bucket.remove(paths); // nothing is saved, so the files shouldn't stay
    fb.sending = false;
    fb.error = err.code === "RATE_LIMITED" ? "You've sent a lot of feedback this hour. Try again a little later." : "Couldn't send. Check your connection and try again.";
    paintFeedback();
    return;
  }
  track("feedback_sent", { kind: fb.kind, shots: paths.length });
  resetFeedback();
  toast("Thanks. It's on its way to the developer.");
  closeFeedback();
}

function paintFeedback() {
  const focusKey = fbBody.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;
  const kind = FB_KINDS.find(([k]) => k === fb.kind);
  const full = fb.shots.length + fbAdding >= FB_MAX_SHOTS;
  const note = fbBody.querySelector("#fb-note");
  const caret = note && document.activeElement === note ? [note.selectionStart, note.selectionEnd] : null;
  const scrolled = fbBody.scrollTop;

  const back = el("button", { class: "mt-back", type: "button", "data-key": "fb-back", disabled: fb.sending, onclick: closeFeedback },
    svgIcon(ICONS.back, 16, 1.7), el("span", { text: "Back" }));
  const kinds = el("div", { class: "fb-kinds", role: "radiogroup", "aria-label": "What kind of feedback" },
    ...FB_KINDS.map(([key, label]) => el("button", { class: "fb-kind", type: "button", role: "radio", "aria-checked": String(fb.kind === key),
      "data-key": `fb-kind-${key}`, disabled: fb.sending, onclick: () => { fb.kind = key; paintFeedback(); } }, label)));
  const field = el("textarea", { id: "fb-note", class: "fb-note", maxlength: String(FB_NOTE_MAX), rows: "5", placeholder: kind[2],
    "aria-label": "Your note", "aria-describedby": "fb-count", disabled: fb.sending });
  field.value = fb.note;
  field.addEventListener("input", () => {
    fb.note = field.value;
    send.disabled = !fb.note.trim() || fbAdding > 0;
    left.textContent = fb.note.length > FB_NOTE_MAX - 300 ? `${FB_NOTE_MAX - fb.note.length} left` : "";
    if (fb.error) { fb.error = ""; err.textContent = ""; }
  });
  field.addEventListener("paste", (e) => {
    const pics = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (pics.length) { e.preventDefault(); addScreenshots(pics); }
  });
  const left = el("span", { id: "fb-count", class: "fb-count", "aria-live": "polite", text: fb.note.length > FB_NOTE_MAX - 300 ? `${FB_NOTE_MAX - fb.note.length} left` : "" });

  const tiles = fb.shots.map((s, i) => {
    const t = el("div", { class: "fb-shot" + (s.fresh ? " enter" : ""), "data-shot": s.id },
      el("img", { src: s.url, alt: `Screenshot ${i + 1}` }),
      el("button", { class: "fb-shot-x", type: "button", "data-key": `fb-remove-${i}`, "aria-label": `Remove screenshot ${i + 1}`, disabled: fb.sending,
        onclick: () => removeScreenshot(s.id) }, svgIcon("M4.5 4.5l7 7M11.5 4.5l-7 7", 14, 1.8)));
    s.fresh = false;
    return t;
  });
  for (let i = 0; i < fbAdding; i++) tiles.push(el("div", { class: "fb-shot fb-shot-wait", "aria-hidden": "true" }));
  const add = full ? null : el("button", { id: "fb-add", class: "fb-add", type: "button", "data-key": "fb-add", disabled: fb.sending, onclick: pickScreenshots },
    svgIcon(ICONS.plus, 18, 1.6), el("span", { text: fb.shots.length ? "Add another" : "Add a screenshot" }));
  const err = el("p", { class: "fb-error", role: "alert", text: fb.error });
  const send = el("button", { class: "mt-btn pri fb-send", type: "button", "data-key": "fb-send", disabled: !fb.note.trim() || fb.sending || fbAdding > 0,
    onclick: sendFeedback }, fb.sending ? "Sending…" : "Send feedback");

  fbBody.replaceChildren(
    el("div", { class: "mt-top" }, back),
    el("div", { class: "mt-main" },
      el("div", { class: "tbr-hero" },
        el("p", { class: "mt-label mt-gold", text: "Feedback" }),
        el("h1", { id: "feedback-title", class: "tbr-title", text: "Send feedback" }),
        el("p", { class: "sub-lead", text: "Found a bug, or have an idea? Tell the developer. A screenshot helps a lot." })),
      el("div", { class: "fb-form" },
        kinds,
        el("div", { class: "fb-field" }, field, left),
        el("section", { class: "fb-shots", "aria-labelledby": "fb-shots-h" },
          el("h2", { id: "fb-shots-h", class: "mt-label", text: "Screenshots (optional)" }),
          el("div", { class: "fb-grid" }, ...tiles, add)),
        err,
        send,
        el("p", { class: "sub-note fb-fine", text: "Sent with your username and a few details about your screen and browser, so it can be reproduced. Screenshots may show other people's names; only the developer sees them, and they're deleted once the note is handled." }))));
  fbBody.scrollTop = scrolled;
  if (caret) { byId("fb-note").focus({ preventScroll: true }); byId("fb-note").setSelectionRange(...caret); }
  else if (focusKey) fbBody.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

// Account deletion: the screenshot files are in Storage, which SQL can't clear, so they go first.
async function removeFeedbackShots() {
  try {
    const bucket = db.storage.from("feedback-screenshots");
    const { data } = await bucket.list(state.account, { limit: 100 });
    if (data?.length) await bucket.remove(data.map((f) => `${state.account}/${f.name}`));
  } catch { /* a stray file is not worth blocking the deletion */ }
}

/* ---------- your TBR ---------- */

// A list of books you want to read, kept on your account, so it follows you into every club.
// It opens from Your clubs as a page of its own. Search for a book or paste a Goodreads or
// Hardcover link to add it, or add one a club has suggested. Suggesting a book to a club
// can start from it (Pick from my TBR). Only you can see it. `supabase/migrations/20261214002100_tbr.sql`.
const tbrEl = byId("tbr");
const authorEl = byId("author");
const authorBody = byId("author-body");
let authorCloseTimer = 0;
const authorSlugs = new Map(); // name -> the author card Hardcover answered with, so asking twice costs nothing
const tbrBody = byId("tbr-body");
const TBR_COLS = "id,title,author,pages,description,cover_url,link,hc_url,created_at";
const tbrKey = (title, author) => `${plainTitle(title)}|${plainTitle(author || "")}`;
const tbrHas = (book) => (state.tbr || []).some((b) => tbrKey(b.title, b.author) === tbrKey(book.title, book.author));
const tbrCount = (n) => (n === 1 ? "1 book" : `${n.toLocaleString("en-US")} books`);

// What the open page holds: its parts, what a search found, and the club suggestions on offer.
let tbrUi = null;
let tbrFound = null;     // null: nothing searched; else { busy, list, note }
let tbrClubBooks = null; // suggestions in your clubs: { club, books } for each club
let tbrFresh = new Set(); // ids that just joined the list, so they ease in
let tbrSeq = 0;
let tbrTimer = 0;
let tbrIds = "";
let authorView = null; // null, or { card, state: "loading" | "ready" | "error" | "missing", data, seq, focusKey }
let authorSlots = [];  // the add buttons on the page, so they follow your list
let authorSeq = 0;

async function loadTbr() {
  if (!state.account) return;
  const { data, error } = await db.from("tbr_books").select(TBR_COLS).order("created_at", { ascending: false });
  // Before the SQL has run (or offline) the list is simply not there.
  if (error) return;
  state.tbr = data;
  tbrChanged();
}

// The list changed: the row on Your clubs, the page and the picker in the Suggest form follow.
function tbrChanged() {
  const ids = (state.tbr || []).map((b) => b.id).join();
  if (ids !== tbrIds) {
    tbrIds = ids;
    if (!state.club && !homeEl.hidden) renderHome();
  }
  if (tbrEl.open) paintTbr();
  if (authorEl.open) syncAuthor();
  // A book card that is open shows whether its book is on the list.
  if (sheet.open) renderSheet();
  syncTbrPick();
}

// The row on Your clubs.
function tbrTile() {
  return el("button", { class: "tbr-row", type: "button", "data-key": "tbr-open", "aria-haspopup": "dialog", onclick: openTbr },
    el("span", { class: "tbr-row-icon" }, svgIcon(SYMBOLS.bookmark, 18, 1.6, "", 24)),
    el("span", { class: "tbr-row-text" }, el("b", { text: "Your TBR" })),
    chevronIcon());
}

function openTbr() {
  if (!state.account) return;
  tbrFound = null;
  tbrClubBooks = null;
  tbrFresh = new Set();
  clearTimeout(tbrTimer);
  tbrSeq++;
  tbrEl.classList.remove("closing");
  buildTbr();
  if (!tbrEl.open) tbrEl.showModal();
  tbrBody.scrollTop = 0;
  paintTbr();
  loadTbr();
  loadTbrClubBooks();
}

let tbrCloseTimer = 0;
function closeTbr() {
  if (!tbrEl.open || tbrEl.classList.contains("closing")) return;
  tbrEl.classList.add("closing");
  clearTimeout(tbrTimer);
  tbrSeq++;
  tbrCloseTimer = setTimeout(() => {
    tbrEl.close();
    tbrEl.classList.remove("closing");
    tbrUi = null;
    document.querySelector('[data-key="tbr-open"]')?.focus({ preventScroll: true });
  }, reduceMotion.matches ? 150 : 200);
}
tbrEl.addEventListener("cancel", (e) => { e.preventDefault(); closeTbr(); });

// The page's parts are built once per visit; searching and adding repaint only their own part,
// so the field you are typing in is never replaced.
function buildTbr() {
  clearTimeout(tbrCloseTimer);
  const input = el("input", { id: "tbr-search", class: "tbr-input", type: "text", enterkeyhint: "search", autocomplete: "off", autocapitalize: "off", spellcheck: "false",
    maxlength: "300", placeholder: "Search by title or author, or paste a link", "aria-label": "Search for a book to add" });
  input.addEventListener("input", onTbrSearch);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); onTbrSearch(); } });
  tbrUi = {
    input,
    sub: el("p", { class: "tbr-sub" }),
    msg: el("p", { class: "tbr-msg", role: "status", "aria-live": "polite" }),
    found: el("div", { class: "tbr-found" }),
    list: el("section", { class: "tbr-section", "aria-labelledby": "tbr-list-label" }),
    clubs: el("div", { class: "tbr-clubs" }),
  };
  const back = el("button", { class: "mt-back", type: "button", "data-key": "tbr-back", onclick: closeTbr },
    svgIcon(ICONS.back, 16, 1.7), el("span", { text: "Your clubs" }));
  tbrBody.replaceChildren(
    el("div", { class: "mt-top" }, back),
    el("div", { class: "mt-main" },
      el("div", { class: "tbr-hero" },
        el("p", { class: "mt-label mt-gold", text: "Your list" }),
        el("h1", { id: "tbr-title", class: "tbr-title", text: "To be read" }),
        tbrUi.sub),
      el("div", { class: "tbr-search" }, input, tbrUi.msg),
      tbrUi.found,
      tbrUi.list,
      tbrUi.clubs));
}

// Everything the page shows that can change.
function paintTbr() {
  if (!tbrUi) return;
  const list = state.tbr;
  const focusKey = tbrBody.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;
  tbrUi.sub.textContent = list == null ? "" : list.length ? tbrCount(list.length) : "";
  paintTbrFound();
  paintTbrList();
  paintTbrClubs();
  tbrFresh = new Set();
  if (focusKey) tbrBody.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

function tbrSays(text, isError = false) {
  // On an author's page the message line isn't on screen.
  if (authorEl.open && !tbrEl.open) { if (isError && text) toast(text); return; }
  if (!tbrUi) return;
  tbrUi.msg.textContent = text;
  tbrUi.msg.classList.toggle("error", isError);
}

// One book on the page: a cover, what it is, and one action on the right. A book from Hardcover's search comes with
// its rating and a genre: then the row is a little taller (a bigger cover) and says those too. The text never runs
// past the cover; when a long title takes the room, the genre is what goes (fitRich).
function tbrBookRow(book, action, { fresh = false, key = null, author = true } = {}) {
  const rich = book.rating != null || !!book.genre;
  const plain = [book.author, pagesText(book.pages)].filter(Boolean).join(" · ");
  const meta = [book.rating != null ? el("span", { class: "rich-star" }, starSvg(12), oneDecimal(book.rating)) : null,
    book.pages ? el("span", { text: pagesText(book.pages) }) : null].filter(Boolean);
  return el("div", { class: "tbr-item" + (rich ? " rich" : "") + (fresh ? " fresh" : ""), "data-id": book.id || null },
    el("button", { class: "row-open", type: "button", "data-key": key, "aria-label": `${book.title}: details`, "aria-haspopup": "dialog",
      onclick: () => openBookCard(book) }),
    bookCover(book, "cover cover-sm"),
    el("div", { class: "tbr-item-text" },
      el("span", { class: "tbr-item-title", text: book.title }),
      ...(rich
        ? [author && book.author ? el("span", { class: "tbr-item-sub" }, authorLink(book.author)) : null,
          meta.length ? el("span", { class: "rich-meta" }, ...meta.flatMap((m, i) => (i ? [el("span", { class: "rich-sep", "aria-hidden": "true", text: "·" }), m] : [m]))) : null,
          book.genre ? el("span", { class: "rich-genre", text: book.genre }) : null]
        : [plain ? el("span", { class: "tbr-item-sub" }, ...(author && book.author
          ? [authorLink(book.author), ...(book.pages ? [` · ${pagesText(book.pages)}`] : [])] : [plain])) : null])),
    action);
}

// A row whose text is taller than its cover gives up its genre line.
function fitRich(root) {
  for (const text of root.querySelectorAll(".tbr-item.rich .tbr-item-text")) {
    const genre = text.querySelector(".rich-genre");
    if (!genre) continue;
    genre.hidden = false;
    const shown = [...text.children].filter((c) => !c.hidden);
    const used = shown.reduce((h, c) => h + c.getBoundingClientRect().height, 0) + (shown.length - 1) * 2;
    if (used > text.clientHeight + 0.5) genre.hidden = true;
  }
}
const fitRichSoon = (root) => { requestAnimationFrame(() => fitRich(root)); document.fonts?.ready?.then(() => fitRich(root)); };

// Add: the book goes on your list at once, and the page shows it there.
function addButton(book, key) {
  if (tbrHas(book)) {
    return el("span", { class: "tbr-added" }, checkIcon(), el("span", { text: "On your list" }));
  }
  const b = mtButton("Add", { cls: "pri tbr-act", key, icon: svgIcon(ICONS.plus, 14, 1.8) });
  b.addEventListener("click", () => addToTbr(book, b));
  return b;
}

// What add_to_tbr takes: the book, cut down to what the table allows.
function tbrParams(book) {
  return {
    p_title: book.title.trim().slice(0, 200),
    p_author: book.author?.trim().slice(0, 200) || null,
    p_pages: Number.isInteger(book.pages) && book.pages >= 1 && book.pages <= 20000 ? book.pages : null,
    p_description: book.description?.trim().slice(0, 5000) || null,
    p_cover_url: isCoverUrl(book.cover_url) ? book.cover_url : null,
    p_link: book.link && isHttps(book.link) && book.link.length <= 500 ? book.link : null,
    p_hc_url: book.hc_url?.startsWith("https://hardcover.app/") && book.hc_url.length <= 500 ? book.hc_url : null,
  };
}

// Put a book on your list and let everything that shows the list know.
// Answers { id } or { message }, the words for what went wrong.
async function saveToTbr(book) {
  const row = tbrParams(book);
  const { data, error } = await db.rpc("add_to_tbr", row);
  if (error || !data) {
    return { message: String(error?.message || "").includes("TOO_MANY") ? "Your list is full: 500 books is the most." : "Couldn't add it. Try again." };
  }
  state.tbr = [{ id: data, title: row.p_title, author: row.p_author, pages: row.p_pages, description: row.p_description,
    cover_url: row.p_cover_url, link: row.p_link, hc_url: row.p_hc_url, created_at: new Date().toISOString() },
    ...(state.tbr || []).filter((b) => b.id !== data)];
  tbrFresh.add(data);
  tbrChanged();
  return { id: data };
}

async function addToTbr(book, btn) {
  btn.disabled = true;
  tbrSays("");
  const res = await saveToTbr(book);
  if (res.message) {
    btn.disabled = false;
    tbrSays(res.message, true);
  }
}

// The book card's button: on your list or not, one tap each way. Adding it again later is as quick,
// so there is no second tap to confirm.
function tbrButton(book) {
  const on = tbrHas(book);
  const b = el("button", {
    class: "sheet-btn sheet-tbr" + (on ? " on" : ""), type: "button", "data-key": "sheet-tbr", "aria-pressed": String(on),
    "aria-label": on ? `${book.title} is on your TBR list. Remove it.` : `Add ${book.title} to your TBR list`,
  }, on ? checkIcon() : svgIcon(SYMBOLS.bookmark, 18, 1.8, "", 24), el("span", { text: on ? "On your TBR" : "Add to TBR" }));
  b.addEventListener("click", async () => {
    b.disabled = true;
    const row = (state.tbr || []).find((x) => tbrKey(x.title, x.author) === tbrKey(book.title, book.author));
    let problem;
    if (row) {
      const { error } = await db.rpc("remove_from_tbr", { p_id: row.id });
      problem = error ? "Couldn't take it off your list. Try again." : null;
      if (!problem) { state.tbr = state.tbr.filter((x) => x.id !== row.id); tbrChanged(); }
    } else problem = (await saveToTbr(book)).message || null;
    if (problem) { b.disabled = false; toast(problem); }
  });
  return b;
}

// Take it off the list: one tap, and the toast's Undo is the safety net (see listRemove).
function removeButton(book) {
  return listRemove(book, { key: `tbr-rm-${book.id}`, get: () => state.tbr, set: (v) => { state.tbr = v; },
    rpcOut: "remove_from_tbr", rpcIn: "add_to_tbr", ui: () => tbrUi, says: tbrSays, changed: tbrChanged });
}

// Take a book off a list (TBR or Read): one tap. The row folds away, siblings glide up, and the toast's Undo puts
// it back where it was. A fold is its own node animation, so removing several in a row never disturbs the others;
// the list repaints once the last one has finished.
let listFolding = 0;
function foldRow(row, open) {
  if (!row || reduceMotion.matches) return Promise.resolve();
  const h = row.offsetHeight;
  const gone = { height: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px", borderBottomWidth: "0px" };
  const here = { height: `${h}px`, opacity: 1 };
  row.style.overflow = "hidden";
  const anim = row.animate(open ? [gone, here] : [here, gone],
    { duration: 380, easing: CALM, fill: open ? "none" : "forwards" });
  return anim.finished.then(() => { if (open) row.style.overflow = ""; }, () => {});
}

function listRemove(book, L) {
  const b = el("button", { class: "tbr-rm", type: "button", "data-key": L.key, "aria-label": `Remove ${book.title} from your list` },
    svgIcon(PHOTO_ICONS.trash, 16, 1.4));
  b.addEventListener("click", async () => {
    b.disabled = true;
    L.says("");
    const idx = (L.get() || []).findIndex((x) => x.id === book.id);
    const row = b.closest(".tbr-item");
    const wasFocus = row?.contains(document.activeElement) || document.activeElement === document.body;
    const fold = foldRow(row, false);
    const { error } = await db.rpc(L.rpcOut, { p_id: book.id });
    if (error) {
      row?.getAnimations().forEach((a) => a.cancel());
      if (row) row.style.overflow = "";
      b.disabled = false;
      L.says("Couldn't remove it. Try again.", true);
      return;
    }
    listFolding++;
    const done = fold.then(() => {
      const next = row?.nextElementSibling || row?.previousElementSibling;
      L.set((L.get() || []).filter((x) => x.id !== book.id));
      row?.remove();
      if (wasFocus) next?.querySelector(".row-open")?.focus({ preventScroll: true });
      if (--listFolding === 0) L.changed();
      else if (L.ui()?.sub) L.ui().sub.textContent = L.get().length ? tbrCount(L.get().length) : "Nothing here yet";
    });
    toast(`Removed \u201c${book.title}\u201d`, { label: "Undo", run: async () => {
      await done;
      const { data, error: err } = await db.rpc(L.rpcIn, tbrParams(book));
      if (err || !data) { toast("Couldn't undo that. Try again."); return; }
      const list = (L.get() || []).filter((x) => x.id !== data);
      list.splice(Math.min(idx < 0 ? 0 : idx, list.length), 0, { ...book, id: data });
      L.set(list);
      L.changed();
      const back = L.ui()?.list.querySelector(`.tbr-item[data-id="${data}"]`);
      if (back) foldRow(back, true);
    } });
  });
  return b;
}

function paintTbrList() {
  const list = state.tbr;
  const title = el("h2", { id: "tbr-list-label", class: "mt-label", text: "On your list" });
  let body;
  if (list == null) body = el("p", { class: "tbr-empty", text: "Loading…" });
  else if (!list.length) {
    body = emptyState("book", "Nothing to read yet", null,
      { label: "Find a book", key: "tbr-find", onclick: () => tbrUi.input.focus() }, !!tbrUi.list.querySelector(".empty-state"));
  } else body = el("div", { class: "tbr-items" }, ...list.map((b) => tbrBookRow(b, removeButton(b), { fresh: tbrFresh.has(b.id), key: `tbr-card-${b.id}` })));
  tbrUi.list.replaceChildren(title, body);
}

// Books your clubs have suggested that aren't on your list yet, club by club.
async function loadTbrClubBooks() {
  const { data, error } = await db.from("books")
    .select("id,title,author,pages,description,link,cover_url,hc_url,club_id,added_by,created_at")
    .eq("status", "suggested").is("deleted_at", null).order("created_at", { ascending: false });
  if (error || !tbrUi) return;
  const mine = (b) => b.added_by === state.me;
  tbrClubBooks = state.clubs.filter((c) => !c.suspended)
    .map((club) => ({ club, books: data.filter((b) => b.club_id === club.id && !mine(b)) }))
    .filter((g) => g.books.length);
  paintTbr();
}

function paintTbrClubs() {
  const groups = (tbrClubBooks || [])
    .map((g) => ({ club: g.club, books: g.books.filter((b) => !tbrHas(b)) }))
    .filter((g) => g.books.length);
  if (!groups.length) { tbrUi.clubs.replaceChildren(); return; }
  tbrUi.clubs.replaceChildren(el("section", { class: "tbr-section", "aria-labelledby": "tbr-clubs-label" },
    el("h2", { id: "tbr-clubs-label", class: "mt-label", text: "Suggested in your clubs" }),
    ...groups.map((g) => el("div", { class: "tbr-club" },
      el("p", { class: "tbr-club-name", text: g.club.name }),
      el("div", { class: "tbr-items" }, ...g.books.map((b) => tbrBookRow(b, addButton(b, `tbr-add-${b.id}`), { key: `tbr-card-${b.id}` })))))));
}

/* Searching: Open Library for a title or an author, the book-from-link function for a pasted link. */

function onTbrSearch() {
  const text = tbrUi.input.value.trim();
  clearTimeout(tbrTimer);
  const seq = ++tbrSeq;
  tbrSays("");
  if (text.length < 3 && !isLinkText(text)) { tbrFound = null; paintTbrFound(); return; }
  tbrFound = { busy: true, list: tbrFound?.list || [], authors: tbrFound?.authors || [], note: "" };
  paintTbrFound();
  tbrTimer = setTimeout(() => searchTbr(text, seq), 350);
}

// Hardcover's answer to the words typed (the catalog-search Edge Function): { books, authors }, cut down to what
// the page shows, or null when it can't answer (not connected, down, or nothing found).
const hcBookUrl = (u) => (typeof u === "string" && u.startsWith("https://hardcover.app/") && u.length <= 500 ? u : null);
const cleanListed = (b) => ({
  title: String(b.title).slice(0, 200),
  author: typeof b.author === "string" ? b.author.slice(0, 200) : null,
  pages: Number.isInteger(b.pages) && b.pages >= 1 && b.pages <= 20000 ? b.pages : null,
  rating: typeof b.rating === "number" && b.rating > 0 && b.rating <= 5 ? b.rating : null,
  genre: typeof b.genre === "string" && b.genre ? b.genre.slice(0, 40) : null,
  cover_url: isCoverUrl(b.cover_url) ? b.cover_url : null,
  description: typeof b.description === "string" ? b.description.slice(0, 5000) : null,
  hc_url: hcBookUrl(b.hc_url),
  position: typeof b.position === "number" ? b.position : null,
});
async function findCatalog(text) {
  const { data, error } = await db.functions.invoke("catalog-search", { body: { q: text } });
  if (error || !data?.ok) return null;
  const books = (data.books || []).filter((b) => b?.title).map(cleanListed);
  const authors = (data.authors || []).filter((a) => a?.name && /^[\w-]+$/.test(a.slug || "")).map((a) => ({
    name: String(a.name).slice(0, 200), slug: a.slug, image: isCoverUrl(a.image) ? a.image : null,
    books_count: Number.isInteger(a.books_count) ? a.books_count : null,
    top_books: (a.top_books || []).filter((t) => typeof t === "string").slice(0, 3),
  }));
  return books.length || authors.length ? { books, authors } : null;
}

// What a typed title or pasted link finds: { list, note } (and { authors } from Hardcover on the To be read page). Used by the TBR page and by Profile's favourites.
async function findBooks(text, { links = true, catalog = false } = {}) {
  let list = [];
  let note = "";
  try {
    if (links && isLinkText(text)) {
      const url = text.match(/https?:\/\/\S+/)?.[0] || text;
      if (!BOOK_LINK.test(url)) note = "Only Goodreads and Hardcover links work here.";
      else {
        const { data, error } = await db.functions.invoke("book-from-link", { body: { url } });
        if (error || !data?.ok || !data.title) note = "Couldn't import that link. Try the title instead.";
        else list = [{ title: data.title, author: data.author || null, pages: data.pages || null, description: data.description || null,
          cover_url: data.cover_url || null, link: url, hc_url: data.hc_url || null }];
      }
    } else {
      // Hardcover first (authors, ratings, genres); Open Library when it can't answer.
      const found = catalog ? await findCatalog(text) : null;
      if (found) return { list: found.books, authors: found.authors, note: "" };
      const params = new URLSearchParams({ q: text, limit: "12", fields: "key,title,author_name,cover_i,number_of_pages_median" });
      const res = await fetch(`https://openlibrary.org/search.json?${params}`);
      if (!res.ok) throw new Error(String(res.status));
      const seen = new Set();
      for (const d of (await res.json()).docs || []) {
        if (!d.title) continue;
        const book = { title: d.title, author: d.author_name?.[0] || null,
          pages: Number.isInteger(d.number_of_pages_median) && d.number_of_pages_median > 0 ? d.number_of_pages_median : null,
          cover_url: Number.isInteger(d.cover_i) ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : null };
        const key = tbrKey(book.title, book.author);
        if (!seen.has(key)) { seen.add(key); list.push(book); }
      }
      // The ones with a cover first: they are the editions people know. The rest keep their order.
      list = [...list.filter((b) => b.cover_url), ...list.filter((b) => !b.cover_url)].slice(0, 6);
      if (!list.length) note = links ? "No books found. Try the author's name, or paste a Goodreads or Hardcover link." : "No books found. Try the author's name.";
    }
  } catch {
    note = "Couldn't search right now. Try again in a moment.";
  }
  return { list, note };
}

async function searchTbr(text, seq) {
  const { list, note, authors } = await findBooks(text, { catalog: true });
  if (seq !== tbrSeq || !tbrUi) return;
  tbrFound = { busy: false, list, authors: authors || [], note };
  paintTbrFound();
}

function paintTbrFound() {
  if (!tbrUi) return;
  const f = tbrFound;
  tbrUi.found.classList.toggle("busy", !!f?.busy);
  if (!f) { tbrUi.found.replaceChildren(); return; }
  const rows = f.list.map((b, i) => tbrBookRow(b, addButton(b, `tbr-found-${i}`), { key: `tbr-found-card-${i}` }));
  const authors = f.authors || [];
  const parts = [];
  if (authors.length) {
    parts.push(el("h2", { class: "mt-label tbr-found-label", text: "Authors" }), ...authors.map((a, i) => authorCard(a, i)));
    if (rows.length) parts.push(el("h2", { class: "mt-label tbr-found-label", text: "Books" }));
  }
  if (rows.length) parts.push(el("div", { class: "tbr-items tbr-results" }, ...rows));
  else if (!authors.length && f.note && !f.busy) parts.push(/^No books found/.test(f.note)
    ? emptyState("search", "No books found", f.note.replace("No books found. ", ""), null)
    : el("p", { class: "tbr-empty", text: f.note }));
  tbrUi.found.replaceChildren(...parts);
  fitRichSoon(tbrUi.found);
}

/* Authors: a card in the search results, and a page of their own with their series and other books. The page
   takes over the To be read page's place; Back puts the search and your place in it back as they were. */

// A round portrait from Hardcover, or the author's initials.
function authorAvatar(name, image, cls = "") {
  const ini = el("span", { text: initials(name) });
  const wrap = el("span", { class: `au-av ${cls}`.trim(), "aria-hidden": "true" }, ini);
  if (isCoverUrl(image)) {
    const img = el("img", { src: image, alt: "", decoding: "async" });
    img.addEventListener("load", () => wrap.classList.add("has-img"));
    img.addEventListener("error", () => img.remove());
    wrap.append(img);
  }
  return wrap;
}

function authorCard(a, i) {
  return el("button", { class: "au-card", type: "button", "data-key": `tbr-author-${i}`, "aria-label": `${a.name}: their books`, onclick: () => openAuthor(a) },
    authorAvatar(a.name, a.image),
    el("span", { class: "au-text" },
      el("span", { class: "au-name", text: a.name }),
      a.books_count ? el("span", { class: "au-sub", text: tbrCount(a.books_count) }) : null,
      a.top_books?.length ? el("span", { class: "au-top", text: a.top_books.join(", ") }) : null),
    chevronIcon());
}



// The author's page is a screen of its own over whatever is open (the To be read search, a book card, the
// book screen, a list): Back closes it and you are where you were.
function showAuthor(card, state) {
  clearTimeout(authorCloseTimer);
  authorView = { card, state, data: null, seq: ++authorSeq, focusKey: document.activeElement?.dataset?.key || null };
  authorEl.classList.remove("closing");
  paintAuthor();
  if (!authorEl.open) authorEl.showModal();
  authorBody.scrollTop = 0;
}

// From a card we already know: a search result.
function openAuthor(card) {
  showAuthor(card, "loading");
  loadAuthor();
}

// From a book's author name: Hardcover is asked who that is. Only an author whose name is exactly it counts, so a
// common name never opens the wrong person.
async function openAuthorNamed(name, series = null) {
  const known = authorSlugs.get(plainTitle(name));
  if (known) { authorSeriesTarget = series; return openAuthor(known); }
  showAuthor({ name, slug: null, image: null, books_count: null, top_books: [] }, "loading");
  authorSeriesTarget = series;
  const v = authorView;
  const found = await findCatalog(name);
  if (authorView !== v) return;
  const card = found?.authors.find((a) => plainTitle(a.name) === plainTitle(name));
  if (!card) { v.state = found ? "missing" : "error"; paintAuthor(); return; }
  authorSlugs.set(plainTitle(name), card);
  v.card = card;
  loadAuthor();
}

function closeAuthor() {
  if (!authorEl.open || authorEl.classList.contains("closing")) return;
  const focusKey = authorView?.focusKey;
  authorEl.classList.add("closing");
  authorCloseTimer = setTimeout(() => {
    authorEl.close();
    authorEl.classList.remove("closing");
    authorView = null;
    authorSlots = [];
    if (focusKey) document.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  }, reduceMotion.matches ? 150 : 200);
}
authorEl.addEventListener("cancel", (e) => { e.preventDefault(); closeAuthor(); });

// The name of an author as a link to their page (book cards, the book screen, lists).
function authorLink(name, cls = "") {
  const b = el("button", { class: `au-lnk ${cls}`.trim(), type: "button", "aria-haspopup": "dialog", "aria-label": `${name}: more books by this author` },
    el("span", { text: name }), svgIcon(ICONS.chev, 10, 2));
  b.addEventListener("click", (e) => { e.stopPropagation(); openAuthorNamed(name); });
  return b;
}

async function loadAuthor() {
  const v = authorView;
  if (!v) return;
  const { data, error } = await db.functions.invoke("catalog-search", { body: { author: v.card.slug } });
  if (authorView !== v) return;
  if (error || !data?.ok) { v.state = "error"; paintAuthor(); return; }
  v.data = {
    name: String(data.name || v.card.name).slice(0, 200),
    image: isCoverUrl(data.image) ? data.image : v.card.image,
    books_count: Number.isInteger(data.books_count) ? data.books_count : v.card.books_count,
    hc_url: typeof data.hc_url === "string" && data.hc_url.startsWith("https://hardcover.app/") ? data.hc_url : null,
    series: (data.series || []).filter((s) => s?.name && Array.isArray(s.books)).map((s) => ({ name: String(s.name).slice(0, 200), books: s.books.filter((b) => b?.title).map(cleanListed) })).filter((s) => s.books.length),
    standalone: (data.standalone || []).filter((b) => b?.title).map(cleanListed),
  };
  v.state = "ready";
  paintAuthor();
}

// One add control per book. In a row it is the usual Add button; on a shelf it is a round + on the cover,
// a check once the book is on your list.
function addSlot(book, kind, key) {
  const slot = el("span", { class: "add-slot" });
  const fill = () => slot.replaceChildren(kind === "shelf" ? quickAdd(book, key) : addButton(book, key));
  fill();
  authorSlots.push({ slot, fill });
  return slot;
}

function quickAdd(book, key) {
  if (tbrHas(book)) return el("span", { class: "qa on", role: "img", "aria-label": `${book.title} is on your list` }, checkIcon());
  const b = el("button", { class: "qa", type: "button", "data-key": key, "aria-label": `Add ${book.title} to your list` }, svgIcon(ICONS.plus, 16, 2));
  b.addEventListener("click", async () => {
    b.disabled = true;
    const res = await saveToTbr(book);
    if (res.message) { b.disabled = false; toast(res.message); }
  });
  return b;
}

function syncAuthor() {
  authorSlots = authorSlots.filter((s) => s.slot.isConnected);
  for (const s of authorSlots) s.fill();
}

function shelfItem(book, key) {
  const label = book.position != null ? `Book ${Number.isInteger(book.position) ? book.position : book.position}` : null;
  return el("div", { class: "shelf-item" },
    el("div", { class: "cw" },
      el("button", { class: "shelf-cover", type: "button", "aria-label": `${book.title}: details`, "aria-haspopup": "dialog", "data-key": `${key}-open`, onclick: () => openBookCard(book) },
        bookCover(book, "cover")),
      addSlot(book, "shelf", key)),
    el("span", { class: "shelf-note" },
      label ? el("b", { text: label }) : null,
      book.rating != null ? el("span", { class: "shelf-rating" }, `${oneDecimal(book.rating)} `, starSvg(11)) : null));
}

// Set when the page is opened from a series name: the page scrolls to that series once its books are in.
let authorSeriesTarget = null;
function seriesSection(s, n) {
  return el("section", { class: "se", "data-series": plainTitle(s.name) },
    el("div", { class: "se-head" }, el("h3", { text: s.name }), el("span", { class: "se-count", text: tbrCount(s.books.length) })),
    el("div", { class: "series-shelf" }, ...s.books.map((b, i) => shelfItem(b, `series-${n}-add-${i}`))));
}

function paintAuthor() {
  const v = authorView;
  if (!v) return;
  authorSlots = [];
  const name = v.data?.name || v.card.name;
  const count = v.data?.books_count ?? v.card.books_count;
  const back = el("button", { class: "mt-back", type: "button", "data-key": "author-back", onclick: closeAuthor },
    svgIcon(ICONS.back, 16, 1.7), el("span", { text: "Back" }));
  const sub = [count ? tbrCount(count) : null, v.data?.series.length ? `${v.data.series.length} series` : null].filter(Boolean).join(" · ");
  let body;
  if (v.state === "loading") body = el("p", { class: "tbr-empty au-wait", text: "Loading their books…" });
  else if (v.state === "missing") body = el("p", { class: "tbr-empty au-wait", text: `Couldn't find ${name} on Hardcover.` });
  else if (v.state === "error") {
    body = el("div", { class: "au-wait" }, el("p", { class: "tbr-empty", text: "Couldn't load their books right now." }),
      el("button", { class: "btn btn-quiet btn-sm", type: "button", onclick: () => { v.state = "loading"; paintAuthor(); v.card.slug ? loadAuthor() : openAuthorNamed(v.card.name); } }, "Try again"));
  } else {
    const d = v.data;
    body = el("div", { class: "au-body" },
      ...d.series.map((s, i) => seriesSection(s, i)),
      d.standalone.length ? el("section", { class: "se" },
        d.series.length ? el("h3", { class: "mt-label se-label", text: "Standalone" }) : null,
        el("div", { class: "tbr-items" }, ...d.standalone.map((b, i) => tbrBookRow(b, addSlot(b, "row", `author-add-${i}`), { author: false, key: `author-card-${i}` })))) : null,
      !d.series.length && !d.standalone.length ? el("p", { class: "tbr-empty", text: "No books found for them." }) : null,
      d.hc_url ? el("a", { class: "au-link", href: d.hc_url, target: "_blank", rel: "noopener noreferrer", text: "View on Hardcover" }) : null);
  }
  authorBody.replaceChildren(
    el("div", { class: "mt-top" }, back),
    el("div", { class: "mt-main" },
      el("div", { class: "au-hero" },
        authorAvatar(name, v.data?.image ?? v.card.image, "lg"),
        el("div", { class: "au-hero-text" },
          el("p", { class: "mt-label mt-gold", text: "Author" }),
          el("h1", { class: "au-title", id: "author-title", text: name }),
          sub ? el("p", { class: "au-count", text: sub }) : null)),
      body));
  fitRichSoon(authorBody);
  if (v.state === "ready" && authorSeriesTarget) {
    const sec = authorBody.querySelector(`.se[data-series="${CSS.escape(plainTitle(authorSeriesTarget))}"]`);
    authorSeriesTarget = null;
    if (sec) requestAnimationFrame(() => { authorBody.scrollTop = Math.max(0, sec.offsetTop - authorBody.offsetTop - 16); });
  }
}

/* Suggesting from your list: the button under the title field opens your TBR, and the book
   you pick fills in the form the way a search match does. */

function syncTbrPick() {
  $("tbr-pick-btn").hidden = !state.tbr?.length || !!state.editingId;
}

function openTbrPick() {
  const here = new Set(state.books.map((b) => tbrKey(b.title, b.author)));
  const list = state.tbr || [];
  let first = true;
  $("tbr-pick-list").replaceChildren(...list.map((book) => {
    // A book the club already has can't be suggested again.
    const taken = here.has(tbrKey(book.title, book.author));
    const checked = !taken && first;
    if (checked) first = false;
    const sub = [book.author, pagesText(book.pages)].filter(Boolean).join(" · ");
    return el("label", { class: "pick" + (taken ? " pick-off" : "") },
      el("input", { type: "radio", name: "tbr-pick", value: book.id, checked, disabled: taken }),
      bookCover(book, "cover cover-sm"),
      el("span", { class: "pick-text" },
        el("span", { class: "pick-title", text: book.title }),
        sub ? el("span", { class: "pick-author", text: sub }) : null,
        taken ? el("span", { class: "pick-author", text: "Already in this club" }) : null));
  }));
  const dialog = $("tbr-pick");
  dialog.returnValue = "";
  dialog.showModal();
  dialog.querySelector('input[name="tbr-pick"]:checked')?.focus();
}

function useTbrBook(book) {
  // Whatever was on its way for the old title is over.
  clearTimeout(lookupTimer);
  clearTimeout(linkTimer);
  form.lookupSeq++;
  form.linkSeq++;
  form.linking = false;
  setLooking(false);
  const pages = book.pages ? String(book.pages) : "";
  form.title.value = book.title;
  form.titleLen = book.title.length;
  form.author.value = book.author || "";
  form.pages.value = pages;
  form.description.value = book.description || "";
  form.filled = { author: book.author || null, pages: pages || null, description: book.description || null };
  form.cover = isCoverUrl(book.cover_url) ? book.cover_url : null;
  form.coverFromLink = !!form.cover?.startsWith("https://assets.hardcover.app/");
  form.coverFromSearch = !!form.cover && !form.coverFromLink;
  form.linkUrl = book.link || null;
  form.hcUrl = book.hc_url || null;
  form.hcFromMatch = !!book.hc_url;
  form.match = null;
  form.pickedBy = "match";
  form.coverKey = `${book.title}\n${book.author || ""}`;
  form.searchedTitle = book.title;
  statusText = "";
  $("f-pages-error").hidden = true;
  resetExtras();
  setDetails(true);
  showCover(book.author ? `by ${book.author}` : "");
  loadExtras();
  // A book with no page count needs one before it can be suggested.
  if (!book.pages && matchMedia("(hover: hover)").matches) form.pages.focus({ preventScroll: true });
}

$("tbr-pick-btn").addEventListener("click", openTbrPick);
$("tbr-pick-form").addEventListener("submit", (e) => {
  if (e.submitter?.value !== "ok") return;
  const picked = $("tbr-pick-form").querySelector('input[name="tbr-pick"]:checked');
  const book = picked && (state.tbr || []).find((b) => b.id === picked.value);
  if (book) queueMicrotask(() => useTbrBook(book));
  else e.preventDefault();
});
$("tbr-pick").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close("cancel");
});

/* ---------- swipe and long press on a suggestion ---------- */

// Swipe a card to the right and it goes on your TBR. Press and hold (or right-click, or the menu key)
// and a small menu offers what you can do with the book. The card follows the finger one to one and
// can be caught again while it settles. Swiping left is left out on purpose, until it has a use.

const SWIPE_COMMIT = 84;   // how far the card has to travel for letting go to count
const HOLD_MS = 450;       // how long a press lasts before the menu opens
const HOLD_SLOP = 8;       // how far a finger may drift and still be holding
const SETTLE_CARD = "cubic-bezier(0.32, 0.72, 0, 1)";
let cardGesture = null;    // the one touch being followed: { node, book, id, x0, y0, base, state, ... }
let menuLiftedAt = 0;       // when the finger that held a menu open lifted: a click right then is that lift, not a choice
let swallowClickUntil = 0; // the tap that ends a swipe or a hold must not also open the book
const settling = new WeakMap(); // card -> its return animation
// Things other than suggestion cards that open the same menu on a hold (a favourite cover on Profile):
// node -> { label, items() }. They have no swipe.
const holdMenus = new WeakMap();

// The bookmark that comes out from behind the card. It sits against the card's left edge and moves with it.
function swipeMark() {
  return el("span", { class: "swipe-mark", "aria-hidden": "true" },
    svgIcon(SYMBOLS.bookmark, 20, 1.7, "mark-add", 24),
    svgIcon("M5 12.5l4.5 4.5L19 7", 20, 2, "mark-have", 24));
}

function swipeOffset(node) {
  const t = getComputedStyle(node).translate;
  return t && t !== "none" ? parseFloat(t) || 0 : 0;
}

function cardGestures(node, book) {
  node.addEventListener("pointerdown", (e) => cardDown(e, node, book));
  node.addEventListener("pointermove", cardMove);
  node.addEventListener("pointerup", cardUp);
  node.addEventListener("pointercancel", cardCancel);
  node.addEventListener("contextmenu", (e) => cardContext(e, node, book));
  // Once the menu is up the finger is choosing a row, not scrolling the page behind it.
  node.addEventListener("touchmove", (e) => { if (cardGesture?.state === "menu" && e.cancelable) e.preventDefault(); }, { passive: false });
  node.addEventListener("click", (e) => {
    if (performance.now() < swallowClickUntil) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}

function cardDown(e, node, book) {
  if (cardGesture || e.pointerType === "mouse" || !e.isPrimary || e.target.closest(".rank-btn")) return;
  // Caught while it was still settling: pick it up where it is.
  const base = swipeOffset(node);
  const caught = base > 1 && node.classList.contains("swiping");
  if (caught) { settling.get(node)?.cancel(); node.style.translate = `${base}px 0`; }
  const g = cardGesture = { node, book, id: e.pointerId, x0: e.clientX, y0: e.clientY, base: caught ? base : 0,
    state: caught ? "swipe" : "wait", armed: false, lastX: e.clientX, lastT: e.timeStamp, vx: 0, timer: 0, raw: base };
  if (caught) beginSwipe(g, e);
  else {
    g.timer = setTimeout(() => holdFired(g), HOLD_MS);
    // A quick tap or the start of a scroll shouldn't flicker, so the card only sinks once it is a real hold.
    g.sink = setTimeout(() => { if (cardGesture === g && g.state === "wait") node.classList.add("pressing"); }, 140);
  }
}

function beginSwipe(g, e) {
  const { node, book } = g;
  g.state = "swipe";
  clearTimeout(g.timer);
  clearTimeout(g.sink);
  node.classList.remove("pressing");
  node.classList.remove("released");
  node.classList.add("swiping");
  node.classList.toggle("on-list", tbrHas(book));
  try { node.setPointerCapture(e.pointerId); } catch {}
  g.x0 = e.clientX;
}

function cardMove(e) {
  const g = cardGesture;
  if (!g || e.pointerId !== g.id) return;
  const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
  if (g.state === "wait") {
    if (Math.hypot(dx, dy) < HOLD_SLOP) return;
    clearTimeout(g.timer);
    clearTimeout(g.sink);
    g.node.classList.remove("pressing");
    // Mostly sideways and to the right: a swipe. Anything else is a scroll, or a swipe left, which does nothing yet.
    if (state.account && !holdMenus.has(g.node) && dx > 0 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      g.base = 0;
      beginSwipe(g, e); // counts from here, so the card never jumps to meet the finger
    } else g.state = "off";
    if (g.state !== "swipe") return;
  }
  if (g.state === "menu") return cardMenuHover(e);
  if (g.state !== "swipe") return;
  const raw = Math.max(0, g.base + e.clientX - g.x0);
  g.raw = raw;
  // One to one up to the point that counts, then a growing resistance.
  const x = raw <= SWIPE_COMMIT ? raw : SWIPE_COMMIT + rubber(raw - SWIPE_COMMIT);
  g.node.style.translate = `${x}px 0`;
  // The bookmark grows and brightens with the pull. Set on the mark itself, so no other part of the card restyles.
  const p = Math.min(1, x / SWIPE_COMMIT);
  const mark = g.node.querySelector(".swipe-mark");
  mark.style.opacity = Math.max(0, Math.min(1, p * 1.7 - 0.2)).toFixed(3);
  mark.style.scale = (0.55 + 0.45 * p).toFixed(3);
  const dt = e.timeStamp - g.lastT;
  if (dt > 0) g.vx = 0.8 * g.vx + 0.2 * ((e.clientX - g.lastX) / dt);
  g.lastX = e.clientX; g.lastT = e.timeStamp;
  const armed = raw >= SWIPE_COMMIT;
  if (armed !== g.armed) {
    g.armed = armed;
    g.node.classList.toggle("armed", armed);
    navigator.vibrate?.(8);
  }
}

function cardUp(e) {
  const g = cardGesture;
  if (!g || e.pointerId !== g.id) return;
  clearTimeout(g.timer);
  clearTimeout(g.sink);
  g.node.classList.remove("pressing");
  cardGesture = null;
  if (g.state === "menu") {
    cardMenuRelease(e, g); // a row under the finger when it lifts is chosen here, before the click that follows is ignored
    swallowClickUntil = performance.now() + 400;
    menuLiftedAt = performance.now();
  } else if (g.state === "swipe") {
    swallowClickUntil = performance.now() + 400;
    const x = swipeOffset(g.node);
    const flick = g.vx > 0.8 && x > 48;
    finishSwipe(g, g.armed || flick);
  }
}

function cardCancel(e) {
  const g = cardGesture;
  if (!g || e.pointerId !== g.id) return;
  clearTimeout(g.timer);
  clearTimeout(g.sink);
  g.node.classList.remove("pressing");
  cardGesture = null;
  if (g.state === "swipe") finishSwipe(g, false);
  // A menu that has opened stays: the browser cancelling the touch is not the person closing it.
}

function finishSwipe(g, commit) {
  const { node, book } = g;
  const x = swipeOffset(node);
  node.classList.remove("armed");
  node.classList.add("released");
  if (commit) {
    navigator.vibrate?.(12);
    node.classList.toggle("on-list", tbrHas(book));
    tbrFromCard(book);
  }
  const done = () => { node.classList.remove("swiping", "released"); node.style.translate = ""; node.querySelector(".swipe-mark").removeAttribute("style"); settling.delete(node); };
  if (reduceMotion.matches || x < 1) { done(); return; }
  const anim = node.animate([{ translate: `${x}px 0` }, { translate: "0px 0" }], { duration: 420, easing: SETTLE_CARD });
  settling.set(node, anim);
  node.style.translate = "0px 0"; // the animation owns it from here
  anim.finished.then(done, () => {}); // cancelled: someone caught it, and they take over
}

// What you did with a card: it is on your list, or it already was.
async function tbrFromCard(book) {
  if (tbrHas(book)) { toast("Already on your TBR"); return; }
  const res = await saveToTbr(book);
  if (res.message) { toast(res.message); return; }
  toast(`Added “${book.title}” to your TBR`, { label: "Undo", run: () => undoTbr(res.id) });
}

async function undoTbr(id) {
  const { error } = await db.rpc("remove_from_tbr", { p_id: id });
  if (error) { toast("Couldn't undo that. Try again."); return; }
  state.tbr = (state.tbr || []).filter((b) => b.id !== id);
  tbrChanged();
}

/* The menu. */

let cardMenu = null; // { node, menu, scrim, items, keyboard }

function holdFired(g) {
  if (cardGesture !== g || g.state !== "wait") return;
  g.state = "menu";
  clearTimeout(g.sink);
  navigator.vibrate?.(10);
  openCardMenu(g.node, g.book, { x: g.x0, y: g.y0 });
}

function cardContext(e, node, book) {
  e.preventDefault();
  if (cardMenu) return;
  // A touch that held long enough has its menu already; this is the mouse or the menu key.
  if (e.pointerType === "touch" || e.pointerType === "pen" || cardGesture) return;
  const keyboard = e.pointerType === "";
  const r = node.getBoundingClientRect();
  openCardMenu(node, book, keyboard ? { x: r.left + 24, y: r.top + r.height / 2 } : { x: e.clientX, y: e.clientY }, { keyboard });
}

function cardMenuItems(book) {
  const items = [];
  if (state.account) {
    const has = tbrHas(book);
    items.push({ key: "tbr", label: has ? "On your TBR" : "Add to my TBR", icon: has ? "M5 12.5l4.5 4.5L19 7" : SYMBOLS.bookmark, off: has, run: () => tbrFromCard(book) });
  }
  if (state.canWrite && !isMine(book)) {
    const rank = myRanking().indexOf(book.id) + 1;
    items.push(rank
      ? { key: "top3", label: `Number ${rank} in your top 3`, icon: SYMBOLS.star, run: openRankSheet }
      : { key: "top3", label: "Add to my top 3", icon: SYMBOLS.star, run: () => addToRanking(book.id) });
  }
  if (canEdit(book) && book.status === "suggested") items.push(coverItem(book));
  items.push({ key: "open", label: "Open details", icon: SYMBOLS.book, run: () => openSheet(book.id) });
  const hc = hardcoverLink(book);
  items.push({ key: "hardcover", label: hc.text, icon: "M7 17 17 7M8 7h9v9", href: hc.href });
  return items;
}

function openCardMenu(node, book, at, { keyboard = false } = {}) {
  closeCardMenu({ instant: true });
  const custom = holdMenus.get(node);
  const items = custom ? custom.items() : cardMenuItems(book);
  const scrim = el("div", { class: "press-scrim" });
  const menu = el("div", { class: "press-menu" + (keyboard ? " instant" : ""), role: "menu", "aria-label": custom?.label ?? `Options for ${book.title}` },
    ...items.map((it) => {
      const props = { class: "press-item" + (it.off ? " off" : "") + (it.danger ? " danger" : ""), role: "menuitem", "data-key": `press-${it.key}`, tabindex: "-1" };
      const inner = [svgIcon(it.icon, 18, 1.7, "", it.grid || 24), el("span", { text: it.label })];
      if (it.href) return el("a", { ...props, href: it.href, target: "_blank", rel: "noopener noreferrer", onclick: () => closeCardMenu() }, ...inner);
      return el("button", { ...props, type: "button", "aria-disabled": it.off ? "true" : null, onclick: () => {
        if (it.off || performance.now() - menuLiftedAt < 250) return; // the click that ends a hold is not a choice
        closeCardMenu();
        requestAnimationFrame(it.run);
      } }, ...inner);
    }));
  // Inside an open sheet the menu has to join it: a modal dialog sits above anything left on the page.
  const host = node.closest("dialog[open]");
  (host || document.body).append(scrim, menu);
  // Popovers go to the top layer, above the sheet and free of its transform, so the menu and the dim cover the screen.
  if (host) for (const n of [scrim, menu]) { n.popover = "manual"; n.showPopover(); }
  node.classList.remove("pressing");
  node.classList.add("held");

  // Below the card if there is room, otherwise above it, and always on the screen.
  const r = node.getBoundingClientRect();
  const w = menu.offsetWidth, h = menu.offsetHeight;
  const room = innerHeight - r.bottom - (document.body.classList.contains("has-topbar") ? 96 : 12);
  const above = room < h + 10 && r.top > h + 18;
  const left = Math.max(12, Math.min(innerWidth - w - 12, at.x - 36));
  const top = Math.max(12, Math.min(innerHeight - h - 12, above ? r.top - h - 10 : r.bottom + 10));
  Object.assign(menu.style, { left: `${left}px`, top: `${top}px`, transformOrigin: `${Math.max(16, at.x - left)}px ${above ? "100%" : "0"}` });

  cardMenu = { node, menu, scrim, items, keyboard, hot: null, at };
  scrim.addEventListener("pointerdown", (e) => { e.preventDefault(); closeCardMenu({ focus: true }); });
  scrim.addEventListener("contextmenu", (e) => e.preventDefault());
  menu.addEventListener("keydown", cardMenuKey);
  menu.addEventListener("contextmenu", (e) => e.preventDefault());
  addEventListener("scroll", cardMenuScroll, { passive: true, once: true });
  if (keyboard) menu.querySelector(".press-item:not(.off)")?.focus({ preventScroll: true });
}

function cardMenuScroll() { closeCardMenu(); }

function closeCardMenu({ instant = false, focus = false } = {}) {
  const m = cardMenu;
  if (!m) return;
  cardMenu = null;
  removeEventListener("scroll", cardMenuScroll);
  m.node.classList.remove("held");
  if (focus || m.keyboard) (m.node.querySelector(".card-open") || m.node).focus({ preventScroll: true });
  const gone = () => { m.menu.remove(); m.scrim.remove(); };
  if (instant || m.keyboard || reduceMotion.matches) { gone(); return; }
  m.menu.classList.add("leaving");
  m.scrim.classList.add("leaving");
  m.menu.style.pointerEvents = "none";
  setTimeout(gone, 130);
}

function cardMenuKey(e) {
  const m = cardMenu;
  if (!m) return;
  const rows = [...m.menu.querySelectorAll(".press-item:not(.off)")];
  const i = rows.indexOf(document.activeElement);
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeCardMenu({ focus: true }); }
  else if (e.key === "ArrowDown") { e.preventDefault(); rows[(i + 1) % rows.length]?.focus({ preventScroll: true }); }
  else if (e.key === "ArrowUp") { e.preventDefault(); rows[(i - 1 + rows.length) % rows.length]?.focus({ preventScroll: true }); }
  else if (e.key === "Tab") { e.preventDefault(); closeCardMenu({ focus: true }); }
}

// The finger is still down after the menu opened: sliding onto a row lights it, and letting go there picks it.
function rowUnder(e) {
  return document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".press-item") || null;
}
function cardMenuHover(e) {
  const m = cardMenu;
  if (!m) return;
  const row = rowUnder(e);
  if (row === m.hot) return;
  m.hot?.classList.remove("hot");
  m.hot = row && !row.classList.contains("off") ? row : null;
  m.hot?.classList.add("hot");
  if (m.hot) navigator.vibrate?.(6);
}
function cardMenuRelease(e, g) {
  const m = cardMenu;
  if (!m) return;
  const moved = Math.hypot(e.clientX - g.x0, e.clientY - g.y0) > 12;
  const row = moved ? rowUnder(e) : null;
  m.hot?.classList.remove("hot");
  if (row && !row.classList.contains("off")) row.click();
}

onKey("Escape", (e) => { if (cardMenu) e.preventDefault(); closeCardMenu({ focus: true }); }); // the sheet under it stays open

// A redraw that takes the card away (it was suggested, started or removed) takes its menu with it.
afterRender.push(() => { if (cardMenu && !cardMenu.node.isConnected) closeCardMenu({ instant: true }); });

/* ---------- your Read list ---------- */

// Books you have already read, kept on your account, so they follow you into every club. It opens
// from Your clubs as a page beside the TBR, filled the same way: search for a book, paste a
// Goodreads or Hardcover link, or add one a club of yours has read. A book on it that one of your
// clubs suggests shows as read for you; the database sets that mark (`supabase/migrations/20261215000700_read-list.sql`).
// People in your clubs see the list when they open you from Members.
const readEl = byId("readlist");
const readBody = byId("readlist-body");
const readHas = (book) => (state.readList || []).some((b) => tbrKey(b.title, b.author) === tbrKey(book.title, book.author));

let readUi = null;
let readFound = null;     // null: nothing searched; else { busy, list, note }
let readClubBooks = null; // books your clubs have read: { club, books } for each club
let readFresh = new Set(); // ids that just joined the list, so they ease in
let readSeq = 0;
let readTimer = 0;
let readIds = "";
let readCloseTimer = 0;

async function loadReadList() {
  if (!state.account) return;
  const { data, error } = await db.from("read_list_books").select(TBR_COLS).order("created_at", { ascending: false });
  // Before the SQL has run (or offline) the list is simply not there.
  if (error) return;
  state.readList = data;
  readChanged();
}

// The list changed: the row on Your clubs and the page follow.
function readChanged() {
  const ids = (state.readList || []).map((b) => b.id).join();
  if (ids !== readIds) {
    readIds = ids;
    if (!state.club && !homeEl.hidden) renderHome();
  }
  if (readEl.open) paintRead();
}

// The row on Your clubs, under the TBR.
function readListTile() {
  return el("button", { class: "tbr-row", type: "button", "data-key": "read-open", "aria-haspopup": "dialog", onclick: openRead },
    el("span", { class: "tbr-row-icon" }, svgIcon(ICONS.check, 18, 1.8)),
    el("span", { class: "tbr-row-text" }, el("b", { text: "Books you've read" })),
    chevronIcon());
}

// A full-screen page closing: the content goes, then the colour lifts off.
function closePage(dialog, done) {
  if (!dialog.open || dialog.classList.contains("closing")) return;
  dialog.classList.add("closing");
  return setTimeout(() => {
    dialog.close();
    dialog.classList.remove("closing");
    done?.();
  }, reduceMotion.matches ? 150 : 200);
}

function openRead() {
  if (!state.account) return;
  readFound = null;
  readClubBooks = null;
  readFresh = new Set();
  clearTimeout(readTimer);
  readSeq++;
  readEl.classList.remove("closing");
  buildRead();
  if (!readEl.open) readEl.showModal();
  readBody.scrollTop = 0;
  paintRead();
  loadReadList();
  loadReadClubBooks();
}

function closeRead() {
  clearTimeout(readTimer);
  readSeq++;
  const t = closePage(readEl, () => {
    readUi = null;
    document.querySelector('[data-key="read-open"]')?.focus({ preventScroll: true });
  });
  if (t) readCloseTimer = t;
}
readEl.addEventListener("cancel", (e) => { e.preventDefault(); closeRead(); });

// Built once per visit; searching and adding repaint only their own part, so the field you are
// typing in is never replaced.
function buildRead() {
  clearTimeout(readCloseTimer);
  const input = el("input", { id: "read-search", class: "tbr-input", type: "text", enterkeyhint: "search", autocomplete: "off", autocapitalize: "off", spellcheck: "false",
    maxlength: "300", placeholder: "Search by title or author, or paste a link", "aria-label": "Search for a book you've read" });
  input.addEventListener("input", onReadSearch);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); onReadSearch(); } });
  readUi = {
    input,
    sub: el("p", { class: "tbr-sub" }),
    msg: el("p", { class: "tbr-msg", role: "status", "aria-live": "polite" }),
    found: el("div", { class: "tbr-found" }),
    list: el("section", { class: "tbr-section", "aria-labelledby": "read-list-label" }),
    clubs: el("div", { class: "tbr-clubs" }),
  };
  const back = el("button", { class: "mt-back", type: "button", "data-key": "read-back", onclick: closeRead },
    svgIcon(ICONS.back, 16, 1.7), el("span", { text: "Your clubs" }));
  readBody.replaceChildren(
    el("div", { class: "mt-top" }, back),
    el("div", { class: "mt-main" },
      el("div", { class: "tbr-hero" },
        el("p", { class: "mt-label mt-gold", text: "Your list" }),
        el("h1", { id: "readlist-title", class: "tbr-title", text: "Read" }),
        readUi.sub,
        el("p", { class: "tbr-note", text: "People in your clubs can see this list on your profile." })),
      el("div", { class: "tbr-search" }, input, readUi.msg),
      readUi.found,
      readUi.list,
      readUi.clubs));
}

function paintRead() {
  if (!readUi) return;
  const list = state.readList;
  const focusKey = readBody.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;
  readUi.sub.textContent = list == null ? "" : list.length ? tbrCount(list.length) : "";
  paintReadFound();
  paintReadList();
  paintReadClubs();
  readFresh = new Set();
  if (focusKey) readBody.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

function readSays(text, isError = false) {
  if (!readUi) return;
  readUi.msg.textContent = text;
  readUi.msg.classList.toggle("error", isError);
}

function readAddButton(book, key) {
  if (readHas(book)) return el("span", { class: "tbr-added" }, checkIcon(), el("span", { text: "On your list" }));
  const b = mtButton("Add", { cls: "pri tbr-act", key, icon: svgIcon(ICONS.plus, 14, 1.8) });
  b.addEventListener("click", () => addToReadList(book, b));
  return b;
}

async function addToReadList(book, btn) {
  btn.disabled = true;
  readSays("");
  const row = {
    p_title: book.title.trim().slice(0, 200),
    p_author: book.author?.trim().slice(0, 200) || null,
    p_pages: Number.isInteger(book.pages) && book.pages >= 1 && book.pages <= 20000 ? book.pages : null,
    p_description: book.description?.trim().slice(0, 5000) || null,
    p_cover_url: isCoverUrl(book.cover_url) ? book.cover_url : null,
    p_link: book.link && isHttps(book.link) && book.link.length <= 500 ? book.link : null,
    p_hc_url: book.hc_url?.startsWith("https://hardcover.app/") && book.hc_url.length <= 500 ? book.hc_url : null,
  };
  const { data, error } = await db.rpc("add_to_read_list", row);
  if (error || !data) {
    btn.disabled = false;
    readSays(String(error?.message || "").includes("TOO_MANY") ? "Your list is full: 1,000 books is the most." : "Couldn't add it. Try again.", true);
    return;
  }
  state.readList = [{ id: data, title: row.p_title, author: row.p_author, pages: row.p_pages, description: row.p_description,
    cover_url: row.p_cover_url, link: row.p_link, hc_url: row.p_hc_url, created_at: new Date().toISOString() },
    ...(state.readList || []).filter((b) => b.id !== data)];
  readFresh.add(data);
  readChanged();
  // The database has now marked any open book of yours in a club that matches; the club pages read it when opened.
}

// Same for the Read list.
function readRemoveButton(book) {
  return listRemove(book, { key: `read-rm-${book.id}`, get: () => state.readList, set: (v) => { state.readList = v; },
    rpcOut: "remove_from_read_list", rpcIn: "add_to_read_list", ui: () => readUi, says: readSays, changed: readChanged });
}

function paintReadList() {
  const list = state.readList;
  const title = el("h2", { id: "read-list-label", class: "mt-label", text: "On your list" });
  let body;
  if (list == null) body = el("p", { class: "tbr-empty", text: "Loading…" });
  else if (!list.length) {
    body = emptyState("read", "No books read yet", null,
      { label: "Find a book", key: "read-find", onclick: () => readUi.input.focus() }, !!readUi.list.querySelector(".empty-state"));
  } else body = el("div", { class: "tbr-items" }, ...list.map((b) => tbrBookRow(b, readRemoveButton(b), { fresh: readFresh.has(b.id) })));
  readUi.list.replaceChildren(title, body);
}

// Books your clubs have read that aren't on your list yet, club by club, newest first.
async function loadReadClubBooks() {
  const { data, error } = await db.from("books")
    .select("id,title,author,pages,description,link,cover_url,hc_url,club_id,finished_at")
    .eq("status", "read").is("deleted_at", null).order("finished_at", { ascending: false });
  if (error || !readUi) return;
  readClubBooks = state.clubs.filter((c) => !c.suspended)
    .map((club) => ({ club, books: data.filter((b) => b.club_id === club.id) }))
    .filter((g) => g.books.length);
  paintRead();
}

function paintReadClubs() {
  const groups = (readClubBooks || [])
    .map((g) => ({ club: g.club, books: g.books.filter((b) => !readHas(b)).slice(0, 8) }))
    .filter((g) => g.books.length);
  if (!groups.length) { readUi.clubs.replaceChildren(); return; }
  readUi.clubs.replaceChildren(el("section", { class: "tbr-section", "aria-labelledby": "read-clubs-label" },
    el("h2", { id: "read-clubs-label", class: "mt-label", text: "Read in your clubs" }),
    ...groups.map((g) => el("div", { class: "tbr-club" },
      el("p", { class: "tbr-club-name", text: g.club.name }),
      el("div", { class: "tbr-items" }, ...g.books.map((b) => tbrBookRow(b, readAddButton(b, `read-add-${b.id}`))))))));
}

function onReadSearch() {
  const text = readUi.input.value.trim();
  clearTimeout(readTimer);
  const seq = ++readSeq;
  readSays("");
  if (text.length < 3 && !isLinkText(text)) { readFound = null; paintReadFound(); return; }
  readFound = { busy: true, list: readFound?.list || [], note: "" };
  paintReadFound();
  readTimer = setTimeout(async () => {
    const { list, note } = await findBooks(text);
    if (seq !== readSeq || !readUi) return;
    readFound = { busy: false, list, note };
    paintReadFound();
  }, 350);
}

function paintReadFound() {
  if (!readUi) return;
  const f = readFound;
  readUi.found.classList.toggle("busy", !!f?.busy);
  if (!f) { readUi.found.replaceChildren(); return; }
  const rows = f.list.map((b, i) => tbrBookRow(b, readAddButton(b, `read-found-${i}`)));
  readUi.found.replaceChildren(...(rows.length ? [el("div", { class: "tbr-items tbr-results" }, ...rows)]
    : f.note && !f.busy ? [/^No books found/.test(f.note)
      ? emptyState("search", "No books found", f.note.replace("No books found. ", ""), null)
      : el("p", { class: "tbr-empty", text: f.note })] : []));
}

/* ---------- sorting the suggestions ---------- */

// Most recently added first unless this device chose otherwise. Never by votes: rankings stay private.
const SORTS = [
  { key: "newest", label: "Recently added" },
  { key: "pages", label: "By pages" },
  { key: "az", label: "A to Z" },
];
const SORT_KEY = "suggestion-sort";
let sortBy = (() => {
  try { const k = localStorage.getItem(SORT_KEY); return SORTS.some((s) => s.key === k) ? k : "newest"; } catch { return "newest"; }
})();

function sortSuggestions(list) {
  const newest = (a, b) => b.created_at.localeCompare(a.created_at);
  const by = {
    newest,
    // Shortest to longest. Books without a page count go last: we can't place them.
    pages: (a, b) => (a.pages || Infinity) - (b.pages || Infinity) || newest(a, b),
    az: (a, b) => a.title.localeCompare(b.title, "en", { sensitivity: "base", numeric: true }) || newest(a, b),
  }[sortBy];
  return list.sort(by);
}

const sortLabel = el("span", { class: "sort-label" });
const sortBtn = el("button", {
  class: "btn btn-quiet btn-sm sort-btn", type: "button", "aria-haspopup": "menu", "aria-expanded": "false",
  onclick: () => (sortMenu.classList.contains("open") ? closeSortMenu() : openSortMenu()),
}, sortLabel, el("span", { class: "sort-caret", "aria-hidden": "true" }),
  // On a phone the label gives way to an icon, so the tabs beside it have room.
  svgIcon("M3 4.5h10M5 8h6M7 11.5h2", 18, 1.4, "sort-icon"));
const sortMenu = el("div", { class: "sort-menu", role: "menu", "aria-label": "Sort suggestions" },
  ...SORTS.map((s) => el("button", {
    class: "sort-item", type: "button", role: "menuitemradio", "data-sort": s.key, tabindex: "-1",
    onclick: () => chooseSort(s.key),
  }, el("span", { text: s.label }), checkIcon())));
const sortWrap = el("div", { class: "sort", hidden: true }, sortBtn, sortMenu);
byId("board-tools").append(sortWrap);

function syncSort() {
  const current = SORTS.find((s) => s.key === sortBy);
  sortLabel.textContent = current.label;
  sortBtn.setAttribute("aria-label", `Sort suggestions: ${current.label}`);
  for (const item of sortMenu.children) item.setAttribute("aria-checked", String(item.dataset.sort === sortBy));
}
syncSort();

function openSortMenu() {
  sortMenu.classList.add("open");
  sortBtn.setAttribute("aria-expanded", "true");
  sortMenu.querySelector('[aria-checked="true"]').focus({ preventScroll: true });
}
function closeSortMenu(refocus = true) {
  if (!sortMenu.classList.contains("open")) return;
  sortMenu.classList.remove("open");
  sortBtn.setAttribute("aria-expanded", "false");
  if (refocus && sortWrap.contains(document.activeElement)) sortBtn.focus({ preventScroll: true });
}
function chooseSort(key) {
  closeSortMenu();
  if (key === sortBy) return;
  sortBy = key;
  try { localStorage.setItem(SORT_KEY, key); } catch {}
  syncSort();
  // A plain re-render: the cards slide to their new places on their own.
  if (!firstPaint) render();
}

sortMenu.addEventListener("keydown", (e) => {
  const items = [...sortMenu.children];
  const i = items.indexOf(document.activeElement);
  const go = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[e.key];
  if (go != null) { e.preventDefault(); items[(go + items.length) % items.length].focus(); }
  else if (e.key === "Tab") closeSortMenu(false);
});
document.addEventListener("pointerdown", (e) => { if (!sortWrap.contains(e.target)) closeSortMenu(false); });
onKey("Escape", () => closeSortMenu());
// Sorting one book is no sorting at all.

/* ---------- finding a suggestion ---------- */

// A big club collects many suggestions. From six up, a magnifier opens a field over the tab row
// and the cards narrow as you type. Closing it, by any way, brings every card back.
const FIND_MIN = 6;
let findQuery = "";
let findOpen = false;
// Case and accents don't matter: "garcia" finds García Márquez.
const plainText = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function findFilter(list) {
  const words = plainText(findQuery).split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((b) => { const hay = plainText(`${b.title} ${b.author}`); return words.every((w) => hay.includes(w)); });
}

const clubFind = el("input", {
  class: "sf-input", type: "text", inputmode: "search", enterkeyhint: "search", autocomplete: "off", autocapitalize: "off",
  spellcheck: "false", placeholder: "Title or author", "aria-label": "Find a suggestion", "aria-controls": "board",
});
const findClose = el("button", { class: "sf-close", type: "button", "aria-label": "Close search", onclick: () => closeClubFind() },
  svgIcon("M4 4l8 8M12 4l-8 8", 16, 1.5));
const findBox = el("div", { class: "sf", role: "search", inert: true },
  svgIcon("M7 12.2a5.2 5.2 0 1 0 0-10.4 5.2 5.2 0 0 0 0 10.4zM10.8 10.8l3.4 3.4", 18, 1.4, "sf-glass"), clubFind, findClose);
const findNote = el("p", { class: "sf-note", role: "status", hidden: true });
const clubFindBtn = el("button", {
  class: "btn btn-quiet btn-sm sf-btn", type: "button", "aria-label": "Find a suggestion", "aria-expanded": "false",
  hidden: true, onclick: () => (findOpen ? closeClubFind() : openClubFind()),
}, svgIcon("M7 12.2a5.2 5.2 0 1 0 0-10.4 5.2 5.2 0 0 0 0 10.4zM10.8 10.8l3.4 3.4", 18, 1.4));
byId("board-tools").prepend(clubFindBtn);
const findHead = byId("board-tools").parentElement;
findHead.append(findBox);
findHead.after(findNote);

// The field stops where the buttons begin, so they stay in reach.
function placeFind() {
  const head = findHead.getBoundingClientRect();
  findBox.style.right = `${Math.max(0, head.right - clubFindBtn.getBoundingClientRect().left - 4)}px`;
}
addEventListener("resize", () => { if (findOpen) placeFind(); });

// Cards that drop out fade where they stood while the rest glide up on their own.
const ghosts = new Set();
function applyFind() {
  const was = new Map();
  if (!reduceMotion.matches) for (const n of $("board").children) was.set(n.dataset.id, n.getBoundingClientRect());
  const old = [...$("board").children];
  render();
  if (!reduceMotion.matches) {
    const kept = new Set([...$("board").children].map((n) => n.dataset.id));
    for (const n of old) {
      const r = was.get(n.dataset.id);
      if (kept.has(n.dataset.id) || !r || !r.width || r.bottom < 0 || r.top > innerHeight) continue;
      const g = n.cloneNode(true);
      for (const x of [g, ...g.querySelectorAll("[data-key]")]) x.removeAttribute("data-key");
      g.removeAttribute("data-id");
      g.setAttribute("aria-hidden", "true");
      g.inert = true;
      g.classList.add("sf-ghost");
      Object.assign(g.style, { left: `${r.left + scrollX}px`, top: `${r.top + scrollY}px`, width: `${r.width}px`, height: `${r.height}px` });
      document.body.append(g);
      ghosts.add(g);
      const done = () => { ghosts.delete(g); g.remove(); };
      g.animate({ opacity: [1, 0], transform: ["none", "scale(0.97)"] }, { duration: 260, easing: CALM }).onfinish = done;
    }
  }
  const left = findFilter(suggestions()).length;
  const none = findQuery.trim() && !left;
  if (none) {
    findNote.replaceChildren(`Nothing matches \u201c${findQuery.trim()}\u201d `,
      el("button", { class: "sf-clear", type: "button", text: "Clear", onclick: () => { clubFind.value = ""; setFind(""); clubFind.focus({ preventScroll: true }); } }));
  } else findNote.replaceChildren();
  if (none && findNote.hidden && !reduceMotion.matches) findNote.animate({ opacity: [0, 1], transform: ["translateY(-4px)", "none"] }, { duration: 380, easing: CALM });
  findNote.hidden = !none;
}
function setFind(q) {
  if (q === findQuery) return;
  findQuery = q;
  applyFind();
}

function openClubFind() {
  if (findOpen) return;
  closeSortMenu(false);
  findOpen = true;
  placeFind();
  findBox.inert = false;
  findHead.classList.add("finding");
  findBox.classList.add("open");
  clubFindBtn.setAttribute("aria-expanded", "true");
  clubFind.focus({ preventScroll: true });
}
function closeClubFind(refocus = true, redraw = refocus) {
  if (!findOpen) return;
  const had = findBox.contains(document.activeElement);
  findOpen = false;
  findBox.classList.remove("open");
  findHead.classList.remove("finding");
  findBox.inert = true;
  clubFindBtn.setAttribute("aria-expanded", "false");
  clubFind.value = "";
  if (refocus && had) clubFindBtn.focus({ preventScroll: true });
  if (findQuery) { findQuery = ""; if (redraw) applyFind(); }
}
clubFind.addEventListener("input", () => setFind(clubFind.value));
// Enter puts the keyboard away and keeps the list narrowed.
clubFind.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); clubFind.blur(); } });
onKey("Escape", (e) => { if (findOpen && (findBox.contains(document.activeElement) || document.activeElement === clubFindBtn)) { e.preventDefault(); closeClubFind(); } });
afterRender.push(() => {
  const show = suggestions().length >= FIND_MIN && !candidatesView;
  if (!show) closeClubFind(false, true);
  clubFindBtn.hidden = !show;
});

/* ---------- start ---------- */

async function signIn() {
  const { data: { session } } = await db.auth.getSession();
  if (session?.user) return session.user;
  const { data, error } = await db.auth.signInAnonymously();
  if (error) throw error;
  return data.user;
}

/* ---------- looks ---------- */

const THEMES = ["paper", "sage", "midnight", "editorial"];
const THEME_NAMES = { paper: "Paper", sage: "Sage", midnight: "Midnight", editorial: "Editorial" };
const systemDark = matchMedia("(prefers-color-scheme: dark)");

function savedTheme() {
  try { return localStorage.getItem("theme"); } catch { return null; }
}

// The address wins, then a look chosen on this device, then the device's
// dark mode (so the page isn't bright at night), then the site's setting.
function pickTheme() {
  const asked = new URLSearchParams(location.search).get("theme");
  if (THEMES.includes(asked)) return asked;
  const saved = savedTheme();
  if (THEMES.includes(saved)) return saved;
  if (systemDark.matches) return "midnight";
  return THEMES.includes(CONFIG.theme) ? CONFIG.theme : "paper";
}

function setTheme(theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  // Phone browsers tint their own bar with this, so it reads as part of the page.
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) meta = document.head.appendChild(el("meta", { name: "theme-color" }));
  meta.content = getComputedStyle(root).getPropertyValue("--bg").trim();
  for (const item of document.querySelectorAll(".theme-item")) {
    item.setAttribute("aria-checked", String(item.dataset.pick === theme));
  }
}

function applyTheme() {
  setTheme(pickTheme());
  buildThemePicker();
}
systemDark.addEventListener("change", () => setTheme(pickTheme()));

const themeBtn = el("button", {
  class: "theme-btn", type: "button", "aria-label": "Choose a look",
  "aria-haspopup": "menu", "aria-expanded": "false", "aria-controls": "theme-menu",
});
themeBtn.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 3a7 7 0 0 1 0 14z" fill="currentColor"/></svg>';
const themeMenu = el("div", { id: "theme-menu", class: "theme-menu", role: "menu", "aria-label": "Look" });
const themeItems = () => [...themeMenu.querySelectorAll(".theme-item")];

function buildThemePicker() {
  const current = document.documentElement.dataset.theme;
  for (const theme of THEMES) {
    themeMenu.append(el("button", {
      class: "theme-item", type: "button", role: "menuitemradio", tabindex: "-1",
      "data-pick": theme, "aria-checked": String(theme === current),
      onclick: () => chooseTheme(theme),
      // The pointer and the keyboard share one highlight.
      onpointerenter: (e) => e.currentTarget.focus(),
    },
    // The swatch carries the theme itself, so it shows that theme's own colours.
    el("span", { class: "theme-swatch", "data-theme": theme, "aria-hidden": "true" }),
    el("span", { class: "theme-name", text: THEME_NAMES[theme] })));
  }
  themeBtn.addEventListener("click", () => (themeMenuOpen() ? closeThemeMenu() : openThemeMenu()));
  $("top-slot").append(el("span", { class: "theme-pick" }, themeBtn, themeMenu));
}

const themeMenuOpen = () => themeMenu.classList.contains("open");

function openThemeMenu() {
  themeMenu.classList.add("open");
  themeBtn.setAttribute("aria-expanded", "true");
  (themeItems().find((i) => i.getAttribute("aria-checked") === "true") || themeItems()[0]).focus();
}

// instant: when the page crossfades anyway, the menu leaves with the old page.
function closeThemeMenu({ focus = false, instant = false } = {}) {
  if (!themeMenuOpen()) return;
  if (instant) themeMenu.style.transition = "none";
  themeMenu.classList.remove("open");
  themeBtn.setAttribute("aria-expanded", "false");
  if (instant) requestAnimationFrame(() => { themeMenu.style.transition = ""; });
  if (focus) themeBtn.focus();
}

function chooseTheme(theme) {
  try { localStorage.setItem("theme", theme); } catch { /* private mode: it just lasts this visit */ }
  const root = document.documentElement;
  const change = () => { closeThemeMenu({ instant: true }); setTheme(theme); };
  if (theme === root.dataset.theme || !document.startViewTransition || reduceMotion.matches) {
    change();
    themeBtn.focus();
    return;
  }
  // A soft crossfade of the whole page, scoped by the class so other
  // view transitions (if any are added) keep their own timing.
  root.classList.add("theme-fade");
  const fade = document.startViewTransition(change);
  fade.finished.finally(() => { root.classList.remove("theme-fade"); themeBtn.focus(); });
}

themeMenu.addEventListener("keydown", (e) => {
  const items = themeItems();
  const at = items.indexOf(document.activeElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
  if (to != null) {
    e.preventDefault();
    items[(to + items.length) % items.length].focus();
  } else if (e.key === "Tab") {
    closeThemeMenu();
  }
});
onKey("Escape", () => closeThemeMenu({ focus: true }));
document.addEventListener("pointerdown", (e) => {
  if (themeMenuOpen() && !e.target.closest(".theme-pick")) closeThemeMenu();
});

async function start() {
  startAnalytics();
  applyTheme();
  document.title = CONFIG.siteName;

  try {
    const user = await signIn();
    state.me = user.id;
    state.canWrite = true;
  } catch {
    state.canWrite = false;
    notice("You can look, but adding and ranking books is switched off right now.");
  }

  // A return visit paints from the last copy at once; the clubs are fetched in parallel.
  // Not for a link into a club the copy doesn't know: that may be one joined on another device.
  const last = state.canWrite ? lastSeen().clubs : null;
  const slug = new URLSearchParams(location.search).get("club");
  if (last?.account && (!slug || last.clubs?.some((c) => c.slug === slug))) {
    applyClubs(last);
    loadClubs().then(afterFreshClubs).catch(() => {});
  } else {
    try {
      await loadClubs();
    } catch {
      endClubLink();
      homeEl.hidden = false;
      byId("club-list").replaceChildren(el("p", { class: "rank-note", text: "Couldn't load your clubs. The database may be asleep. Try again in a minute." }));
      return;
    }
  }
  await route();
  subscribe();
}

start();
