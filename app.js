import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CONFIG } from "./config.js";

const MAX = CONFIG.starsPerPerson;
const byId = (id) => document.getElementById(id);
// The form card moves in and out of the board, so look inside it when it's detached.
const formCard = byId("form-card");
const $ = (id) => byId(id) || formCard.querySelector(`#${CSS.escape(id)}`);

const db = createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true },
});

const state = {
  me: null,
  canWrite: false,
  books: [],
  stars: [],
  marks: [],
  editingId: null,
  formOpen: false,
  armedDelete: null,
  sheetId: null,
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
  const [booksRes, starsRes, marksRes] = await Promise.all([
    db.from("books")
      .select("id,title,author,pitch,link,cover_url,added_by,created_at,status,started_at,finished_at")
      .is("deleted_at", null)
      .order("created_at", { ascending: true }),
    db.from("stars").select("device_id,book_id"),
    db.from("read_marks").select("device_id,book_id"),
  ]);
  const failed = booksRes.error || starsRes.error || marksRes.error;
  if (failed) throw failed;
  state.books = booksRes.data;
  state.stars = starsRes.data;
  state.marks = marksRes.data;
  render();
}

let reloadTimer;
function scheduleReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    load().catch(() => notice("Couldn't refresh the list. Reload the page to try again."));
  }, 250);
}

function subscribe() {
  db.channel("board")
    .on("postgres_changes", { event: "*", schema: "public", table: "books" }, scheduleReload)
    .on("postgres_changes", { event: "*", schema: "public", table: "stars" }, scheduleReload)
    .on("postgres_changes", { event: "*", schema: "public", table: "read_marks" }, scheduleReload)
    .subscribe();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") scheduleReload();
  });
}

/* ---------- derived ---------- */

const suggestions = () => state.books.filter((b) => b.status === "suggested");
const current = () => state.books.find((b) => b.status === "reading") || null;
const finished = () => state.books
  .filter((b) => b.status === "read")
  .sort((a, b) => (b.finished_at || "").localeCompare(a.finished_at || ""));

// Stars only count on suggestions. Stars on books that moved on are given back.
function tallies() {
  const open = new Set(suggestions().map((b) => b.id));
  const counts = new Map();
  const mine = new Set();
  for (const s of state.stars) {
    if (!open.has(s.book_id)) continue;
    counts.set(s.book_id, (counts.get(s.book_id) || 0) + 1);
    if (s.device_id === state.me) mine.add(s.book_id);
  }
  const readers = new Map();
  const iRead = new Set();
  for (const m of state.marks) {
    readers.set(m.book_id, (readers.get(m.book_id) || 0) + 1);
    if (m.device_id === state.me) iRead.add(m.book_id);
  }
  return { counts, mine, readers, iRead };
}

const monthYear = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric" });
const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const fmt = (f, iso) => (iso ? f.format(new Date(iso)) : "");

/* ---------- rendering ---------- */

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
let firstPaint = true;
let prevCounts = new Map();

function render() {
  $("loading").hidden = true;
  $("reading").removeAttribute("aria-busy");
  $("board").removeAttribute("aria-busy");
  const { counts, mine, readers, iRead } = tallies();

  const left = Math.max(0, MAX - mine.size);
  const pill = $("stars-left");
  pill.hidden = !state.canWrite;
  if (state.canWrite) {
    // The widest label sits hidden in the same cell, so the count changing never resizes the pill.
    pill.replaceChildren(
      el("span", { class: "dots", "aria-hidden": "true", text: "★".repeat(left) + "☆".repeat(MAX - left) }),
      el("span", { class: "stack" },
        el("span", { text: `${left} ${left === 1 ? "star" : "stars"} left` }),
        el("span", { class: "ghost", "aria-hidden": "true", text: `${MAX} stars left` }),
      ),
    );
  }

  const containers = [$("reading"), $("board"), $("shelf")];

  // Remember where every card was and which control had focus, so cards can
  // slide to their new place (also between sections) and focus is kept.
  const before = new Map();
  for (const c of containers) for (const node of c.children) before.set(node.dataset.id, node.getBoundingClientRect());
  const focusKey = document.activeElement?.dataset?.key;

  // Reading now
  const now = current();
  placeNodes($("reading"), now
    ? [state.formOpen && state.editingId === now.id ? formCard : readingCard(now)]
    : [chooseCard()]);

  // Suggestions, most stars first
  const sorted = suggestions().sort((a, b) => {
    const d = (counts.get(b.id) || 0) - (counts.get(a.id) || 0);
    if (d !== 0) return d;
    const r = (readers.get(a.id) || 0) - (readers.get(b.id) || 0);
    return r !== 0 ? r : a.created_at.localeCompare(b.created_at);
  });
  const nodes = sorted.map((book) =>
    state.formOpen && state.editingId === book.id ? formCard : card(book, counts.get(book.id) || 0, mine.has(book.id), now, readers.get(book.id) || 0, iRead.has(book.id)));
  if (state.formOpen && !state.editingId) nodes.push(formCard);
  else if (state.canWrite) nodes.push(addCard());
  placeNodes($("board"), nodes);

  // Read shelf, newest first
  const done = finished();
  $("shelf-section").hidden = done.length === 0;
  $("shelf-count").textContent = String(done.length);
  placeNodes($("shelf"), done.map(readTile));

  if (focusKey) document.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  for (const c of containers) animateNodes(c, before, counts);
  prevCounts = counts;
  firstPaint = false;
  if (sheet.open) renderSheet();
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

function addCard() {
  return el("button", {
    class: "add-card", type: "button", "data-id": "add", "data-key": "add",
    onclick: () => openForm(),
  },
    el("span", { class: "plus", "aria-hidden": "true", text: "+" }),
    el("span", { text: "Suggest a book" }),
  );
}

function animateNodes(container, before, counts) {
  if (reduceMotion.matches) return;
  [...container.children].forEach((node, i) => {
    const id = node.dataset.id;
    if (id === "form") return;
    const old = before.get(id);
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
    if (!firstPaint && count && prevCounts.has(id) && prevCounts.get(id) !== (counts.get(id) || 0)) {
      count.animate(
        [{ opacity: 0, filter: "blur(2px)", transform: "translateY(3px)" }, { opacity: 1, filter: "blur(0)", transform: "none" }],
        { duration: 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
      );
    }
  });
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

function bookText(book, { pitch = true } = {}) {
  return [
    el("h3", { text: book.title }),
    book.author ? el("p", { class: "author", text: book.author }) : null,
    pitch && book.pitch ? el("p", { class: "pitch", text: book.pitch }) : null,
    book.link && isHttps(book.link)
      ? el("a", { class: "more", href: book.link, target: "_blank", rel: "noopener noreferrer", text: "More about it" })
      : null,
  ];
}

function quietButton(label, key, onclick, extraClass = "") {
  return el("button", { class: "btn btn-quiet btn-sm " + extraClass, type: "button", "data-key": key, onclick }, label);
}

function card(book, count, isMine, now, readCount, iHaveRead) {
  const busy = state.pending.has(book.id);

  // The whole card opens the details sheet. The star and the read badge sit
  // above that layer, so tapping them never opens the sheet.
  const openBtn = el("button", {
    class: "card-open", type: "button", "data-key": `open-${book.id}`,
    "aria-label": `Open ${book.title}`, "aria-haspopup": "dialog",
    onclick: () => openSheet(book.id),
  });

  const starBtn = el("button", {
    class: "star-btn",
    type: "button",
    "data-key": `star-${book.id}`,
    "aria-pressed": String(isMine),
    "aria-label": `${isMine ? "Take back your star from" : "Star"} ${book.title}. ${count} ${count === 1 ? "star" : "stars"}.`,
    "aria-disabled": !state.canWrite || busy ? "true" : null,
    title: isMine ? "Take back your star" : "Give a star",
    onclick: () => toggleStar(book.id, isMine),
  },
    el("span", { class: "icon", "aria-hidden": "true", text: isMine ? "★" : "☆" }),
    el("span", { class: "count", text: String(count) }),
  );

  const badge = state.canWrite
    ? el("button", {
        class: "read-badge", type: "button", "data-key": `mark-${book.id}`,
        "aria-pressed": String(iHaveRead),
        "aria-label": iHaveRead ? `You've read ${book.title}. Tap to undo.` : `I've read ${book.title}`,
        title: iHaveRead ? "You've read this" : "I've read this",
        onclick: () => toggleMark(book.id, iHaveRead),
      }, el("span", { class: "read-badge-dot" }, bookIcon()))
    : null;

  return el("article", { class: "book" + (readCount > 0 ? " has-readers" : ""), "data-id": book.id },
    openBtn,
    el("div", { class: "cover-wrap" }, coverNode(book.cover_url, book.title), badge),
    el("div", { class: "book-body" },
      readCount > 0 ? el("p", { class: "read-tag", text: readByText(readCount) }) : null,
      el("h3", { text: book.title }),
      book.author ? el("p", { class: "author", text: book.author }) : null,
      book.pitch ? el("p", { class: "pitch", text: book.pitch }) : null,
    ),
    starBtn,
  );
}

const readByText = (n) => `Read by ${n} ${n === 1 ? "person" : "people"}`;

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

// A bottom sheet on phones and a centred panel on larger screens. It holds
// everything a card leaves out: the full pitch, the link, labelled buttons,
// and the rarely used Edit and Remove.
const sheet = byId("sheet");
let sheetArmedRemove = false;

function openSheet(id) {
  state.sheetId = id;
  sheetArmedRemove = false;
  renderSheet();
  sheet.classList.remove("closing");
  sheet.style.removeProperty("transform");
  if (!sheet.open) sheet.showModal();
  sheet.querySelector('[data-key^="sheet-star"]')?.focus({ preventScroll: true });
}

let closeTimer;
function closeSheet() {
  if (!sheet.open || sheet.classList.contains("closing")) return;
  sheet.classList.add("closing");
  sheet.style.removeProperty("transform");
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    sheet.close();
    sheet.classList.remove("closing");
    const id = state.sheetId;
    state.sheetId = null;
    document.querySelector(`[data-key="open-${CSS.escape(id || "")}"]`)?.focus({ preventScroll: true });
  }, reduceMotion.matches ? 0 : 220);
}

sheet.addEventListener("cancel", (e) => { e.preventDefault(); closeSheet(); });
sheet.addEventListener("click", (e) => {
  // A click on the backdrop lands on the dialog itself, outside its box.
  if (e.target !== sheet) return;
  const r = sheet.getBoundingClientRect();
  const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  if (!inside) closeSheet();
});
byId("sheet-close").addEventListener("click", closeSheet);

// Drag the top of the sheet down to close it. A quick flick is enough.
(() => {
  let start = null;
  const grip = byId("sheet-grip");
  grip.addEventListener("pointerdown", (e) => {
    if (!matchMedia("(max-width: 719px)").matches || e.target.closest("button")) return;
    start = { y: e.clientY, t: performance.now() };
    grip.setPointerCapture(e.pointerId);
    sheet.classList.add("dragging");
  });
  grip.addEventListener("pointermove", (e) => {
    if (!start) return;
    const dy = e.clientY - start.y;
    // Past the top it moves less the further you pull, instead of stopping dead.
    const y = dy >= 0 ? dy : -Math.sqrt(-dy) * 2;
    sheet.style.transform = `translateY(${y}px)`;
  });
  const end = (e) => {
    if (!start) return;
    const dy = e.clientY - start.y;
    const velocity = Math.abs(dy) / Math.max(1, performance.now() - start.t);
    start = null;
    sheet.classList.remove("dragging");
    if (dy > 120 || (dy > 10 && velocity > 0.11)) closeSheet();
    else sheet.style.removeProperty("transform");
  };
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
})();

function renderSheet() {
  if (!state.sheetId) return;
  const book = state.books.find((b) => b.id === state.sheetId && b.status === "suggested");
  if (!book) { if (sheet.open) closeSheet(); return; }

  const { counts, mine, readers, iRead } = tallies();
  const count = counts.get(book.id) || 0;
  const isMine = mine.has(book.id);
  const readCount = readers.get(book.id) || 0;
  const iHaveRead = iRead.has(book.id);
  const focusKey = sheet.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;

  const actions = state.canWrite
    ? el("div", { class: "sheet-actions" },
        el("button", {
          class: "sheet-btn sheet-star", type: "button", "data-key": "sheet-star",
          "aria-pressed": String(isMine),
          "aria-label": `${isMine ? "Take back your star from" : "Star"} ${book.title}, ${count} ${count === 1 ? "star" : "stars"}`,
          onclick: () => toggleStar(book.id, isMine),
        },
          el("span", { class: "icon", "aria-hidden": "true", text: isMine ? "★" : "☆" }),
          el("span", { class: "label", text: isMine ? "Starred" : "Star" }),
          el("span", { class: "bubble count", "aria-hidden": "true", text: String(count) }),
        ),
        el("button", {
          class: "sheet-btn sheet-read", type: "button", "data-key": "sheet-read",
          "aria-pressed": String(iHaveRead),
          onclick: () => toggleMark(book.id, iHaveRead),
        }, bookIcon(18), el("span", { text: iHaveRead ? "You've read it" : "I've read it" })),
      )
    : null;

  const manage = state.canWrite
    ? el("div", { class: "sheet-manage" },
        el("button", { class: "btn btn-quiet", type: "button", "data-key": "sheet-edit",
          onclick: () => { const b = book; closeSheet(); setTimeout(() => openForm(b), reduceMotion.matches ? 0 : 230); } }, "Edit"),
        el("button", { class: "btn btn-quiet sheet-remove" + (sheetArmedRemove ? " armed" : ""), type: "button", "data-key": "sheet-remove",
          onclick: () => {
            if (!sheetArmedRemove) { sheetArmedRemove = true; renderSheet(); return; }
            const b = book; closeSheet(); removeBook(b);
          } }, el("span", { class: "stack" },
            el("span", { text: sheetArmedRemove ? "Remove?" : "Remove" }),
            el("span", { class: "ghost", "aria-hidden": "true", text: "Remove?" }))),
      )
    : null;

  byId("sheet-body").replaceChildren(
    el("div", { class: "sheet-head" },
      coverNode(book.cover_url, book.title, "cover cover-lg sheet-cover"),
      el("div", { class: "sheet-meta" },
        readCount > 0 ? el("p", { class: "read-tag", text: readByText(readCount) }) : null,
        el("h2", { id: "sheet-title", text: book.title }),
        book.author ? el("p", { class: "author", text: book.author }) : null,
        book.link && isHttps(book.link)
          ? el("a", { class: "more", href: book.link, target: "_blank", rel: "noopener noreferrer", text: "More about it" })
          : null,
      ),
    ),
    book.pitch ? el("p", { class: "sheet-pitch", text: book.pitch }) : null,
    actions,
    manage,
  );
  if (focusKey) sheet.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

function readingCard(book) {
  const foot = state.canWrite
    ? [
        el("button", { class: "btn btn-primary btn-sm", type: "button", "data-key": `finish-${book.id}`,
          onclick: () => finishReading(book) }, "Finished it"),
        el("span", { class: "spacer" }),
        quietButton("Edit", `edit-${book.id}`, () => openForm(book)),
      ]
    : [];
  return el("article", { class: "book book-reading", "data-id": book.id },
    coverNode(book.cover_url, book.title, "cover cover-lg"),
    el("div", { class: "book-body" },
      book.started_at ? el("p", { class: "since", text: `Since ${fmt(dayMonth, book.started_at)}` }) : null,
      ...bookText(book),
      foot.length ? el("div", { class: "book-foot" }, ...foot) : null,
    ),
  );
}

function chooseCard() {
  const any = suggestions().length > 0;
  return el("button", {
    class: "add-card choose-card", type: "button", "data-id": "choose", "data-key": "choose",
    "aria-disabled": !state.canWrite || !any ? "true" : null,
    onclick: () => (state.canWrite && any ? openPicker() : null),
  },
    el("span", { class: "plus", "aria-hidden": "true", text: "+" }),
    el("span", { text: any ? "Choose the next book" : "Nothing being read. Suggest a book first." }),
  );
}

function readTile(book) {
  return el("article", { class: "read-tile", "data-id": book.id },
    coverNode(book.cover_url, book.title, "cover cover-sm"),
    el("div", { class: "read-text" },
      el("h3", { text: book.title }),
      book.author ? el("p", { class: "author", text: book.author }) : null,
      book.finished_at ? el("p", { class: "since", text: fmt(monthYear, book.finished_at) }) : null,
    ),
  );
}

/* ---------- "I've read it" ---------- */

async function toggleMark(bookId, has) {
  if (!state.canWrite || state.pending.has("m" + bookId)) return;
  state.pending.add("m" + bookId);
  const before = state.marks;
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
  }
}

/* ---------- reading ---------- */

// A modal that spells out what a move does. Cancel has focus, so a stray
// Enter or tap never moves a book.
function confirmMove({ title, points, ok }) {
  const dialog = $("confirm");
  $("confirm-title").textContent = title;
  $("confirm-list").replaceChildren(...points.map((p) => el("li", { text: p })));
  $("confirm-ok").textContent = ok;
  dialog.returnValue = "";
  dialog.showModal();
  dialog.querySelector('[value="cancel"]').focus();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
  });
}
$("confirm").addEventListener("click", (e) => {
  // Clicking the backdrop cancels.
  if (e.target === e.currentTarget) e.currentTarget.close("cancel");
});

// Picker for the next book: suggestions in star order, the leader preselected.
// Nothing happens until "Start reading" is pressed.
function openPicker() {
  const { counts, readers } = tallies();
  const list = suggestions().sort((a, b) =>
    (counts.get(b.id) || 0) - (counts.get(a.id) || 0) || a.created_at.localeCompare(b.created_at));
  $("picker-error").hidden = true;
  $("picker-list").replaceChildren(...list.map((book, i) => {
    const n = counts.get(book.id) || 0;
    const r = readers.get(book.id) || 0;
    return el("label", { class: "pick" },
      el("input", { type: "radio", name: "pick", value: book.id, checked: i === 0 }),
      coverNode(book.cover_url, book.title, "cover cover-sm"),
      el("span", { class: "pick-text" },
        el("span", { class: "pick-title", text: book.title }),
        book.author ? el("span", { class: "pick-author", text: book.author }) : null,
        r ? el("span", { class: "read-tag", text: `Read by ${r} ${r === 1 ? "person" : "people"}` }) : null,
      ),
      el("span", { class: "pick-stars", "aria-label": `${n} ${n === 1 ? "star" : "stars"}` },
        el("span", { "aria-hidden": "true", text: "★" }), ` ${n}`),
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
  if (!state.canWrite || current()) return;
  const snapshot = { books: state.books, stars: state.stars };
  const stamp = new Date().toISOString();
  state.books = state.books.map((b) =>
    b.id === book.id ? { ...b, status: "reading", started_at: stamp, finished_at: null } : b);
  state.stars = [];
  render();

  const { error } = await db.rpc("start_reading", { p_book: book.id });
  if (error) {
    state.books = snapshot.books;
    state.stars = snapshot.stars;
    render();
    const msg = String(error.message);
    toast(msg.includes("ALREADY_READING") ? "Someone already started a book."
      : msg.includes("NOT_SUGGESTION") ? "That book isn't a suggestion anymore."
      : "Couldn't start the book. Try again.");
    scheduleReload();
    return;
  }
  toast(`Now reading “${book.title}”. Stars are reset.`);
}

async function finishReading(book) {
  if (!state.canWrite) return;
  const confirmed = await confirmMove({
    title: `Finished “${book.title}”?`,
    points: [
      "It moves to Read.",
      "Then you can choose the next book.",
    ],
    ok: "Move to Read",
  });
  if (!confirmed) return;

  const snapshot = state.books;
  const stamp = new Date().toISOString();
  state.books = state.books.map((b) => (b.id === book.id ? { ...b, status: "read", finished_at: stamp } : b));
  render();
  const { error } = await db.from("books").update({ status: "read", finished_at: stamp }).eq("id", book.id);
  if (error) {
    state.books = snapshot;
    render();
    toast("Couldn't move the book. Try again.");
    return;
  }
  toast(`“${book.title}” moved to Read`);
}

/* ---------- stars ---------- */

async function toggleStar(bookId, isMine) {
  if (!state.canWrite) return;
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
  if (!isMine && !reduceMotion.matches) {
    document.querySelector(`[data-key="star-${bookId}"] .icon`)?.animate(
      [{ transform: "scale(0.7) rotate(-20deg)" }, { transform: "none" }],
      { duration: 260, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
    );
  }

  const { error } = isMine
    ? await db.from("stars").delete().match({ device_id: state.me, book_id: bookId })
    : await db.from("stars").insert({ book_id: bookId });

  state.pending.delete(bookId);
  if (error) {
    state.stars = before;
    render();
    if (String(error.message).includes("NOT_SUGGESTION")) {
      scheduleReload();
    } else if (String(error.message).includes("STAR_LIMIT")) {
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
  state.formOpen = true;
  state.armedDelete = null;
  formCard.hidden = false;
  render();
  showCover(form.cover ? "Cover from Open Library" : "The cover is looked up from the title.");
  formCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
  form.title.focus({ preventScroll: true });
}

function closeForm() {
  const wasAdding = state.formOpen && !state.editingId;
  state.formOpen = false;
  state.editingId = null;
  render();
  if (wasAdding) document.querySelector('[data-key="add"]')?.focus({ preventScroll: true });
}

function showCover(status) {
  const preview = $("cover-preview");
  const url = form.coverOff ? null : form.cover;
  const fresh = coverNode(url, url ? form.title.value || "Cover" : "No cover", "cover cover-lg");
  fresh.id = "cover-preview";
  preview.replaceWith(fresh);
  $("cover-status").textContent = status;
  const toggle = $("cover-toggle");
  // Kept in the layout either way, so the button appearing moves nothing.
  toggle.style.visibility = form.cover ? "visible" : "hidden";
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
    showCover(hit ? "Cover from Open Library" : "No cover found. You can save without one.");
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
  showCover(form.coverOff ? "Saving without a cover" : "Cover from Open Library");
});
$("book-form").addEventListener("submit", saveForm);
$("cancel-form").addEventListener("click", closeForm);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.formOpen) closeForm();
});

/* ---------- start ---------- */

async function signIn() {
  const { data: { session } } = await db.auth.getSession();
  if (session?.user) return session.user;
  const { data, error } = await db.auth.signInAnonymously();
  if (error) throw error;
  return data.user;
}

const THEMES = ["paper", "sage", "midnight", "editorial"];
function applyTheme() {
  const asked = new URLSearchParams(location.search).get("theme");
  const theme = THEMES.includes(asked) ? asked : THEMES.includes(CONFIG.theme) ? CONFIG.theme : "paper";
  document.documentElement.dataset.theme = theme;
}

async function start() {
  applyTheme();
  document.title = CONFIG.siteName;
  $("site-name").textContent = CONFIG.siteName;

  try {
    const user = await signIn();
    state.me = user.id;
    state.canWrite = true;
  } catch {
    state.canWrite = false;
    notice("You can look, but adding books and starring is switched off right now.");
  }

  try {
    await load();
  } catch {
    $("reading").replaceChildren();
    $("board").replaceChildren();
    $("loading").hidden = false;
    $("loading").textContent = "Couldn't load the shelf. The database may be asleep. Try again in a minute.";
    return;
  }
  subscribe();
}

start();
