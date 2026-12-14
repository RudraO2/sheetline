// Builds the brand files from public/brand/*.svg and the Codex illustrations.
// Run: node scripts/brand-assets.mjs
// Writes: public/brand/logo-mark-{16..1024}.png, public/brand/logo-icon-{16..1024}.png, src/app/icon.png,
// src/app/apple-icon.png, src/app/opengraph-image.png, docs/assets/banner.png, docs/assets/og.png
import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const p = (...s) => join(root, ...s);

const fontDir = p("node_modules/next/dist/esm/next-devtools/server/font");
for (const f of ["geist-latin.woff2", "geist-mono-latin.woff2"]) {
  const fp = join(fontDir, f);
  if (existsSync(fp)) GlobalFonts.registerFromPath(fp, f.includes("mono") ? "GeistMono" : "Geist");
}
const SANS = GlobalFonts.has("Geist") ? "Geist" : "Segoe UI";
const MONO = GlobalFonts.has("GeistMono") ? "GeistMono" : "Consolas";

const svgImage = (file, size) => {
  const svg = readFileSync(p("public/brand", file), "utf8").replace("<svg ", `<svg width="${size}" height="${size}" `);
  return loadImage(Buffer.from(svg));
};

async function pngFromSvg(file, size, out) {
  const img = await svgImage(file, size);
  const c = createCanvas(size, size);
  c.getContext("2d").drawImage(img, 0, 0, size, size);
  writeFileSync(out, await c.encode("png"));
}

const SIZES = [16, 32, 48, 64, 128, 180, 192, 256, 512, 1024];
for (const s of SIZES) {
  await pngFromSvg("logo-mark.svg", s, p(`public/brand/logo-mark-${s}.png`));
  await pngFromSvg("logo-icon.svg", s, p(`public/brand/logo-icon-${s}.png`));
}
await pngFromSvg("logo-icon.svg", 32, p("src/app/icon.png"));
await pngFromSvg("logo-icon.svg", 180, p("src/app/apple-icon.png"));

// ---------- shared drawing ----------
const INK = "#16181d";
const INK2 = "#3a3e47";
const MUTED = "#5f636b";
const ACCENT = "#2f55e4";

async function lockup(g, x, y, h) {
  const mark = await svgImage("logo-mark.svg", 256);
  // the mark's sheet spans y 16..48 of 64; scale so the sheet is h tall
  const scale = h / 32;
  const size = 64 * scale;
  g.drawImage(mark, x - 7 * scale, y - 16 * scale, size, size);
  g.fillStyle = INK;
  g.font = `600 ${Math.round(h * 0.95)}px ${SANS}`;
  g.textBaseline = "middle";
  g.fillText("Sheetline", x + 50 * scale + h * 0.38, y + h / 2 + h * 0.03);
}

function wrap(g, text, x, y, maxW, lh) {
  const words = text.split(" ");
  let line = "";
  for (const w of words) {
    const t = line ? `${line} ${w}` : w;
    if (g.measureText(t).width > maxW && line) {
      g.fillText(line, x, y);
      y += lh;
      line = w;
    } else line = t;
  }
  g.fillText(line, x, y);
  return y + lh;
}

async function poster(W, H, out, { titleSize, subSize, pad, illus }) {
  const c = createCanvas(W, H);
  const g = c.getContext("2d");
  const art = await loadImage(readFileSync(p("public/brand/art-banner.png")));
  // paint the canvas in the art's own paper colour so there is no seam
  const probe = createCanvas(4, 4);
  probe.getContext("2d").drawImage(art, -8, -8);
  const [r, gg, b] = probe.getContext("2d").getImageData(0, 0, 1, 1).data;
  g.fillStyle = `rgb(${r} ${gg} ${b})`;
  g.fillRect(0, 0, W, H);
  // the art's left 35% is empty paper: crop it and fit the drawing into the right part of the canvas
  const sx = 560;
  const sw = art.width - sx;
  const dw = W * illus;
  const dh = (art.height * dw) / sw;
  g.drawImage(art, sx, 0, sw, art.height, W - dw, (H - dh) / 2, dw, dh);
  await lockup(g, pad, pad, Math.round(titleSize * 0.62));
  g.fillStyle = INK;
  g.textBaseline = "alphabetic";
  g.font = `600 ${titleSize}px ${SANS}`;
  let y = pad + titleSize * 2.2;
  y = wrap(g, "Drywall takeoffs, billed only for sheets that changed.", pad, y, W * 0.36, titleSize * 1.1);
  g.fillStyle = INK2;
  g.font = `400 ${subSize}px ${SANS}`;
  y = wrap(
    g,
    "Claude takes off every sheet. An estimator checks it. Stripe bills per sheet, and an addendum costs only the sheets the architect replaced.",
    pad,
    y + subSize * 0.6,
    W * 0.34,
    subSize * 1.45,
  );
  g.fillStyle = MUTED;
  g.font = `500 ${Math.round(subSize * 0.8)}px ${MONO}`;
  g.fillText("$6 a sheet  ·  $3 a replaced sheet  ·  late is free", pad, H - pad * 0.8);
  g.fillStyle = ACCENT;
  g.fillRect(pad, H - pad * 0.8 - subSize * 1.6, 48, 4);
  writeFileSync(out, await c.encode("png"));
}

mkdirSync(p("docs/assets"), { recursive: true });
await poster(1600, 640, p("docs/assets/banner.png"), { titleSize: 46, subSize: 20, pad: 72, illus: 0.56 });
await poster(1200, 630, p("src/app/opengraph-image.png"), { titleSize: 42, subSize: 18, pad: 60, illus: 0.55 });
writeFileSync(p("docs/assets/og.png"), readFileSync(p("src/app/opengraph-image.png")));
console.log("fonts:", SANS, MONO, "done");
