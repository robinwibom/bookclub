// Takes the README screenshots from the demo world and frames them. Run seed.js first.
const fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const { open } = require("./harness");

const OUT = path.resolve(__dirname, "../readme");
const { user } = JSON.parse(fs.readFileSync(path.join(__dirname, ".maya.json")));
const settle = (p, ms = 2200) => p.waitForTimeout(ms);

async function frame(png, out) {
  // Round the corners and add a soft shadow, on a transparent background, so the shots sit well on light and dark READMEs.
  const b = await chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 460, height: 940 }, deviceScaleFactor: 2 })).newPage();
  const src = "data:image/png;base64," + fs.readFileSync(png).toString("base64");
  await page.setContent(`<body style="margin:0;background:transparent"><div id="f" style="display:inline-block;padding:24px">
    <img src="${src}" width="390" style="display:block;border-radius:34px;box-shadow:0 0 0 1px rgba(60,40,20,.16),0 18px 40px rgba(60,40,20,.22)"></div></body>`);
  await page.locator("#f").screenshot({ path: out, omitBackground: true });
  await b.close();
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const raw = fs.mkdtempSync("/tmp/nr-shots-");
  const h = await open({ user });
  const p = h.page;
  const shot = async (name) => { await settle(p); const f = path.join(raw, name + ".png"); await p.screenshot({ path: f }); await frame(f, path.join(OUT, name + ".png")); console.log("wrote", name); };

  await p.goto("http://localhost:4173/");
  await shot("1-your-clubs");

  await p.getByText("Tuesday Night Readers").first().click();
  await shot("2-club");

  await p.getByText("Open", { exact: true }).first().click();
  await shot("3-top-3");
  await p.keyboard.press("Escape");
  await settle(p, 900);

  await p.getByText("Next meeting").first().click();
  await shot("4-meeting");

  await p.goto("http://localhost:4173/");
  await settle(p, 1200);
  await p.getByText("To be read").first().click();
  await shot("5-to-be-read");

  await h.close();
  require("child_process").execFileSync("python3", [path.join(__dirname, "to-webp.py")], { stdio: "inherit" }); // needs Pillow
  process.exit(0);
})();
