// Picks a card colour from a cover, given its pixels shrunk to 24 x 36 (RGBA).
// Near-black, near-white and grey pixels are skipped, so a mostly black cover
// still gives its accent colour. What's left is grouped into similar colours,
// brighter and more saturated ones weigh more, and the biggest group wins.
// Its hue is kept but made deep, so the card's cream text always reads.
// Returns null when the cover has no colour to give.

function hsl(r: number, g: number, b: number): [number, number, number] {
  const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255, l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const R = r / 255, G = g / 255, B = b / 255;
  const h = mx === R ? ((G - B) / d + (G < B ? 6 : 0)) : mx === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h / 6, s, l];
}

function rgb(h: number, s: number, l: number): [number, number, number] {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => {
    t = (t + 1) % 1;
    const v = t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    return Math.round(v * 255);
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

export function cardColour(pixels: ArrayLike<number>): string | null {
  const groups = new Map<number, [number, number, number, number]>();
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    const [, s, l] = hsl(r, g, b);
    if (l < 0.1 || l > 0.92 || s < 0.15) continue;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4), w = 0.3 + s;
    const e = groups.get(key) ?? [0, 0, 0, 0];
    e[0] += w; e[1] += r * w; e[2] += g * w; e[3] += b * w;
    groups.set(key, e);
  }
  let best: [number, number, number, number] | null = null;
  for (const e of groups.values()) if (!best || e[0] > best[0]) best = e;
  if (!best) return null;
  const [h, s] = hsl(best[1] / best[0], best[2] / best[0], best[3] / best[0]);
  const [r, g, b] = rgb(h, Math.min(Math.max(s, 0.3), 0.55), 0.22);
  return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
}
