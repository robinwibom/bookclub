// Takes the pictures the changelog page shows, from the demo world (run seed.js, then seed-changelog.js, first).
// Writes docs/changelog/*.webp: phone screens at 390 px wide (2x) with rounded corners and a soft shadow.
const fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const { open } = require("./harness");

const OUT = path.resolve(__dirname, "../changelog");
const { user } = JSON.parse(fs.readFileSync(path.join(__dirname, ".maya.json")));
const only = process.argv[2] ? process.argv[2].split(",") : null;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const raw = fs.mkdtempSync("/tmp/nr-changelog-");
  const h = await open({ user });
  const p = h.page;
  const wait = (ms) => p.waitForTimeout(ms);
  // Hardcover can't be reached from here, so the author search answers from a made-up shelf of Richard Osman's books.
  const cover = (id) => `https://covers.openlibrary.org/b/id/${id}-L.jpg`;
  const osman = (title, id, pages, rating, position) => ({ title, author: "Richard Osman", pages, rating, genre: "Mystery", cover_url: cover(id), description: null, hc_url: null, position });
  const murder = [osman("The Thursday Murder Club", 9100011, 382, 4.03, 1), osman("The Man Who Died Twice", 9100014, 400, 4.08, 2), osman("The Bullet That Missed", 9100015, 416, 4.07, 3), osman("The Last Devil to Die", 9100016, 368, 4.1, 4), osman("The Impossible Fortune", 9100017, 448, 4.1, 5)];
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
  await p.route("**/functions/v1/catalog-search", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const body = JSON.parse(route.request().postData() || "{}");
    const out = body.author
      ? { ok: true, name: "Richard Osman", slug: "richard-osman", image: null, books_count: 9, hc_url: "https://hardcover.app/authors/richard-osman",
          series: [{ name: "The Thursday Murder Club", books: murder }], standalone: [osman("We Solve Murders", 9100018, 416, 3.96, null)] }
      : { ok: true, authors: [{ name: "Richard Osman", slug: "richard-osman", image: null, books_count: 9, top_books: murder.slice(0, 3).map((b) => b.title) }], books: murder.map(({ position, ...b }) => b) };
    await route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(out) });
  });
  const taken = [];
  // Crops the phone screen to `height` px (default: all of it) and keeps it for framing.
  const shot = async (name, height = 844, ms = 1500) => {
    await wait(ms);
    const f = path.join(raw, name + ".png");
    await p.screenshot({ path: f, clip: { x: 0, y: 0, width: 390, height } });
    taken.push(name); console.log("shot", name);
  };
  const home = async () => { await p.goto("http://localhost:4173/"); await wait(1500); };
  const club = async () => { await home(); await p.getByText("Tuesday Night Readers").first().click(); await wait(1800); };
  const clubMenu = async (row) => {
    await p.evaluate(() => window.scrollTo(0, 0)); await wait(300);
    await p.locator("#club-menu-btn").click(); await wait(900);
    await p.getByText(row, { exact: true }).first().click(); await wait(1200);
  };

  const shots = {
    async yourClubs() { await home(); await shot("your-clubs", 700, 800); },
    async authorSearch() {
      await home(); await p.getByText("Your TBR", { exact: true }).first().click(); await p.getByText("The Overstory").first().waitFor(); await wait(800);
      await p.locator("input:visible[placeholder^=\"Search by title or author\"]").first().pressSequentially("osman", { delay: 60 }); await shot("author-search", 844, 1300);
    },
    async authorPage() {
      await home(); await p.getByText("Your TBR", { exact: true }).first().click(); await p.getByText("The Overstory").first().waitFor(); await wait(800);
      await p.locator("input:visible[placeholder^=\"Search by title or author\"]").first().pressSequentially("osman", { delay: 60 }); await wait(2200);
      await p.getByText("Richard Osman").first().click(); await shot("author-page", 640, 1800);
    },
    async pagesTarget() {
      await club(); await clubMenu("Club settings"); await p.getByText("Rules", { exact: true }).first().click(); await wait(600);
      await p.getByText("Book length").first().evaluate((e) => e.scrollIntoView({ block: "start" })); await shot("pages-target", 640, 800);
    },
    async meetingPlace() { await club(); await p.getByText("Next meeting").first().click(); await shot("meeting-place", 560, 1500); },
    async feedback() {
      await home(); await p.getByRole("button", { name: "Profile" }).click(); await wait(1500);
      await p.getByText("Send feedback", { exact: true }).first().click(); await wait(900);
      await p.locator("textarea:visible").first().fill("The meeting page is lovely. Could the Where link open my maps app?"); await shot("feedback", 760, 800);
    },
    async clubSettings() { await club(); await clubMenu("Club settings"); await p.getByText("Rules", { exact: true }).first().click(); await shot("club-settings", 760); },
    async findClub() { await home(); await p.getByText("Start or join a club").first().click(); await wait(900); await p.getByText("Find a club").first().click(); await shot("find-a-club", 700, 1000); },
    async profilePage() { await club(); await clubMenu("Invite and members"); await p.getByText("Priya").first().click(); await shot("profile-page", 844, 2200); },
    async readList() { await home(); await p.getByText("Books you've read", { exact: true }).first().click(); await shot("read-list", 760); },
    async tbr() { await home(); await p.getByText("Your TBR", { exact: true }).first().click(); await shot("to-be-read", 760); },
    async holdMenu() {
      await club(); const c = p.locator("article.book").filter({ hasText: "Pachinko" }).first();
      await c.scrollIntoViewIfNeeded(); await wait(500); await c.click({ button: "right", force: true }); await shot("hold-menu", 844, 900);
    },
    async topCandidates() {
      await club(); await p.getByText("Top candidates", { exact: true }).first().click(); await wait(900);
      const y = await p.evaluate(() => { const t = [...document.querySelectorAll("[role=tab]")].find((x) => /top candidates/i.test(x.textContent)); return t.getBoundingClientRect().top + scrollY; });
      await p.evaluate((y) => window.scrollTo(0, y - 110), y); await shot("top-candidates", 620, 700);
    },
    async bookSheet() {
      await club(); const c = p.locator("article.book").filter({ hasText: "Man Who Died" }).first();
      await c.scrollIntoViewIfNeeded(); await c.click(); await shot("book-series", 844, 1500);
    },
    async suggestForm() { await club(); await p.locator(".add-card").first().click(); await wait(1200); await shot("suggest-form", 760); },
    async meetingRsvp() {
      await club(); await p.getByText("Next meeting").first().click(); await wait(1500);
      await p.getByText("Tasks", { exact: true }).first().evaluate((e) => e.scrollIntoView({ block: "start" })); await p.mouse.move(200, 500); await p.mouse.wheel(0, -30); await shot("meeting-rsvp", 640, 800);
    },
    async reactions() {
      await club(); await p.getByText("Next meeting").first().click(); await wait(1500);
      await p.getByText("Reactions", { exact: true }).first().scrollIntoViewIfNeeded(); await p.mouse.move(200, 500); await p.mouse.wheel(0, 330);
      await shot("reactions", 844, 1000);
    },
    async meeting() { await club(); await p.getByText("Next meeting").first().click(); await shot("meeting", 844, 1500); },
    async hint() {
      await club(); await p.locator(".add-card").first().click(); await wait(1200);
      await p.getByPlaceholder("Search by title or author").first().pressSequentially("Piranesi", { delay: 40 }); await shot("already-suggested", 640, 1500);
    },
    async subscribe() { await club(); await clubMenu("Subscribe to all meetings"); await shot("subscribe", 844); },
    async bookScreen() { await club(); await p.mouse.click(200, 262); await wait(300); await shot("book-screen", 844, 1500); },
    async profile() { await home(); await p.getByRole("button", { name: "Profile" }).click(); await wait(1500); await p.getByText("Your reading").first().evaluate((e) => e.scrollIntoView({ block: "start" })); await wait(300); await shot("profile-reading", 760, 800); },
  };
  for (const [k, f] of Object.entries(shots)) {
    if (only && !only.includes(k)) continue;
    try { await f(); } catch (e) { console.log("FAIL", k, e.message.split("\n")[0]); }
  }
  await h.close();

  // Frame: round the corners and add a soft shadow on a transparent background.
  const b = await chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 460, height: 940 }, deviceScaleFactor: 2 })).newPage();
  for (const name of taken) {
    const src = "data:image/png;base64," + fs.readFileSync(path.join(raw, name + ".png")).toString("base64");
    await page.setContent(`<body style="margin:0;background:transparent"><div id="f" style="display:inline-block;padding:24px">
      <img src="${src}" width="390" style="display:block;border-radius:30px;box-shadow:0 0 0 1px rgba(60,40,20,.16),0 14px 32px rgba(60,40,20,.20)"></div></body>`);
    await page.waitForTimeout(100);
    await page.locator("#f").screenshot({ path: path.join(raw, name + ".framed.png"), omitBackground: true });
  }
  await b.close();
  require("child_process").execFileSync("python3", ["-c", `
import sys, glob, os
from PIL import Image
for f in glob.glob(sys.argv[1] + "/*.framed.png"):
    name = os.path.basename(f).replace(".framed.png", "")
    Image.open(f).save(os.path.join(sys.argv[2], name + ".webp"), "WEBP", quality=82, method=6)
`, raw, OUT], { stdio: "inherit" });
  process.exit(0);
})();
