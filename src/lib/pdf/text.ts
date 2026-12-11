// Converts pdf.js text content into our PageText shape. Pure: no pdf.js import, works in the browser and in Node.
//
// Coordinates in PageText are PDF points in the page AS DISPLAYED (page rotation applied, crop box offset removed),
// origin bottom-left, y up. (x, y) is the bottom-left corner of the text item's axis-aligned box, (w, h) its size.
// Many CAD PDFs use a MediaBox that does not start at 0,0 (Maine 3843 uses -1512,-1080 .. 1512,1080), so raw
// text matrix values cannot be used directly; we always go through the viewport transform.
import type { PageText } from "../types";

/** The parts of a pdf.js TextItem we use. */
export type PdfTextItemLike = { str?: string; transform?: number[]; width?: number; height?: number };
/** The parts of a pdf.js PageViewport (scale 1) we use. */
export type ViewportLike = { width: number; height: number; transform: number[] };

// Broken ligatures seen in real addenda (Calibri "ti" mapped to U+019F) and standard Unicode ligatures.
const LIGATURES: [RegExp, string][] = [
  [/Ɵ/g, "ti"],
  [/ﬀ/g, "ff"],
  [/ﬁ/g, "fi"],
  [/ﬂ/g, "fl"],
  [/ﬃ/g, "ffi"],
  [/ﬄ/g, "ffl"],
];

export function cleanText(s: string): string {
  let out = s;
  for (const [re, rep] of LIGATURES) out = out.replace(re, rep);
  return out.replace(/\s+/g, " ");
}

function apply(m: number[], x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * pdf.js `page.getTextContent()` items + `page.getViewport({ scale: 1 })` -> PageText.
 * Drops empty and whitespace-only strings and pdf.js marked-content entries.
 */
export function toPageText(pageIndex: number, items: readonly unknown[], viewport: ViewportLike): PageText {
  const vt = viewport.transform;
  const H = viewport.height;
  const out: PageText["items"] = [];
  for (const raw of items) {
    const it = raw as PdfTextItemLike;
    if (typeof it.str !== "string" || !Array.isArray(it.transform)) continue;
    const str = cleanText(it.str).trim();
    if (!str) continue;
    const [a, b, c, d, e, f] = it.transform;
    const dirLen = Math.hypot(a, b) || 1;
    const upLen = Math.hypot(c, d) || 1;
    const width = Math.max(0, it.width ?? 0);
    const height = Math.max(0.1, it.height && it.height > 0 ? it.height : upLen);
    // Box in user space: from the baseline origin, `width` along the text direction and `height` along "up".
    const dx = (a / dirLen) * width;
    const dy = (b / dirLen) * width;
    const ux = (c / upLen) * height;
    const uy = (d / upLen) * height;
    const corners = [
      apply(vt, e, f),
      apply(vt, e + dx, f + dy),
      apply(vt, e + ux, f + uy),
      apply(vt, e + dx + ux, f + dy + uy),
    ];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [px, py] of corners) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    // Viewport space is top-left origin with y down; flip to bottom-left origin.
    out.push({ str, x: round2(minX), y: round2(H - maxY), w: round2(maxX - minX), h: round2(maxY - minY) });
  }
  return { pageIndex, width: round2(viewport.width), height: round2(viewport.height), items: out };
}
