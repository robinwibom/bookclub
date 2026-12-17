// "Look around first": a tour of a made-up club for someone who found the app on their own.
// Nothing here touches the database. The club, its people and books live in this file, everyone
// sees the same one, and it is gone the moment the tour ends. The screens copy the real ones
// closely (the banner, Reading now, Suggestions, the Your top 3 bar and sheet, Top candidates,
// the meeting) so what they learn here is what they'll meet in a real club.
//
// Each step lights up what it talks about (the rest dims) and gives a soft pulse to what to press.

const BOOKS = {
  psalm: { title: "A Psalm for the Wild-Built", author: "Becky Chambers", colour: "#8fbf8f", ink: "#1f3a25", base: 8 },
  stat: { title: "Station Eleven", author: "Emily St. John Mandel", colour: "#23262d", ink: "#e9e2d4", base: 13 },
  pir: { title: "Piranesi", author: "Susanna Clarke", colour: "#b9a37a", ink: "#2f2717", base: 13 },
  // Never pickable by the one taking the tour (it's their suggestion); the others' picks still make it win.
  dune: { title: "Dune", author: "Frank Herbert", colour: "#c98a3d", ink: "#2b1a08", base: 25, pages: 612 },
  phm: { title: "Project Hail Mary", author: "Andy Weir", colour: "#16294a", ink: "#e9e2d4", pages: 476 },
};
const CLUB = { name: "Sunday Pages", colour: "#2f5f80", symbol: "moon" };
const PEOPLE = [
  { id: "t-maja", name: "Maja", colour: "#2b5a7a" },
  { id: "t-jonas", name: "Jonas", colour: "#8a6a2c" },
  { id: "t-elin", name: "Elin", colour: "#5b7a4a" },
];
const STEPS = 6;
const VOTERS = PEOPLE.length + 1; // shown 0–100 as a share of everyone's top pick

export function startTour({ el, svgIcon, clubBadge, personAvatar, onInvite, onFind, onOwn, track = () => {} }) {
  let s;
  const reset = () => (s = { added: false, top: [], chosen: false, meet: false, going: false, after: false, rated: 0 });
  reset();

  const layer = el("div", { class: "tr-layer", role: "dialog", "aria-modal": "true", "aria-label": "A look around" });
  const stage = el("div", { class: "tr-stage" });
  layer.append(stage);
  document.body.append(layer);
  document.documentElement.classList.add("tr-open");
  const lastFocus = document.activeElement;
  track("tour_start");

  const close = () => {
    document.removeEventListener("keydown", onKey);
    layer.classList.add("tr-leaving");
    const gone = () => { layer.remove(); document.documentElement.classList.remove("tr-open"); };
    matchMedia("(prefers-reduced-motion: reduce)").matches ? gone() : setTimeout(gone, 220);
  };
  const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); finish(true); } };
  document.addEventListener("keydown", onKey);

  /* ---------- pieces ---------- */

  const cover = (b, w = 46) => el("span", { class: "tr-cover", "aria-hidden": "true", style: `--w: ${w}px; --bg: ${b.colour}; --ink: ${b.ink}` },
    el("span", { text: b.title }));
  const label = (text) => el("p", { class: "tr-label", text });
  const btn = (text, onclick, cls = "") => el("button", { class: `btn ${cls}`.trim(), type: "button", onclick }, text);

  function banner() {
    const reading = s.chosen ? BOOKS.dune : BOOKS.phm;
    return el("div", { class: "tr-banner", style: `--club: ${CLUB.colour}` },
      el("div", { class: "tr-banner-covers", "aria-hidden": "true" }, ...["pir", "stat", "psalm", "phm", "dune", "pir"].map((k) => cover(BOOKS[k], 54))),
      el("div", { class: "tr-banner-text" }, clubBadge({ colour: CLUB.colour, symbol: CLUB.symbol }, 44, "club-badge"),
        el("div", {}, el("strong", { text: CLUB.name }), el("span", { text: `${VOTERS} members · Reading ${reading.title}` }))));
  }

  function readingCard({ readBtn = false } = {}) {
    const b = s.chosen ? BOOKS.dune : BOOKS.phm;
    const card = el("div", { class: "tr-reading", "data-tr": "reading" }, cover(b, 52),
      el("div", { class: "tr-reading-text" }, el("strong", { text: b.title }), el("span", { text: `${b.author} · ${b.pages} pages` }),
        readBtn ? el("button", { class: `tr-read-btn${s.rated ? " is-done" : ""}`, type: "button", "data-tr": "read", onclick: () => !s.rated && rate() },
          s.rated ? "Read" : "I've read it", s.rated ? svgIcon("M3.5 8.5l3 3 6-7", 14, 1.8) : null) : null));
    return card;
  }

  function meetingCard() {
    return el("button", { class: "tr-meeting", type: "button", "data-tr": "meeting", onclick: () => !s.after && meetingSheet() },
      el("span", { class: "tr-date" }, el("small", { text: "SAT" }), el("b", { text: "9" })),
      el("span", { class: "tr-meeting-text" },
        el("strong", { text: s.after ? "Last meeting · 18:00" : "Next meeting · 18:00" }),
        el("span", { text: s.after ? "Elin's place" : `Elin's place · pages 1–200${s.going ? " · You're going" : ""}` })));
  }

  function suggestionRow(k) {
    const b = BOOKS[k];
    return el("div", { class: "tr-book" }, cover(b, 52),
      el("div", { class: "tr-book-text" }, el("strong", { text: b.title }), el("span", { text: b.author + (k === "dune" ? " · Your suggestion" : "") })));
  }

  function topBar() {
    return el("div", { class: "tr-topbar", "data-tr": "topbar" },
      el("div", { class: "tr-slots", "aria-hidden": "true" }, ...[0, 1, 2].map((n) => s.top[n]
        ? cover(BOOKS[s.top[n]], 26) : el("span", { class: "tr-slot", text: String(n + 1) }))),
      el("div", { class: "tr-topbar-text" }, el("strong", { text: "Your top 3" }), el("span", { text: s.top.length ? `${s.top.length} of 3 picked` : "What should we read next?" })),
      el("button", { class: "tr-open-btn", type: "button", "data-tr": "open", onclick: () => topSheet() }, "Open"));
  }

  function club({ suggest = false, readBtn = false } = {}) {
    const list = ["psalm", "stat", "pir"].concat(s.added && !s.chosen ? ["dune"] : []);
    return el("div", { class: "tr-club" },
      el("div", { class: "tr-scroll" },
        banner(),
        el("div", { class: "tr-body" },
          label("Reading now"), readingCard({ readBtn }),
          s.meet ? meetingCard() : null,
          label("Suggestions"),
          suggest ? el("button", { class: "tr-suggest", type: "button", "data-tr": "suggest", onclick: suggestSheet },
            svgIcon("M8 3v10M3 8h10", 16, 1.6), el("span", { text: "Suggest a book" })) : null,
          ...list.map(suggestionRow))),
      s.chosen ? null : topBar());
  }

  // The card that talks. `at` puts it at the top when what it points to is at the bottom.
  function card(text, step, { next, nextText = "Next", at = "bottom" } = {}) {
    return el("div", { class: `tr-card at-${at}`, role: "status" },
      el("p", { text }),
      el("div", { class: "tr-card-row" },
        el("div", { class: "tr-dots", "aria-label": `Step ${step + 1} of ${STEPS}` }, ...Array.from({ length: STEPS }, (_, i) => el("i", { class: i === step ? "on" : "" }))),
        el("button", { class: "btn btn-quiet", type: "button", onclick: () => finish(true) }, "Skip"),
        next ? el("button", { class: "btn btn-primary", type: "button", "data-tr": "next", onclick: next }, nextText) : null));
  }

  // Draw a screen, then light up `lit` and pulse `press` (data-tr names, or a selector).
  function show(nodes, { lit = [], press = [] } = {}) {
    stage.replaceChildren(...nodes.filter(Boolean));
    const find = (k) => stage.querySelectorAll(k.startsWith("[") || k.startsWith(".") ? k : `[data-tr="${k}"]`);
    for (const k of press) for (const n of find(k)) n.classList.add("tr-press");
    for (const k of lit) for (const n of find(k)) n.classList.add("tr-lit");
    stage.classList.toggle("has-lit", !!stage.querySelector(".tr-lit"));
    const first = stage.querySelector(".tr-lit") || stage.querySelector(".tr-press");
    first?.scrollIntoView({ block: "center", behavior: "instant" });
    (stage.querySelector(".tr-press") || stage.querySelector(".tr-card .btn-primary") || stage.querySelector(".tr-card .btn"))?.focus({ preventScroll: true });
  }

  /* ---------- the steps ---------- */

  function step(i) {
    s.step = i;
    track("tour_step", { step: i + 1 });
    if (i === 0) show([club(), card(`Welcome to ${CLUB.name}. Everyone here is reading Project Hail Mary.`, 0, { next: () => step(1), at: "top" })],
      { lit: ["reading"], press: ["next"] });
    if (i === 1) show([club({ suggest: true }), card("Got a book you'd love to read together? Suggest one.", 1, { at: "top" })], { press: ["suggest"] });
    if (i === 2) show([club(), card("Dune is in. Now tell the club what you want to read next. Open your top 3.", 2, { at: "top" })],
      { lit: ["topbar"], press: ["open"] });
    if (i === 3) results();
    if (i === 4) show([club(), card("Maja has planned the first meeting. Tap it to see the details.", 4, { at: "top" })], { lit: ["meeting"] });
    if (i === 5) { s.after = true; show([club({ readBtn: true }), card("A few weeks later, you've finished Dune. Mark it as read.", 5, { at: "top" })], { lit: ["reading"], press: ["read"] }); }
  }

  function sheet(children, { tall = false } = {}) {
    return [el("div", { class: "tr-scrim" }), el("div", { class: `tr-sheet${tall ? " is-tall" : ""}` }, el("span", { class: "tr-grip", "aria-hidden": "true" }), ...children)];
  }

  function suggestSheet() {
    const b = BOOKS.dune;
    show([club({ suggest: true }), ...sheet([
      el("h2", { text: "Suggest a book" }),
      el("label", { class: "tr-field" }, "Title", el("input", { value: b.title, readonly: "" })),
      el("div", { class: "tr-match" }, cover(b, 46), el("div", {}, el("strong", { text: b.title }), el("span", { text: `${b.author} · ${b.pages} pages` }))),
      el("div", { class: "tr-sheet-actions" }, btn("Suggest", () => { s.added = true; step(2); }, "btn-primary")),
    ])], { press: [".tr-sheet .btn-primary"] });
  }

  function topSheet() {
    const left = Object.keys(BOOKS).filter((k) => k !== "phm" && !s.top.includes(k));
    const full = s.top.length === 3;
    const slot = (n) => {
      const k = s.top[n];
      if (!k) return el("div", { class: "tr-pick is-empty" }, el("span", { class: "tr-num", text: String(n + 1) }), el("span", { text: "Choose a book below" }));
      return el("div", { class: "tr-pick" }, el("span", { class: "tr-num is-set", text: String(n + 1) }), cover(BOOKS[k], 34),
        el("div", { class: "tr-book-text" }, el("strong", { text: BOOKS[k].title }), el("span", { text: BOOKS[k].author })),
        el("button", { class: "tr-remove", type: "button", "aria-label": `Remove ${BOOKS[k].title}`, onclick: () => { s.top = s.top.filter((x) => x !== k); topSheet(); } },
          svgIcon("M4 4l8 8M12 4l-8 8", 14, 1.6)));
    };
    const row = (k) => el("div", { class: "tr-row" }, cover(BOOKS[k], 40),
      el("div", { class: "tr-book-text" }, el("strong", { text: BOOKS[k].title }), el("span", { text: BOOKS[k].author })),
      k === "dune" ? el("span", { class: "tr-yours", text: "Yours" })
        : full ? null : el("button", { class: "btn tr-add", type: "button", "data-tr": "add", onclick: () => { s.top.push(k); topSheet(); } }, "Add"));
    show([club(), ...sheet([el("h2", { text: "Your top 3" }), slot(0), slot(1), slot(2), label("Suggestions"), ...left.map(row)], { tall: true }),
      card(full ? "That's your top 3. You can change it any time." : "Add the books you want most, best first. You can't vote for your own book.", 2,
        full ? { next: () => step(3), nextText: "Done" } : {})],
    { press: full ? ["next"] : ["add"] });
  }

  function results() {
    const pts = {};
    for (const k of ["dune", "stat", "pir", "psalm"]) pts[k] = BOOKS[k].base + ([10, 8, 5][s.top.indexOf(k)] || 0);
    const order = Object.keys(pts).sort((a, b) => pts[b] - pts[a]);
    const score = (k) => Math.round((pts[k] / (VOTERS * 10)) * 100);
    show([el("div", { class: "tr-club" }, el("div", { class: "tr-scroll tr-results" },
      el("h2", { text: "Top candidates" }),
      ...order.map((k, n) => el("div", { class: "tr-result", "data-tr": n === 0 ? "winner" : null },
        el("span", { class: "tr-rank", text: String(n + 1) }), cover(BOOKS[k], 40),
        el("div", { class: "tr-book-text" }, el("strong", { text: BOOKS[k].title }),
          el("span", { class: "tr-bar" }, el("span", { style: `width: ${score(k)}%` }))),
        el("b", { class: "tr-score", text: String(score(k)) }))))),
      card("Everyone's picks are in, yours too. Looking at the list, the club decided to read Dune next.", 3,
        { next: () => { s.chosen = true; s.meet = true; s.top = []; step(4); } })],
    { lit: ["winner"], press: ["next"] });
  }

  function meetingSheet() {
    const draw = () => show([club(), ...sheet([
      el("p", { class: "tr-label", text: "Next meeting" }),
      el("h2", { text: "Saturday 9 January" }),
      el("p", { class: "tr-sub", text: "18:00 · Elin's place, Storgatan 4" }),
      el("div", { class: "tr-match" }, cover(BOOKS.dune, 34), el("div", {}, el("strong", { text: "Pages 1–200" }), el("span", { text: "Dune" }))),
      el("div", { class: "tr-quote", text: "“Bring a quote”" }),
      el("div", { class: "tr-rsvp" },
        btn("I'm coming", () => { s.going = true; show([club(), card("Nice, you're on the list. See you there.", 4, { next: () => step(5), at: "top" })], { lit: ["meeting"], press: ["next"] }); }, "btn-primary"),
        btn("Can't make it", () => {})),
    ])], { press: [".tr-rsvp .btn-primary"] });
    draw();
  }

  function rate() {
    const stars = (n) => el("div", { class: "tr-stars", role: "radiogroup", "aria-label": "Your rating" },
      ...[1, 2, 3, 4, 5].map((i) => el("button", { class: `tr-star${i <= n ? " on" : ""}`, type: "button", role: "radio", "aria-checked": String(i === n),
        "aria-label": `${i} of 5`, "data-tr": "star", onclick: () => { s.rated = i; rate(); } }, "★")));
    show([club({ readBtn: true }), ...sheet([
      el("div", { class: "tr-rate-head" }, cover(BOOKS.dune, 44), el("div", {}, el("h2", { text: "What did you think?" }), el("span", { text: "Dune · Frank Herbert" }))),
      stars(s.rated)]),
    s.rated ? card("Your rating joins the club's. Dune moves to the shelf of books you've read together, and the next round starts.", 5,
      { next: () => finish(false), nextText: "Finish", at: "top" }) : null],
    { press: s.rated ? ["next"] : ["star"] });
  }

  // The end: the made-up club goes away, and they choose where to go for real.
  function finish(skipped) {
    track(skipped ? "tour_skip" : "tour_done", { step: (s.step ?? 0) + 1 });
    const go = (fn) => () => { close(); fn?.(); };
    show([el("div", { class: "tr-scrim is-plain", onclick: go(() => lastFocus?.focus?.()) }), el("div", { class: "tr-sheet tr-end" },
      el("span", { class: "tr-grip", "aria-hidden": "true" }),
      el("h2", { text: "Ready to join in?" }),
      el("div", { class: "tr-end-actions" },
        btn("I have an invite", go(onInvite), "btn-primary"),
        btn("Find a public club", go(onFind)),
        btn("Start your own", go(onOwn)),
        btn("Take the tour again", () => { reset(); step(0); }, "btn-quiet")))]);
    stage.querySelector(".tr-end .btn-primary")?.focus({ preventScroll: true });
  }

  step(0);
}
