// Text-line utilities on PageText. Pure (browser + Node).
// PageText coordinates: points, origin bottom-left. Regions here ("Frac boxes") use page fractions with origin
// TOP-left, the same orientation as a rendered image, so a region can be applied to a PNG directly.
import type { PageText } from "../types";

export type TextItem = PageText["items"][number];

/** Fractions of the page, origin top-left (image orientation). */
export type FracBox = { x0: number; y0: number; x1: number; y1: number };

export type Line = {
  text: string;
  items: TextItem[];
  /** Bounding box in points, origin bottom-left. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Font size estimate in points. */
  size: number;
  vertical: boolean;
};

/**
 * True when an item is not plain horizontal text: vertical or diagonal (rotated dimension strings, "NOT IN SCOPE"
 * hatching labels). A horizontal run of n characters is roughly n x 0.5 font sizes wide.
 */
export function isVertical(it: TextItem): boolean {
  const n = it.str.length;
  if (n < 2) return false;
  if (n < 4) return it.h > it.w * 2; // "a." or "12" are nearly square; only clearly tall boxes are vertical
  return it.w < it.h * Math.max(1.2, n * 0.25);
}

/** Font size estimate of one item, in points. */
export function itemSize(it: TextItem): number {
  return isVertical(it) ? it.w : it.h;
}

/** Item center in page fractions, origin top-left. */
export function fracCenter(it: { x: number; y: number; w: number; h: number }, page: { width: number; height: number }) {
  return { fx: (it.x + it.w / 2) / page.width, fy: 1 - (it.y + it.h / 2) / page.height };
}

/** Item box in page fractions, origin top-left. */
export function fracBox(it: { x: number; y: number; w: number; h: number }, page: { width: number; height: number }): FracBox {
  return {
    x0: it.x / page.width,
    x1: (it.x + it.w) / page.width,
    y0: 1 - (it.y + it.h) / page.height,
    y1: 1 - it.y / page.height,
  };
}

export function inFrac(it: { x: number; y: number; w: number; h: number }, page: { width: number; height: number }, box: FracBox): boolean {
  const { fx, fy } = fracCenter(it, page);
  return fx >= box.x0 && fx <= box.x1 && fy >= box.y0 && fy <= box.y1;
}

export function unionFrac(a: FracBox | null, b: FracBox): FracBox {
  if (!a) return { ...b };
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

export const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

export function padFrac(b: FracBox, px: number, py = px): FracBox {
  return { x0: clamp01(b.x0 - px), y0: clamp01(b.y0 - py), x1: clamp01(b.x1 + px), y1: clamp01(b.y1 + py) };
}

/**
 * Groups items into text lines. Items on the same baseline are joined left to right; a horizontal gap larger than
 * `maxGap` x font size starts a new line, so table columns or notes beside the title block stay separate.
 */
export function pageLines(
  page: PageText,
  opts: { region?: FracBox; maxGap?: number; items?: TextItem[] } = {},
): Line[] {
  const maxGap = opts.maxGap ?? 2.5;
  const source = opts.items ?? page.items;
  const items = opts.region ? source.filter((it) => inFrac(it, page, opts.region!)) : source;
  const lines: Line[] = [];
  const horiz: TextItem[] = [];
  for (const it of items) {
    if (isVertical(it)) lines.push(makeLine([it], true));
    else horiz.push(it);
  }
  // Sort by vertical center, top first.
  const sorted = horiz
    .map((it) => ({ it, cy: it.y + it.h / 2, size: Math.max(0.5, it.h) }))
    .sort((a, b) => b.cy - a.cy || a.it.x - b.it.x);
  const rows: { cy: number; size: number; members: TextItem[] }[] = [];
  for (const s of sorted) {
    // Join the most recent row whose center is within 45% of the font size.
    let row: (typeof rows)[number] | undefined;
    for (let r = rows.length - 1; r >= 0 && r >= rows.length - 6; r--) {
      const cand = rows[r];
      const tol = 0.45 * Math.min(cand.size, s.size);
      const ratio = Math.max(cand.size, s.size) / Math.min(cand.size, s.size);
      if (Math.abs(cand.cy - s.cy) <= tol && ratio < 1.9) {
        row = cand;
        break;
      }
    }
    if (row) row.members.push(s.it);
    else rows.push({ cy: s.cy, size: s.size, members: [s.it] });
  }
  for (const row of rows) {
    const members = row.members.sort((a, b) => a.x - b.x);
    let cur: TextItem[] = [];
    let curRight = -Infinity;
    for (const it of members) {
      const size = Math.max(0.5, it.h);
      if (cur.length && it.x - curRight > maxGap * size) {
        lines.push(makeLine(cur, false));
        cur = [];
      }
      cur.push(it);
      curRight = Math.max(curRight, it.x + it.w);
    }
    if (cur.length) lines.push(makeLine(cur, false));
  }
  // Reading order: top to bottom, then left to right.
  lines.sort((a, b) => b.y + b.h - (a.y + a.h) || a.x - b.x);
  return lines;
}

function makeLine(items: TextItem[], vertical: boolean): Line {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) {
    x0 = Math.min(x0, it.x);
    y0 = Math.min(y0, it.y);
    x1 = Math.max(x1, it.x + it.w);
    y1 = Math.max(y1, it.y + it.h);
  }
  let text = "";
  let prevRight = -Infinity;
  for (const it of items) {
    if (text) {
      const gap = it.x - prevRight;
      // pdf.js sometimes splits one word into two runs; join those without a space.
      text += gap < 0.12 * Math.max(0.5, it.h) && !/\s$/.test(text) && /^[a-z]/.test(it.str) ? "" : " ";
    }
    text += it.str;
    prevRight = it.x + it.w;
  }
  const sizes = items.map(itemSize).sort((a, b) => a - b);
  return {
    text: text.replace(/\s+/g, " ").trim(),
    items,
    x: x0,
    y: y0,
    w: x1 - x0,
    h: y1 - y0,
    size: sizes[Math.floor(sizes.length / 2)] ?? 0,
    vertical,
  };
}

// ---------- dates ----------

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

/** Numeric date like 04/22/2026, 4/22/26, 07.02.26, 2026-04-22. Use with care: also matches some dimensions. */
export const NUMERIC_DATE_RE = /\b(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\b/;
export const MONTH_DATE_RE =
  /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/i;

const pad2 = (n: number) => String(n).padStart(2, "0");

function validYmd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/** Normalizes a US-style date string to YYYY-MM-DD, or null. */
export function toIsoDate(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = t.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return validYmd(y, +m[1], +m[2]);
  }
  m = t.match(MONTH_DATE_RE);
  if (m) {
    const mon = MONTHS[m[1].slice(0, 3).toLowerCase()] ?? MONTHS[m[1].slice(0, 4).toLowerCase()];
    return mon ? validYmd(+m[3], mon, +m[2]) : null;
  }
  return null;
}

/** Plain text of a whole page in reading order (lines joined with newlines). */
export function pagePlainText(page: PageText, maxGap = 3): string {
  return pageLines(page, { maxGap }).map((l) => l.text).join("\n");
}

export const normalizeSpaces = (s: string) => s.replace(/\s+/g, " ").trim();
