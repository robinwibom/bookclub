import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CONFIG } from "./config.js";

const MAX = CONFIG.starsPerPerson;
const $ = (id) => document.getElementById(id);

const db = createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true },
});

const state = {
  me: null,
  canWrite: false,
  books: [],
  stars: [],
  editingId: null,
  armedDelete: null,
  pending: new Set(),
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

function isCoverUrl(url) {
  return typeof url === "string" && url.startsWith("https://covers.openlibrary.org/");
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
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 6000 : 3500);
}

function notice(text) {
  const n = $("notice");
  n.textContent = text || "";
  n.hidden = !text;
}

/* ---------- data ---------- */

async function load() {
  const [booksRes, starsRes] = await Promise.all([
    db.from("books")
      .select("id,title,author,pitch,link,cover_url,added_by,created_at")
      .is("deleted_at", null)
      .order("created_at", { ascending: true }),
    db.from("stars").select("device_id,book_id"),
  ]);
  if (booksRes.error || starsRes.error) {
    throw booksRes.error || starsRes.error;
  }
  state.books = booksRes.data;
  state.stars = starsRes.data;
  render();
}

let reloadTimer;
function scheduleReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    load().catch(() => notice("Couldn't refresh the shelf. Reload the page to try again."));
  }, 250);
}

function subscribe() {
  db.channel("board")
    .on("postgres_changes", { event: "*", schema: "public", table: "books" }, scheduleReload)
    .on("postgres_changes", { event: "*", schema: "public", table: "stars" }, scheduleReload)
    .subscribe();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") scheduleReload();
  });
}

/* ---------- derived ---------- */

function tallies() {
  const visible = new Set(state.books.map((b) => b.id));
  const counts = new Map();
  const mine = new Set();
  for (const s of state.stars) {
    if (!visible.has(s.book_id)) continue;
    counts.set(s.book_id, (counts.get(s.book_id) || 0) + 1);
    if (s.device_id === state.me) mine.add(s.book_id);
  }
  let total = 0;
  for (const n of counts.values()) total += n;
  return { counts, mine, total };
}

/* ---------- rendering ---------- */

function render() {
  $("loading").hidden = true;
  const { counts, mine, total } = tallies();

  const left = Math.max(0, MAX - mine.size);
  const pill = $("stars-left");
  if (state.canWrite) {
    pill.hidden = false;
    pill.replaceChildren(
      el("span", { class: "pips", "aria-hidden": "true", text: "★".repeat(left) + "☆".repeat(MAX - left) }),
      el("span", { text: `${left} of ${MAX} stars left` }),
    );
  } else {
    pill.hidden = true;
  }

  const sorted = [...state.books].sort((a, b) => {
    const d = (counts.get(b.id) || 0) - (counts.get(a.id) || 0);
    return d !== 0 ? d : a.created_at.localeCompare(b.created_at);
  });

  const top = sorted.length ? counts.get(sorted[0].id) || 0 : 0;
  const tiedAtTop = sorted.filter((b) => (counts.get(b.id) || 0) === top).length;

  $("empty").hidden = sorted.length > 0;
  const board = $("board");
  board.replaceChildren(
    ...sorted.map((book, i) => card(book, i, counts.get(book.id) || 0, total, mine.has(book.id),
      top > 0 && i === 0 && tiedAtTop === 1)),
  );

  const people = new Set(state.stars.map((s) => s.device_id)).size;
  $("total-line").textContent = sorted.length
    ? `${sorted.length} ${sorted.length === 1 ? "book" : "books"} · ${total} ${total === 1 ? "star" : "stars"} from ${people} ${people === 1 ? "device" : "devices"} · updates live`
    : "";
}

function coverNode(url, title, cls = "cover") {
  if (isCoverUrl(url)) {
    const img = el("img", { src: url, alt: `Cover of ${title}`, loading: "lazy" });
    const wrap = el("div", { class: cls + " has-img" }, img);
    img.addEventListener("error", () => {
      wrap.classList.remove("has-img");
      wrap.replaceChildren(el("span", { text: title }));
    });
    return wrap;
  }
  return el("div", { class: cls, "aria-hidden": "true" }, el("span", { text: title }));
}

function card(book, index, count, total, isMine, leading) {
  const pct = total ? Math.round((count / total) * 100) : 0;
  const busy = state.pending.has(book.id);

  const starBtn = el("button", {
    class: "star-btn",
    type: "button",
    "aria-pressed": String(isMine),
    "aria-label": isMine ? `Take back your star from ${book.title}` : `Star ${book.title}`,
    disabled: !state.canWrite || busy,
    onclick: () => toggleStar(book.id, isMine),
  },
    el("span", { class: "icon", "aria-hidden": "true", text: isMine ? "★" : "☆" }),
    el("span", { text: isMine ? "Starred" : "Star" }),
  );

  const armed = state.armedDelete === book.id;
  const removeBtn = el("button", {
    class: "btn btn-sm " + (armed ? "btn-danger-armed" : "btn-ghost"),
    type: "button",
    disabled: !state.canWrite,
    onclick: () => (armed ? removeBook(book) : armDelete(book.id)),
  }, armed ? "Remove this book?" : "Remove");

  const editBtn = el("button", {
    class: "btn btn-ghost btn-sm",
    type: "button",
    disabled: !state.canWrite,
    onclick: () => openForm(book),
  }, "Edit");

  const textChildren = [
    el("div", { class: "rank-row" },
      el("span", { class: "rank", text: `#${index + 1}` }),
      leading ? el("span", { class: "badge", text: "Leading" }) : null,
    ),
    el("h3", { text: book.title }),
    book.author ? el("p", { class: "author", text: book.author }) : null,
    book.pitch ? el("p", { class: "pitch", text: book.pitch }) : null,
    book.link && isHttps(book.link)
      ? el("a", { class: "more", href: book.link, target: "_blank", rel: "noopener noreferrer", text: "More about this book" })
      : null,
  ];

  const bar = el("span");
  bar.style.width = pct + "%";

  return el("article", { class: "book" + (isMine ? " is-mine" : "") },
    el("div", { class: "book-main" },
      coverNode(book.cover_url, book.title),
      el("div", { class: "book-text" }, ...textChildren),
    ),
    el("div", { class: "tally" },
      el("div", { class: "tally-label" },
        el("span", {}, el("strong", { text: String(count) }), ` ${count === 1 ? "star" : "stars"}`),
        el("span", { text: total ? `${pct}% of all stars` : "No stars yet" }),
      ),
      el("div", { class: "bar", role: "img", "aria-label": `${count} of ${total} stars` }, bar),
    ),
    el("div", { class: "book-actions" }, starBtn, el("span", { class: "spacer" }), editBtn, removeBtn),
  );
}

/* ---------- stars ---------- */

async function toggleStar(bookId, isMine) {
  if (!state.canWrite || state.pending.has(bookId)) return;
  const { mine } = tallies();
  if (!isMine && mine.size >= MAX) {
    toast(`You've used all ${MAX} stars. Take one back first.`);
    return;
  }

  state.pending.add(bookId);
  const before = state.stars;
  state.stars = isMine
    ? state.stars.filter((s) => !(s.device_id === state.me && s.book_id === bookId))
    : [...state.stars, { device_id: state.me, book_id: bookId }];
  render();

  const { error } = isMine
    ? await db.from("stars").delete().match({ device_id: state.me, book_id: bookId })
    : await db.from("stars").insert({ book_id: bookId });

  state.pending.delete(bookId);
  if (error) {
    state.stars = before;
    render();
    if (String(error.message).includes("STAR_LIMIT")) {
      toast(`You've used all ${MAX} stars. Take one back first.`);
    } else if (error.code === "23505") {
      scheduleReload();
    } else {
      toast("Couldn't save your star. Try again.");
    }
    return;
  }
  render();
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
  pitch: $("f-pitch"),
  link: $("f-link"),
  cover: null,
  coverOff: false,
  lookupSeq: 0,
};

function openForm(book = null) {
  if (!state.canWrite) return;
  state.editingId = book ? book.id : null;
  $("form-title").textContent = book ? "Edit book" : "Suggest a book";
  $("save-form").textContent = book ? "Save changes" : "Add book";
  form.title.value = book?.title || "";
  form.author.value = book?.author || "";
  form.pitch.value = book?.pitch || "";
  form.link.value = book?.link || "";
  form.cover = book?.cover_url || null;
  form.coverOff = false;
  $("f-title-error").hidden = true;
  $("f-link-error").hidden = true;
  showCover(form.cover ? "Cover found" : "Covers are found automatically from the title.");
  $("form-card").hidden = false;
  $("form-card").scrollIntoView({ behavior: "smooth", block: "start" });
  form.title.focus({ preventScroll: true });
}

function closeForm() {
  $("form-card").hidden = true;
  state.editingId = null;
}

function showCover(status) {
  const preview = $("cover-preview");
  const url = form.coverOff ? null : form.cover;
  const fresh = coverNode(url, url ? form.title.value || "Cover" : "No cover", "cover cover-lg");
  fresh.id = "cover-preview";
  preview.replaceWith(fresh);
  $("cover-status").textContent = status;
  const toggle = $("cover-toggle");
  toggle.hidden = !form.cover;
  toggle.textContent = form.coverOff ? "Use cover" : "Don't use cover";
}

let lookupTimer;
function queueCoverLookup() {
  clearTimeout(lookupTimer);
  const title = form.title.value.trim();
  if (title.length < 3) return;
  lookupTimer = setTimeout(() => lookupCover(title, form.author.value.trim()), 600);
}

async function lookupCover(title, author) {
  const seq = ++form.lookupSeq;
  showCover("Looking for a cover…");
  try {
    const params = new URLSearchParams({ title, limit: "5", fields: "cover_i" });
    if (author) params.set("author", author);
    const res = await fetch(`https://openlibrary.org/search.json?${params}`);
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    if (seq !== form.lookupSeq) return;
    const hit = (data.docs || []).find((d) => Number.isInteger(d.cover_i));
    form.cover = hit ? `https://covers.openlibrary.org/b/id/${hit.cover_i}-M.jpg` : null;
    form.coverOff = false;
    showCover(hit ? "Cover found on Open Library" : "No cover found. That's fine.");
  } catch {
    if (seq !== form.lookupSeq) return;
    showCover("Couldn't reach Open Library. You can save without a cover.");
  }
}

async function saveForm(event) {
  event.preventDefault();
  const title = form.title.value.trim();
  const link = form.link.value.trim();
  let ok = true;
  $("f-title-error").hidden = !!title;
  if (!title) ok = false;
  const linkBad = link && !isHttps(link);
  $("f-link-error").hidden = !linkBad;
  if (linkBad) ok = false;
  if (!ok) return;

  const row = {
    title,
    author: form.author.value.trim() || null,
    pitch: form.pitch.value.trim() || null,
    link: link || null,
    cover_url: !form.coverOff && isCoverUrl(form.cover) ? form.cover : null,
  };

  const btn = $("save-form");
  btn.disabled = true;
  const { error } = state.editingId
    ? await db.from("books").update(row).eq("id", state.editingId)
    : await db.from("books").insert(row);
  btn.disabled = false;

  if (error) {
    toast("Couldn't save the book. Try again.");
    return;
  }
  toast(state.editingId ? "Changes saved" : `Added “${title}”`);
  closeForm();
  scheduleReload();
}

form.title.addEventListener("input", () => { $("f-title-error").hidden = true; queueCoverLookup(); });
form.author.addEventListener("input", queueCoverLookup);
form.link.addEventListener("input", () => { $("f-link-error").hidden = true; });
$("cover-toggle").addEventListener("click", () => {
  form.coverOff = !form.coverOff;
  showCover(form.coverOff ? "Saving without a cover" : "Cover found on Open Library");
});
$("book-form").addEventListener("submit", saveForm);
$("cancel-form").addEventListener("click", closeForm);
$("open-form").addEventListener("click", () => openForm());
$("empty-add").addEventListener("click", () => openForm());
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("form-card").hidden) closeForm();
});

/* ---------- start ---------- */

async function signIn() {
  const { data: { session } } = await db.auth.getSession();
  if (session?.user) return session.user;
  const { data, error } = await db.auth.signInAnonymously();
  if (error) throw error;
  return data.user;
}

async function start() {
  document.title = CONFIG.siteName;
  $("site-name").textContent = CONFIG.siteName;
  $("tagline").textContent = CONFIG.tagline;

  try {
    const user = await signIn();
    state.me = user.id;
    state.canWrite = true;
  } catch {
    state.canWrite = false;
    $("open-form").hidden = true;
    $("empty-add").hidden = true;
    notice("You can look, but adding books and starring is switched off right now.");
  }

  try {
    await load();
  } catch {
    $("loading").textContent = "Couldn't load the shelf. The database may be asleep. Try again in a minute.";
    return;
  }
  subscribe();
}

start();
