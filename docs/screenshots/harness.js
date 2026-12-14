const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const { handle, makeSession } = require("./shim");
const { coverSvg } = require("./covers");
const ROOT = path.resolve(__dirname, "../..");
const REF = "qsaoilwlnczdqjflhlnk";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".json": "application/json" };

function serve(port) {
  return new Promise((res) => {
    const s = http.createServer((req, rsp) => {
      let p = decodeURIComponent(new URL(req.url, "http://x").pathname); if (p === "/") p = "/index.html";
      const f = path.join(ROOT, p);
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rsp.writeHead(404).end(); return; }
      rsp.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" }); fs.createReadStream(f).pipe(rsp);
    }).listen(port, () => res(s));
  });
}

async function open({ user, viewport = { width: 390, height: 844 }, scale = 2, theme, now = "2026-12-14T17:30:00Z", mobile = true }) {
  const server = await serve(4173);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale, isMobile: mobile, hasTouch: mobile, timezoneId: "Europe/Stockholm", locale: "en-GB", colorScheme: "light" });
  await ctx.clock.install({ time: new Date(now) });
  const session = makeSession(user);
  await ctx.addInitScript(({ ref, session, theme }) => {
    localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify(session));
    if (theme) localStorage.setItem("theme", theme);
  }, { ref: REF, session, theme });
  await ctx.route(`https://${REF}.supabase.co/**`, async (route) => {
    const req = route.request();
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const out = await handle({ method: req.method(), url: req.url(), headers: req.headers(), body: req.postData() });
    await route.fulfill({ status: out.status, headers: { ...cors, "content-type": "application/json" }, body: out.body === null ? "" : JSON.stringify(out.body) });
  });
  await ctx.route("https://covers.openlibrary.org/**", async (route) => {
    const id = /\/id\/(\d+)-/.exec(route.request().url())?.[1];
    const svg = id && coverSvg(id);
    if (!svg) return route.fulfill({ status: 404 });
    await route.fulfill({ status: 200, contentType: "image/svg+xml", headers: { "access-control-allow-origin": "*" }, body: svg });
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("pageerror:", e.message));
  page.on("console", (m) => { if (m.type() === "error") console.log("console.error:", m.text().slice(0, 200)); });
  return { page, ctx, browser, server, close: async () => { await browser.close(); server.close(); } };
}
module.exports = { open };
