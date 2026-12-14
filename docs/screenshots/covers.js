const { books } = require("./catalogue");
const byId = Object.fromEntries(Object.values(books).map((b) => [String(b.id), b]));
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
function shade(hex, f) { // f > 0 lighter, f < 0 darker
  const n = parseInt(hex.slice(1), 16); const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(f > 0 ? v + (255 - v) * f : v * (1 + f)));
  return "#" + ch.map((v) => v.toString(16).padStart(2, "0")).join("");
}
function wrap(text, max) {
  const out = []; let line = "";
  for (const w of text.split(" ")) { if ((line + " " + w).trim().length > max && line) { out.push(line); line = w; } else line = (line + " " + w).trim(); }
  if (line) out.push(line); return out;
}
function coverSvg(id) {
  const b = byId[id]; if (!b) return null;
  const W = 400, H = 600, light = shade(b.color, 0.35), dark = shade(b.color, -0.3), pale = shade(b.color, 0.75);
  const lines = wrap(b.title.toUpperCase(), b.title.length > 24 ? 10 : 9);
  const size = lines.length > 4 ? 34 : lines.length > 3 ? 38 : 44;
  const y0 = 330 - ((lines.length - 1) * (size + 8)) / 2 + 150 * 0;
  const motif = [
    `<circle cx="200" cy="150" r="78" fill="${light}" opacity=".85"/><circle cx="200" cy="150" r="52" fill="${b.color}"/>`,
    `<rect x="40" y="70" width="320" height="10" fill="${light}"/><rect x="40" y="96" width="320" height="4" fill="${light}"/><rect x="40" y="112" width="320" height="2" fill="${light}"/>`,
    `<path d="M120 220 V120 a80 80 0 0 1 160 0 V220 Z" fill="${light}" opacity=".85"/><path d="M150 220 V125 a50 50 0 0 1 100 0 V220 Z" fill="${dark}"/>`,
    `<path d="M0 190 L400 60 L400 110 L0 240 Z" fill="${light}" opacity=".8"/>`,
  ][b.id % 4];
  const t = lines.map((l, i) => `<text x="200" y="${y0 + i * (size + 8)}" text-anchor="middle" font-family="Georgia, 'DejaVu Serif', serif" font-weight="700" font-size="${size}" fill="${pale}" letter-spacing="2">${esc(l)}</text>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${shade(b.color, 0.08)}"/><stop offset="1" stop-color="${dark}"/></linearGradient></defs>
<rect width="${W}" height="${H}" fill="url(#g)"/><rect x="18" y="18" width="364" height="564" fill="none" stroke="${light}" stroke-width="2" opacity=".6"/>
${motif}${t}<line x1="140" y1="${H - 110}" x2="260" y2="${H - 110}" stroke="${light}" stroke-width="2"/>
<text x="200" y="${H - 70}" text-anchor="middle" font-family="Georgia, 'DejaVu Serif', serif" font-size="24" fill="${pale}" letter-spacing="3">${esc(b.author.toUpperCase())}</text></svg>`;
}
module.exports = { coverSvg };
