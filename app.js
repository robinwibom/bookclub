import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CONFIG } from "./config.js";

const TOP = 3;
const byId = (id) => document.getElementById(id);
// The form card moves in and out of the board, so look inside it when it's detached.
const formCard = byId("form-card");
const $ = (id) => byId(id) || formCard.querySelector(`#${CSS.escape(id)}`);

const db = createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true },
});

const state = {
  me: null,          // this browser's anonymous user id
  member: null,      // { id, name, is_admin } once this browser has a name
  ranking: [],       // this member's top 3, book ids in order
  canWrite: false,
  books: [],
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
  const [booksRes, marksRes, whoRes, ranksRes] = await Promise.all([
    db.from("books")
      .select("id,title,author,pitch,link,cover_url,added_by,created_at,status,started_at,finished_at")
      .is("deleted_at", null)
      .order("created_at", { ascending: true }),
    db.from("read_marks").select("device_id,book_id"),
    state.canWrite ? db.rpc("whoami") : Promise.resolve({ data: null }),
    state.canWrite ? db.from("ranks").select("member_id,position,book_id").order("position") : Promise.resolve({ data: [] }),
  ]);
  const failed = booksRes.error || marksRes.error;
  if (failed) throw failed;
  state.books = booksRes.data;
  state.marks = marksRes.data;
  state.member = whoRes.data || null;
  // The admin can read everyone's rows; keep only this member's own list.
  if (!rankSaving) {
    state.ranking = state.member
      ? (ranksRes.data || []).filter((r) => r.member_id === state.member.id).map((r) => r.book_id)
      : [];
  }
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
    .on("postgres_changes", { event: "*", schema: "public", table: "ranks" }, scheduleReload)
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

// This member's list, keeping only books that are still suggestions.
function myRanking() {
  const open = new Set(suggestions().map((b) => b.id));
  return state.ranking.filter((id) => open.has(id));
}
// How many books make a full list: three, or fewer if there aren't three suggestions.
const needed = () => Math.min(TOP, suggestions().length);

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
let prevCounts = new Map();

function render() {
  $("loading").hidden = true;
  $("reading").removeAttribute("aria-busy");
  $("board").removeAttribute("aria-busy");
  const { rankOf, readers } = tallies();

  renderHeader();
  renderTopbar();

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

  // Suggestions, newest first. Rankings stay private, so they never set the order.
  const sorted = suggestions().sort((a, b) => b.created_at.localeCompare(a.created_at));
  const nodes = sorted.map((book) =>
    state.formOpen && state.editingId === book.id ? formCard : card(book, rankOf.get(book.id) || 0, readers.get(book.id) || 0));
  if (state.formOpen && !state.editingId) nodes.unshift(formCard);
  else if (state.canWrite) nodes.unshift(addCard());
  placeNodes($("board"), nodes);

  // Read shelf, newest first
  const done = finished();
  $("shelf-section").hidden = done.length === 0;
  $("shelf-count").textContent = String(done.length);
  placeNodes($("shelf"), done.map(readTile));

  if (focusKey) document.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  for (const c of containers) animateNodes(c, before, rankOf);
  prevCounts = rankOf;
  firstPaint = false;
  if (sheet.open) renderSheet();
  if (rankSheet.open) renderRankSheet();
}

function renderHeader() {
  const acct = $("account-btn");
  acct.hidden = !state.member;
  if (state.member) {
    acct.replaceChildren(
      el("span", { class: "avatar", "aria-hidden": "true", text: state.member.name.slice(0, 1).toUpperCase() }),
      el("span", { class: "account-name", text: state.member.name }),
    );
    acct.setAttribute("aria-label", `Signed in as ${state.member.name}`);
  }
  $("results-btn").hidden = !state.member?.is_admin;
}

// The bar at the bottom: your three slots at a glance, and the way into the ranking sheet.
function renderTopbar() {
  const show = state.canWrite && suggestions().length > 0;
  $("topbar").hidden = !show;
  document.body.classList.toggle("has-topbar", show);
  if (!show) return;
  const list = myRanking();
  const need = needed();
  $("topbar-slots").replaceChildren(...[0, 1, 2].map((i) => {
    const book = state.books.find((b) => b.id === list[i]);
    return el("span", { class: "mini-slot" + (book ? " filled" : "") },
      book ? coverNode(book.cover_url, book.title, "cover cover-mini") : null,
      el("span", { class: "mini-num", text: String(i + 1) }));
  }));
  const left = need - list.length;
  $("topbar-sub").textContent = !state.member ? "Rank your three favourites"
    : left > 0 ? `Pick ${left} more` : "Done. Drag to reorder";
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

function animateNodes(container, before, ranks) {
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
    if (!firstPaint && count && (prevCounts.get(id) || 0) !== (ranks.get(id) || 0)) {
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

function card(book, rank, readCount) {
  // The whole card opens the details sheet. The rank button sits
  // above that layer, so tapping it never opens the sheet.
  const openBtn = el("button", {
    class: "card-open", type: "button", "data-key": `open-${book.id}`,
    "aria-label": `Open ${book.title}`, "aria-haspopup": "dialog",
    onclick: () => openSheet(book.id),
  });

  const rankBtn = state.canWrite
    ? el("button", {
        class: "rank-btn" + (rank ? " ranked" : ""),
        type: "button",
        "data-key": `rank-${book.id}`,
        "aria-label": rank ? `Number ${rank} in your top 3: ${book.title}. Open your top 3.` : `Add ${book.title} to your top 3`,
        title: rank ? `Number ${rank} in your top 3` : "Add to your top 3",
        onclick: () => (rank ? openRankSheet() : addToRanking(book.id)),
      }, el("span", { class: "count", text: rank ? String(rank) : "+" }))
    : null;

  return el("article", { class: "book" + (readCount > 0 ? " has-readers" : ""), "data-id": book.id },
    openBtn,
    coverWithReaders(book, readCount, "cover"),
    el("div", { class: "book-body" },
      el("h3", { text: book.title }),
      book.author ? el("p", { class: "author", text: book.author }) : null,
      book.pitch ? el("p", { class: "pitch", text: book.pitch }) : null,
    ),
    rankBtn,
  );
}

const readByText = (n) => `Read by ${n} ${n === 1 ? "person" : "people"}`;

// "Read by" sits on the cover, which never changes size, so it can appear and
// disappear without moving anything around it.
function coverWithReaders(book, readCount, cls) {
  return el("div", { class: "cover-wrap" },
    coverNode(book.cover_url, book.title, cls),
    ...(readCount > 0
      ? [
          el("span", { class: "read-fade", "aria-hidden": "true" }),
          el("span", { class: "read-band", title: readByText(readCount) }, bookIcon(12), el("span", { text: `Read by ${readCount}` })),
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

// A bottom sheet on phones and a centred panel on larger screens: the book
// details, your top 3 and the admin results all use it. Swipe down, tap
// outside, press Escape or the handle to close.
function bottomSheet(dialog, gripId, closeId, onClosed) {
  let closeTimer;
  const api = {
    get open() { return dialog.open; },
    show() {
      clearTimeout(closeTimer);
      dialog.classList.remove("closing");
      dialog.style.removeProperty("transform");
      if (!dialog.open) dialog.showModal();
    },
    close() {
      if (!dialog.open || dialog.classList.contains("closing")) return;
      dialog.classList.add("closing");
      dialog.style.removeProperty("transform");
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        dialog.close();
        dialog.classList.remove("closing");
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
  // Drag the top of the sheet down to close it. A quick flick is enough.
  let start = null;
  const grip = byId(gripId);
  grip.addEventListener("pointerdown", (e) => {
    if (!matchMedia("(max-width: 719px)").matches || e.target.closest("button")) return;
    start = { y: e.clientY, t: performance.now() };
    grip.setPointerCapture(e.pointerId);
    dialog.classList.add("dragging");
  });
  grip.addEventListener("pointermove", (e) => {
    if (!start) return;
    const dy = e.clientY - start.y;
    // Past the top it moves less the further you pull, instead of stopping dead.
    dialog.style.transform = `translateY(${dy >= 0 ? dy : -Math.sqrt(-dy) * 2}px)`;
  });
  const end = (e) => {
    if (!start) return;
    const dy = e.clientY - start.y;
    const velocity = Math.abs(dy) / Math.max(1, performance.now() - start.t);
    start = null;
    dialog.classList.remove("dragging");
    if (dy > 120 || (dy > 10 && velocity > 0.11)) api.close();
    else dialog.style.removeProperty("transform");
  };
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
  return api;
}

const sheet = bottomSheet(byId("sheet"), "sheet-grip", "sheet-close", () => {
  const id = state.sheetId;
  state.sheetId = null;
  document.querySelector(`[data-key="open-${CSS.escape(id || "")}"]`)?.focus({ preventScroll: true });
});
const sheetEl = byId("sheet");
let sheetArmedRemove = false;

function openSheet(id) {
  state.sheetId = id;
  sheetArmedRemove = false;
  renderSheet();
  sheet.show();
  sheetEl.querySelector('[data-key="sheet-rank"]')?.focus({ preventScroll: true });
}
const closeSheet = () => sheet.close();

function renderSheet() {
  if (!state.sheetId) return;
  const book = state.books.find((b) => b.id === state.sheetId && b.status === "suggested");
  if (!book) { if (sheet.open) closeSheet(); return; }

  const { rankOf, readers, iRead } = tallies();
  const rank = rankOf.get(book.id) || 0;
  const readCount = readers.get(book.id) || 0;
  const iHaveRead = iRead.has(book.id);
  const focusKey = sheetEl.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;

  const actions = state.canWrite
    ? el("div", { class: "sheet-actions" },
        el("button", {
          class: "sheet-btn sheet-star", type: "button", "data-key": "sheet-rank",
          "aria-pressed": String(!!rank),
          "aria-label": rank ? `Number ${rank} in your top 3. Remove ${book.title} from your top 3.` : `Add ${book.title} to your top 3`,
          onclick: () => (rank ? removeFromRanking(book.id) : addToRanking(book.id)),
        },
          el("span", { class: "label", text: rank ? "In your top 3" : "Add to top 3" }),
          el("span", { class: "bubble count", "aria-hidden": "true", text: rank ? `#${rank}` : "+" }),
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

  // replaceChildren would print a null child as the word "null", so drop empty parts first.
  byId("sheet-body").replaceChildren(...[
    el("div", { class: "sheet-head" },
      coverWithReaders(book, readCount, "cover cover-lg sheet-cover"),
      el("div", { class: "sheet-meta" },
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
  ].filter(Boolean));
  if (focusKey) sheetEl.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

function readingCard(book) {
  const foot = state.canWrite
    ? [
        state.member?.is_admin
          ? el("button", { class: "btn btn-primary btn-sm", type: "button", "data-key": `finish-${book.id}`,
              onclick: () => finishReading(book) }, "Finished it")
          : null,
        el("span", { class: "spacer" }),
        quietButton("Edit", `edit-${book.id}`, () => openForm(book)),
      ].filter(Boolean)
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
  // Only the admin, who sees the results, starts the next book.
  if (!state.member?.is_admin) {
    return el("div", { class: "add-card choose-card choose-quiet", "data-id": "choose" },
      el("span", { text: "Nothing being read right now. The next book is picked from everyone's top 3." }));
  }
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

// Picker for the next book (admin only): suggestions in points order from
// everyone's top 3, the leader preselected. Nothing happens until "Start reading".
async function openPicker() {
  const { readers } = tallies();
  const { data, error } = await db.rpc("admin_results");
  if (error) { toast("Couldn't load the results. Try again."); return; }
  const points = new Map((data?.books || []).map((b) => [b.id, b.points]));
  const list = suggestions().sort((a, b) =>
    (points.get(b.id) || 0) - (points.get(a.id) || 0) || b.created_at.localeCompare(a.created_at));
  $("picker-error").hidden = true;
  $("picker-list").replaceChildren(...list.map((book, i) => {
    const n = points.get(book.id) || 0;
    const r = readers.get(book.id) || 0;
    return el("label", { class: "pick" },
      el("input", { type: "radio", name: "pick", value: book.id, checked: i === 0 }),
      coverNode(book.cover_url, book.title, "cover cover-sm"),
      el("span", { class: "pick-text" },
        el("span", { class: "pick-title", text: book.title }),
        book.author ? el("span", { class: "pick-author", text: book.author }) : null,
        r ? el("span", { class: "read-tag", text: readByText(r) }) : null,
      ),
      el("span", { class: "pick-stars", text: `${n} ${n === 1 ? "pt" : "pts"}` }),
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
  if (!state.member?.is_admin || current()) return;
  const snapshot = { books: state.books, ranking: state.ranking };
  const stamp = new Date().toISOString();
  state.books = state.books.map((b) =>
    b.id === book.id ? { ...b, status: "reading", started_at: stamp, finished_at: null } : b);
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
  toast(`Now reading “${book.title}”. Everyone's top 3 is cleared for the next round.`);
}

async function finishReading(book) {
  if (!state.member?.is_admin) return;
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
  const { error } = await db.rpc("finish_reading", { p_book: book.id });
  if (error) {
    state.books = snapshot;
    render();
    toast("Couldn't move the book. Try again.");
    return;
  }
  toast(`“${book.title}” moved to Read`);
}

/* ---------- your top 3 ---------- */

// Changes show at once and save in the background; a quick run of changes
// is saved once. A failed save puts the last saved list back.
let rankSaving = false;
let rankSaveTimer;
let lastSavedRanking = null;

function setRanking(list, { announce } = {}) {
  if (lastSavedRanking === null) lastSavedRanking = [...state.ranking];
  state.ranking = list;
  rankSaving = true;
  render();
  if (announce) $("rank-live").textContent = announce;
  clearTimeout(rankSaveTimer);
  rankSaveTimer = setTimeout(saveRanking, 350);
}

async function saveRanking() {
  const list = myRanking();
  const { error } = await db.rpc("set_ranking", { p_books: list });
  rankSaving = false;
  if (error) {
    state.ranking = lastSavedRanking || [];
    lastSavedRanking = null;
    render();
    toast("Couldn't save your top 3. Try again.");
    scheduleReload();
    return;
  }
  lastSavedRanking = null;
}

// Everything that ranks needs a name first. The action runs once you have one.
function withMember(action) {
  if (state.member) return action();
  openJoin(action);
}

function addToRanking(bookId) {
  withMember(() => {
    const list = myRanking();
    if (list.includes(bookId)) return;
    if (list.length >= TOP) {
      toast("Your top 3 is full. Remove one to make room.", { label: "Open", run: openRankSheet });
      return;
    }
    const book = state.books.find((b) => b.id === bookId);
    setRanking([...list, bookId], { announce: `${book?.title} added as number ${list.length + 1}` });
    popRank(bookId);
  });
}

function removeFromRanking(bookId) {
  const list = myRanking();
  const book = state.books.find((b) => b.id === bookId);
  setRanking(list.filter((id) => id !== bookId), { announce: `${book?.title} removed from your top 3` });
}

// A small pop on the card's corner when a book joins your list.
function popRank(bookId) {
  if (reduceMotion.matches) return;
  document.querySelector(`[data-key="rank-${CSS.escape(bookId)}"] .count`)?.animate(
    [{ transform: "scale(0.6)" }, { transform: "none" }],
    { duration: 260, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
  );
}

const rankSheetEl = byId("rank-sheet");
const rankSheet = bottomSheet(rankSheetEl, "rank-grip", "rank-close", () => {
  byId("topbar-btn").focus({ preventScroll: true });
});

function openRankSheet() {
  withMember(() => {
    renderRankSheet();
    rankSheet.show();
    rankSheetEl.querySelector(".slot-handle, .pool-add")?.focus({ preventScroll: true });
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

function renderRankSheet() {
  if (drag) return; // never rebuild under a finger
  const list = myRanking();
  const need = needed();
  const { readers } = tallies();
  const focusKey = rankSheetEl.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;

  const slots = [0, 1, 2].map((i) => {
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
      el("span", { class: "slot-num", text: String(i + 1) }),
      coverNode(book.cover_url, book.title, "cover cover-sm"),
      el("span", { class: "slot-text" },
        el("span", { class: "slot-title", text: book.title }),
        book.author ? el("span", { class: "slot-author", text: book.author }) : null),
      el("button", {
        class: "slot-remove", type: "button", "data-key": `unrank-${book.id}`,
        "aria-label": `Remove ${book.title} from your top 3`, onclick: () => removeFromRanking(book.id),
      }, "×"),
      handle,
    );
  });
  byId("rank-slots").replaceChildren(...slots);

  const full = list.length >= TOP;
  const pool = suggestions()
    .filter((b) => !list.includes(b.id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((book) => {
      const r = readers.get(book.id) || 0;
      return el("li", { class: "pool-row" },
        coverNode(book.cover_url, book.title, "cover cover-sm"),
        el("span", { class: "slot-text" },
          el("span", { class: "slot-title", text: book.title }),
          el("span", { class: "slot-author", text: [book.author, r ? readByText(r) : null].filter(Boolean).join(" · ") })),
        el("button", {
          class: "btn btn-sm pool-add", type: "button", "data-key": `add-${book.id}`,
          "aria-disabled": full ? "true" : null,
          "aria-label": full ? `Your top 3 is full. Remove one to add ${book.title}.` : `Add ${book.title} to your top 3`,
          onclick: () => addToRanking(book.id),
        }, "Add"));
    });
  byId("rank-pool").replaceChildren(...(pool.length ? pool
    : [el("li", { class: "pool-empty", text: "Every suggestion is in your top 3." })]));
  if (focusKey) rankSheetEl.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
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

/* ---------- names and PINs ---------- */

const joinEl = byId("join");
let joinMode = "new";
let afterJoin = null;
const JOIN_HINT = "Use these to see your list on another phone or computer. Don't reuse a PIN from anywhere else.";

function setJoinMode(mode) {
  joinMode = mode;
  byId("join-new").setAttribute("aria-pressed", String(mode === "new"));
  byId("join-back").setAttribute("aria-pressed", String(mode === "back"));
  byId("join-title").textContent = mode === "new" ? "Who's ranking?" : "Welcome back";
  byId("join-ok").textContent = mode === "new" ? "Continue" : "Sign in";
  joinMessage(JOIN_HINT);
}
function joinMessage(text, isError = false) {
  const m = byId("join-msg");
  m.textContent = text;
  m.classList.toggle("error", isError);
}
function openJoin(action) {
  afterJoin = action || null;
  setJoinMode("new");
  byId("join-name").value = "";
  byId("join-pin").value = "";
  joinEl.showModal();
  byId("join-name").focus();
}
byId("join-new").addEventListener("click", () => setJoinMode("new"));
byId("join-back").addEventListener("click", () => setJoinMode("back"));
byId("join-cancel").addEventListener("click", () => { afterJoin = null; joinEl.close(); });
joinEl.addEventListener("click", (e) => { if (e.target === joinEl) { afterJoin = null; joinEl.close(); } });
byId("join-pin").addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 4); });

byId("join-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = byId("join-name").value.trim();
  const pin = byId("join-pin").value;
  if (!name) { joinMessage("Add your name first.", true); byId("join-name").focus(); return; }
  if (!/^\d{4}$/.test(pin)) { joinMessage("The PIN needs exactly 4 digits.", true); byId("join-pin").focus(); return; }
  const btn = byId("join-ok");
  btn.disabled = true;
  const { data, error } = await db.rpc(joinMode === "new" ? "join_member" : "claim_member", { p_name: name, p_pin: pin });
  btn.disabled = false;
  if (error || !data) { joinMessage("Couldn't reach the club right now. Try again.", true); return; }
  if (!data.ok) {
    const messages = {
      NAME_TAKEN: "That name is taken. Pick another, or choose “I've been here” if it's you.",
      WRONG_NAME_OR_PIN: "That name and PIN don't match. Check both and try again.",
      LOCKED: "Too many wrong PINs. Wait 15 minutes and try again.",
      BAD_NAME: "Names can be up to 30 characters.",
      BAD_PIN: "The PIN needs exactly 4 digits.",
    };
    joinMessage(messages[data.error] || "Something went wrong. Try again.", true);
    return;
  }
  state.member = data.member;
  joinEl.close();
  toast(joinMode === "new" ? `Welcome, ${data.member.name}` : `Welcome back, ${data.member.name}`);
  await load().catch(() => {});
  const action = afterJoin;
  afterJoin = null;
  action?.();
});

// "Not you?" Unlinks this browser; the list stays saved under the name.
byId("account-btn").addEventListener("click", async () => {
  if (!state.member) return;
  const ok = await confirmMove({
    title: `Signed in as ${state.member.name}`,
    points: ["Your top 3 is saved under this name.", "Switch to rank under another name on this device. Your list stays saved."],
    ok: "Switch name",
  });
  if (!ok) return;
  const { error } = await db.rpc("forget_device");
  if (error) { toast("Couldn't switch. Try again."); return; }
  state.member = null;
  state.ranking = [];
  render();
  toast("Signed out of your name on this device");
});

/* ---------- results (admin only) ---------- */

const resultsSheet = bottomSheet(byId("results"), "results-grip", "results-close", () => byId("results-btn").focus({ preventScroll: true }));

const ORD = ["", "1st", "2nd", "3rd"];

byId("results-btn").addEventListener("click", async () => {
  const { data, error } = await db.rpc("admin_results");
  if (error) { toast("Couldn't load the leaderboard."); return; }
  renderLeaderboard(data || {});
  resultsSheet.show();
});

function renderLeaderboard({ books = [], people = [] }) {
  const top = books[0]?.points || 0;
  const done = people.filter((p) => p.complete).length;

  // Shared places: two books with the same points get the same number.
  const place = (b) => 1 + books.filter((x) => x.points > b.points).length;

  const bookRows = books.map((b) => {
    const leads = top > 0 && b.points === top;
    const voters = (b.voters || []).map((v) => el("span", {
      class: "voter" + (v.position === 1 ? " first" : "") + (v.counted ? "" : " uncounted"),
      title: v.counted ? `${v.name} put this ${ORD[v.position]}` : `${v.name} put this ${ORD[v.position]}. Counts once their list is finished.`,
    },
      el("span", { class: "voter-pos", text: String(v.position) }),
      el("span", { class: "voter-name", text: v.name }),
    ));
    return el("li", { class: "lb-row" + (leads ? " lead" : "") },
      el("span", { class: "lb-place", text: String(place(b)) }),
      coverNode(b.cover_url, b.title, leads ? "cover lb-cover-lg" : "cover cover-sm"),
      el("div", { class: "lb-main" },
        leads ? el("span", { class: "lb-tag", text: books.filter((x) => x.points === top).length > 1 ? "Tied for the lead" : "Leading" }) : null,
        el("span", { class: "slot-title", text: b.title }),
        b.author ? el("span", { class: "slot-author", text: b.author }) : null,
        el("div", { class: "lb-bar", "aria-hidden": "true" },
          el("span", { style: `transform: scaleX(${top ? b.points / top : 0})` })),
        voters.length ? el("div", { class: "voters" }, ...voters)
          : el("span", { class: "lb-none", text: "Not in anyone's top 3 yet" }),
      ),
      el("span", { class: "lb-points" },
        el("strong", { text: String(b.points) }),
        el("span", { text: b.points === 1 ? "pt" : "pts" })),
    );
  });

  const personRows = people.map((p) => el("li", { class: "lb-person" },
    el("span", { class: "avatar", "aria-hidden": "true", text: p.name.slice(0, 1).toUpperCase() }),
    el("span", { class: "lb-main" },
      el("span", { class: "slot-title", text: p.name }),
      el("span", { class: "result-status" + (p.complete ? " done" : ""),
        text: p.complete ? "Done" : p.ranking.length ? `${p.ranking.length} of 3 picked, not counted yet` : "Hasn't picked yet" })),
    el("span", { class: "topbar-slots", role: "img",
      "aria-label": p.ranking.length ? p.ranking.map((r, i) => `${i + 1}. ${r.title}`).join(", ") : "No picks" },
      ...[0, 1, 2].map((i) => {
        const r = p.ranking[i];
        return el("span", { class: "mini-slot" + (r ? " filled" : ""), title: r ? `${i + 1}. ${r.title}` : null },
          r ? coverNode(r.cover_url, r.title, "cover cover-mini") : null,
          el("span", { class: "mini-num", text: String(i + 1) }));
      })),
  ));

  byId("results-body").replaceChildren(
    el("h3", { class: "rank-pool-title", text: "Books" }),
    books.length ? el("ol", { class: "lb-books" }, ...bookRows)
      : el("p", { class: "rank-note", text: "No suggestions yet." }),
    el("h3", { class: "rank-pool-title", text: people.length ? `People · ${done} of ${people.length} done` : "People" }),
    people.length ? el("ul", { class: "lb-people" }, ...personRows)
      : el("p", { class: "rank-note", text: "Nobody has picked a name yet." }),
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
    notice("You can look, but adding and ranking books is switched off right now.");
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
