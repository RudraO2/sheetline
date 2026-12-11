// Title block heuristics. Pure (browser + Node): no pdf.js, no AI, no I/O.
//
// What it reads from each page's text layer:
// - where the title block is (cluster of labels such as SHEET No., SCALE, DRAWN BY, REV / DESCRIPTION / DATE)
// - sheet number (largest sheet-number-shaped text in the title block, near a SHEET No. label)
// - sheet title (large title block text that is not repeated on every sheet; falls back to the drawing index)
// - revision and revision date (highest row of the revision table)
// - scale (title block SCALE value; when it says "As indicated", the scale under the main floor plan title)
// - discipline (sheet number prefix, then title words), narrative/spec page detection, drywall/paint relevance
import type { PageText, SheetIndexEntry } from "../types";
import {
  fracBox,
  fracCenter,
  inFrac,
  itemSize,
  isVertical,
  MONTH_DATE_RE,
  NUMERIC_DATE_RE,
  normalizeSpaces,
  padFrac,
  pageLines,
  toIsoDate,
  unionFrac,
  type FracBox,
  type Line,
  type TextItem,
} from "./lines";
import { looksLikeScale, normalizeQuotes, parseScale } from "../takeoff/scale";

export type Discipline = SheetIndexEntry["discipline"];

// ---------- compaction (shared by UI, Data and Engine) ----------

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Rounds coordinates to 0.1 pt and drops empty or whitespace-only strings. Merges nothing else. */
export function compactPageText(pages: PageText[]): PageText[] {
  return pages.map((p) => ({
    pageIndex: p.pageIndex,
    width: round1(p.width),
    height: round1(p.height),
    items: p.items
      .filter((it) => typeof it.str === "string" && it.str.trim().length > 0)
      .map((it) => ({ str: it.str, x: round1(it.x), y: round1(it.y), w: round1(it.w), h: round1(it.h) })),
  }));
}

// ---------- sheet numbers ----------

/** Sheet numbers: A101, AE101, AD-101, S2.1, M-001, FP-1, A0.2A, MD1.0, G-001, C1.0, E0.01 */
export const SHEET_NO_RE = /^[A-Z]{1,3}[-.]?\d{1,4}(?:[.-]\d{1,3})?[A-Z]?$/;
/** Same shape, for searching inside running text. */
export const SHEET_NO_IN_TEXT_RE = /\b[A-Z]{1,3}[-.]?\d{1,4}(?:[.-]\d{1,3})?[A-Z]?\b/g;
const KNOWN_PREFIX_LETTERS = new Set("GHVBCLSAIQFPDMETXZOWK".split(""));
// Shapes that look like sheet numbers but are usually something else.
const NOT_SHEET_RE = /^(R-?\d+|U-?\d+|PT-?\d+|NO\.?\d*|PH-?\d|EL\.?\d|CL\.?\d|TYP\d*|MIN\d*|MAX\d*|AFF\d*|HR\d*)$/;
// Detail and view tags (A1, H1, E15) have the same shape as small-project sheet numbers; they only count inside the title block.
const SHORT_TAG_RE = /^[A-Z]\d{1,2}[A-Z]?$/;

export function normalizeSheetNumber(s: string): string {
  return s.trim().toUpperCase().replace(/\s+/g, "");
}

/** Canonical key for matching the same sheet across sets: AD-101, AD 101 and AD101 all become AD101. */
export function sheetKey(s: string | null | undefined): string {
  return (s ?? "").toUpperCase().replace(/[\s-]/g, "");
}

export function looksLikeSheetNumber(s: string): boolean {
  const t = normalizeSheetNumber(s);
  return SHEET_NO_RE.test(t) && KNOWN_PREFIX_LETTERS.has(t[0]);
}

// ---------- labels ----------

const LABELS: { kind: string; re: RegExp }[] = [
  { kind: "sheetno", re: /^(sheet|drawing|dwg\.?)\s*(no\.?|number|num\.?|#)\s*:?$/i },
  { kind: "sheetno", re: /^sheet\s*:?$/i },
  { kind: "title", re: /^(sheet|drawing|dwg\.?)\s*(title|name)\s*:?$/i },
  { kind: "title", re: /^(title|content|contents)\s*:?$/i },
  { kind: "project", re: /^(project|job)\s*(no\.?|number|#|name)?\s*:?$/i },
  { kind: "scale", re: /^(graphic\s+)?scale\s*:?$/i },
  { kind: "people", re: /^(drawn|checked|designed|approved|reviewed)\s*(by)?\s*:?$/i },
  { kind: "people", re: /^(pic\/pm|pm|pic|project\s+manager|project\s+architect)\s*:?$/i },
  { kind: "date", re: /^(issue\s+)?date\s*:?$/i },
  { kind: "date", re: /^(revised|issued|plot\s+date)\s*:?$/i },
  { kind: "rev", re: /^(rev\.?|revision|revisions|no\.?|mark|#)\s*:?$/i },
  { kind: "rev", re: /^description\s*:?$/i },
  { kind: "misc", re: /^(key\s*plan|seal|consultants?|client|owner|north|project\s+phase|phase|file\s+name|revit\s+file|.*revit\s+file\s*:?)$/i },
  { kind: "misc", re: /^(©|\(c\)|copyright)\b/i },
];

function labelKind(str: string): string | null {
  const t = str.trim();
  if (t.length > 30) return null;
  for (const l of LABELS) if (l.re.test(t)) return l.kind;
  return null;
}

// ---------- title block region ----------

export type TitleBlock = {
  /** Tight box around the title block contents (labels, revision rows, number, title). Fractions, origin top-left. */
  region: FracBox;
  /** Wider search area (full right column, bottom band or corner). */
  strip: FracBox;
  layout: "right" | "bottom" | "corner" | "unknown";
  labels: { item: TextItem; kind: string }[];
};

export function detectTitleBlock(page: PageText): TitleBlock {
  const labels: { item: TextItem; kind: string }[] = [];
  for (const it of page.items) {
    if (isVertical(it)) continue;
    const kind = labelKind(it.str);
    if (kind) labels.push({ item: it, kind });
  }
  // Labels count only where they cluster near the page edge: title blocks sit on the right or bottom.
  const edgeLabels = labels.filter((l) => {
    const c = fracCenter(l.item, page);
    return c.fx > 0.55 || c.fy > 0.7;
  });
  if (edgeLabels.length >= 3) {
    // Chain-cluster from the label nearest the bottom-right corner. Legends elsewhere on the sheet (symbol keys that
    // show "SHEET" or "DRAWING TITLE" as examples) stay out unless they touch the title block.
    const pts = edgeLabels.map((l) => ({ l, c: fracCenter(l.item, page) }));
    pts.sort((a, b) => b.c.fx + b.c.fy - (a.c.fx + a.c.fy));
    const keptPts = [pts[0]];
    const rest = pts.slice(1);
    let grew = true;
    while (grew) {
      grew = false;
      for (let i = rest.length - 1; i >= 0; i--) {
        const p = rest[i];
        if (keptPts.some((k) => Math.hypot((k.c.fx - p.c.fx) / 0.16, (k.c.fy - p.c.fy) / 0.25) <= 1)) {
          keptPts.push(p);
          rest.splice(i, 1);
          grew = true;
        }
      }
    }
    const kept = keptPts.map((p) => p.l);
    let box: FracBox | null = null;
    for (const l of kept) box = unionFrac(box, fracBox(l.item, page));
    if (box && kept.length >= 3) {
      const w = box.x1 - box.x0;
      const h = box.y1 - box.y0;
      let layout: TitleBlock["layout"];
      let strip: FracBox;
      if (box.x0 > 0.55 && w < 0.24) {
        layout = "right";
        strip = { x0: Math.max(0, box.x0 - 0.02), y0: 0, x1: 1, y1: 1 };
      } else if (box.y0 > 0.6 && w > 0.3 && h < 0.3) {
        layout = "bottom";
        strip = { x0: 0, y0: Math.max(0, box.y0 - 0.03), x1: 1, y1: 1 };
      } else {
        layout = "corner";
        strip = { x0: Math.max(0, box.x0 - 0.05), y0: Math.max(0, box.y0 - 0.08), x1: 1, y1: 1 };
      }
      const region = padFrac({ x0: box.x0, y0: box.y0, x1: 1, y1: box.y1 > 0.85 ? 1 : box.y1 }, 0.01, 0.012);
      return { region, strip, layout, labels: kept.map((l) => ({ item: l.item, kind: l.kind })) };
    }
  }
  // No label cluster: assume the common bottom-right corner.
  return {
    region: { x0: 0.75, y0: 0.8, x1: 1, y1: 1 },
    strip: { x0: 0.7, y0: 0.55, x1: 1, y1: 1 },
    layout: "unknown",
    labels: [],
  };
}

// ---------- sheet number ----------

export type SheetNumberPick = { value: string; item: TextItem; confidence: "high" | "medium" | "low"; score: number };

export function findSheetNumber(page: PageText, tb: TitleBlock): SheetNumberPick | null {
  const cands = page.items.filter((it) => {
    const t = normalizeSheetNumber(it.str);
    return SHEET_NO_RE.test(t) && KNOWN_PREFIX_LETTERS.has(t[0]) && !NOT_SHEET_RE.test(t);
  });
  if (!cands.length) return null;
  const sheetLabels = tb.labels.filter((l) => l.kind === "sheetno").map((l) => fracCenter(l.item, page));
  const inStrip = cands.filter((c) => inFrac(c, page, tb.strip));
  const maxSize = Math.max(...(inStrip.length ? inStrip : cands).map(itemSize));
  let best: SheetNumberPick | null = null;
  for (const it of cands) {
    const c = fracCenter(it, page);
    const size = itemSize(it);
    let score = 0;
    const strip = inFrac(it, page, tb.strip);
    const tight = inFrac(it, page, padFrac(tb.region, 0.03));
    if (strip) score += 2;
    if (tight) score += 2;
    score += 6 * Math.min(1, size / (maxSize || 1));
    if (sheetLabels.length) {
      const d = Math.min(...sheetLabels.map((l) => Math.hypot(l.fx - c.fx, (l.fy - c.fy) * 0.7)));
      if (d < 0.06) score += 3;
      else if (d < 0.12) score += 1.5;
    }
    score += 0.75 * c.fx + 0.75 * c.fy; // bottom-right bias
    if (it.str.trim() !== normalizeSheetNumber(it.str) && /\s/.test(it.str.trim())) score -= 0.5;
    if (SHORT_TAG_RE.test(normalizeSheetNumber(it.str)) && !tight) score -= 3;
    if (hasTitleBeside(it, page)) score -= 2; // a row of a drawing list, not the title block number
    if (!best || score > best.score) {
      const confidence: SheetNumberPick["confidence"] =
        tight && size >= maxSize * 0.95 ? "high" : strip && size >= maxSize * 0.7 ? "medium" : "low";
      best = { value: normalizeSheetNumber(it.str), item: it, confidence, score };
    }
  }
  if (best && best.confidence === "low" && best.score < 5) return null;
  return best;
}

/** True when a sheet-number item has words right beside it on the same baseline (drawing list row). */
function hasTitleBeside(it: TextItem, page: PageText): boolean {
  const cy = it.y + it.h / 2;
  for (const o of page.items) {
    if (o === it) continue;
    if (Math.abs(o.y + o.h / 2 - cy) > it.h * 0.45) continue;
    const gap = o.x - (it.x + it.w);
    if (gap < 0 || gap > it.h * 8) continue;
    if (o.str.replace(/[^A-Za-z]/g, "").length >= 4 && !labelKind(o.str)) return true;
  }
  return false;
}

// ---------- dates ----------

function findDate(s: string): string | null {
  const m = s.match(NUMERIC_DATE_RE) ?? s.match(MONTH_DATE_RE);
  return m ? m[0] : null;
}

// ---------- revision ----------

export type RevisionPick = {
  revision: string;
  date: string | null;
  description: string | null;
  rows: string[];
  /** Box around the revision table rows, fractions origin top-left. */
  rowsBox: FracBox | null;
};

// Group order per pattern: [rev, desc, date] capture indexes.
const REV_ROW_RES: { re: RegExp; rev: number; desc: number; date: number }[] = [
  // 1 ADDENDUM 01 07/27/2026
  { re: /^(\d{1,2}|[A-Z])\s*[.)]?\s+([A-Za-z#][^]*?)\s+(\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))$/, rev: 1, desc: 2, date: 3 },
  // 1 07/27/2026 ADDENDUM 01
  { re: /^(\d{1,2}|[A-Z])\s*[.)]?\s+(\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\s+([A-Za-z#][^]*)$/, rev: 1, desc: 3, date: 2 },
  // ADDENDUM 01 07/27/2026 1
  { re: /^([A-Za-z#][^]*?)\s+(\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\s+(\d{1,2})$/, rev: 3, desc: 1, date: 2 },
];

const revRank = (r: string) => (/^\d+$/.test(r) ? 100 + parseInt(r, 10) : r.charCodeAt(0) - 64);

export function findRevision(page: PageText, tb: TitleBlock): RevisionPick {
  const lines = pageLines(page, { region: tb.strip, maxGap: 18 });
  const rows: { rev: string; desc: string; date: string | null }[] = [];
  let rowsBox: FracBox | null = null;
  for (const l of lines) {
    if (l.vertical) continue;
    const t = normalizeSpaces(l.text);
    if (t.length > 90) continue;
    for (const p of REV_ROW_RES) {
      const m = t.match(p.re);
      if (m) {
        const desc = m[p.desc].trim();
        if (/^(description|date|rev\.?)$/i.test(desc)) break;
        rows.push({ rev: m[p.rev].toUpperCase(), desc, date: toIsoDate(m[p.date]) });
        rowsBox = unionFrac(rowsBox, fracBox(l, page));
        break;
      }
    }
  }
  if (rows.length) {
    rows.sort((a, b) => revRank(b.rev) - revRank(a.rev) || (b.date ?? "").localeCompare(a.date ?? ""));
    const top = rows[0];
    return { revision: top.rev, date: top.date, description: top.desc, rows: rows.map((r) => `${r.rev} ${r.desc} ${r.date ?? ""}`.trim()), rowsBox };
  }
  // No revision table: use a DATE label value as the issue date.
  let date: string | null = null;
  for (const l of lines) {
    if (/\b(date|issued)\b/i.test(l.text)) {
      const d = findDate(l.text);
      if (d) {
        date = toIsoDate(d);
        if (date) break;
      }
    }
  }
  return { revision: "0", date, description: null, rows: [], rowsBox: null };
}

// ---------- scale ----------

export type ViewScale = { scale: string; viewTitle: string | null; viewTag: string | null; fx: number; fy: number };

export type ScalePick = { titleBlockScale: string | null; mainScale: string | null; views: ViewScale[] };

const VIEW_TAG_RE = /^[A-Z]{0,2}\d{1,2}[A-Z]?$/;

export function findScales(page: PageText, tb: TitleBlock): ScalePick {
  const scaleItems = page.items.filter((it) => !isVertical(it) && looksLikeScale(it.str));
  let titleBlockScale: string | null = null;
  const scaleLabels = tb.labels.filter((l) => l.kind === "scale" && !/graphic/i.test(l.item.str)).map((l) => fracCenter(l.item, page));
  let bestD = Infinity;
  for (const it of scaleItems) {
    if (!inFrac(it, page, tb.strip)) continue;
    const c = fracCenter(it, page);
    const d = scaleLabels.length ? Math.min(...scaleLabels.map((l) => Math.hypot(l.fx - c.fx, (l.fy - c.fy) * 2))) : 0.5;
    if (d < bestD) {
      bestD = d;
      titleBlockScale = normalizeQuotes(it.str).replace(/\s+/g, " ").trim();
    }
  }
  // View scales: the scale note sits just under a view title ("H1  FIRST FLOOR PLAN" / "1/8" = 1'-0"").
  const lines = pageLines(page, { maxGap: 3 }).filter((l) => !l.vertical);
  const views: ViewScale[] = [];
  for (const it of scaleItems) {
    if (inFrac(it, page, tb.region)) continue;
    const parsed = parseScale(it.str);
    if (!parsed) continue;
    const top = it.y + it.h;
    let title: Line | null = null;
    let titleCost = Infinity;
    let tag: string | null = null;
    let tagCost = Infinity;
    for (const l of lines) {
      if (l.y < top - 1 || l.y > top + 6 * Math.max(4, it.h)) continue; // just above the scale note
      if (l.x + l.w < it.x - 4 || l.x > it.x + page.width * 0.3) continue;
      if (looksLikeScale(l.text)) continue;
      const cost = Math.abs(l.x - it.x) + 2 * Math.max(0, l.y - top);
      const letters = l.text.replace(/[^A-Za-z]/g, "");
      if (letters.length < 3) {
        if (VIEW_TAG_RE.test(l.text.trim()) && cost < tagCost) {
          tag = l.text.trim();
          tagCost = cost;
        }
        continue;
      }
      if (l.size < 0.8 * it.h) continue; // view titles are at least as large as the scale note
      if (cost < titleCost) {
        title = l;
        titleCost = cost;
      }
    }
    let viewTitle = title?.text ?? null;
    if (viewTitle) {
      const m = viewTitle.match(/^([A-Z]{0,2}\d{1,2}[A-Z]?)\s+(.+)$/);
      if (m && !tag) {
        tag = m[1];
        viewTitle = m[2];
      }
    }
    const c = fracCenter(it, page);
    views.push({ scale: parsed.text, viewTitle, viewTag: tag, fx: c.fx, fy: c.fy });
  }
  let mainScale: string | null = null;
  const tbParsed = parseScale(titleBlockScale);
  if (tbParsed) mainScale = tbParsed.text;
  else if (views.length) {
    const rank = (v: ViewScale) => {
      const t = (v.viewTitle ?? "").toUpperCase();
      let r = 0;
      if (/FLOOR PLAN|\bPLAN\b/.test(t)) r += 3;
      if (/REFLECTED|CEILING|ROOF|ENLARGED|PARTIAL|KEY PLAN/.test(t)) r -= 2;
      if (/DETAIL|SECTION|ELEVATION/.test(t)) r -= 1;
      return r;
    };
    const sorted = [...views].sort((a, b) => rank(b) - rank(a));
    if (rank(sorted[0]) > 0) mainScale = sorted[0].scale;
    else {
      const counts = new Map<string, number>();
      for (const v of views) counts.set(v.scale, (counts.get(v.scale) ?? 0) + 1);
      mainScale = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }
  }
  return { titleBlockScale, mainScale, views };
}

// ---------- title ----------

const BOILERPLATE_RE =
  /^(construction documents?|bid (set|documents?)|issued for (bid|construction|permit|review)|not for construction|for (bid|construction|permit|review)|preliminary|progress (set|print)|design development|schematic design|permit set|all rights reserved\.?|.*copyright.*|no reproduction.*|project (no\.?|number)|scale|date|drawn by|checked by|as indicated|as noted|project north|north|key plan|seal|.*\.com|.*www\..*)$/i;

/** Lines that repeat on most drawing pages (project name, firm, address) are not sheet titles. */
export function boilerplateLines(pages: PageText[], tbs: TitleBlock[]): Set<string> {
  const counts = new Map<string, number>();
  let n = 0;
  pages.forEach((p, i) => {
    const tb = tbs[i];
    if (!tb || tb.layout === "unknown") return;
    n++;
    const seen = new Set<string>();
    for (const l of pageLines(p, { region: tb.strip })) seen.add(normalizeSpaces(l.text).toUpperCase());
    for (const s of seen) counts.set(s, (counts.get(s) ?? 0) + 1);
  });
  const out = new Set<string>();
  if (n < 3) return out;
  for (const [s, c] of counts) if (c >= Math.max(3, Math.ceil(n * 0.5))) out.add(s);
  return out;
}

export function findTitle(
  page: PageText,
  tb: TitleBlock,
  sheetNo: SheetNumberPick | null,
  boilerplate: Set<string> = new Set(),
): string | null {
  if (tb.layout === "unknown") return null;
  const area = padFrac(tb.region, 0.02, 0.06);
  const lines = pageLines(page, { region: area, maxGap: 3 }).filter((l) => !l.vertical);
  const titleLabels = tb.labels.filter((l) => l.kind === "title").map((l) => l.item);
  const projectLabels = tb.labels.filter((l) => l.kind === "project").map((l) => l.item);
  const cands = lines.filter((l) => {
    const t = normalizeSpaces(l.text);
    const up = t.toUpperCase();
    if (t.length < 3 || t.length > 70) return false;
    if (labelKind(t)) return false;
    if (/:\s*$/.test(t)) return false;
    if (/^[A-Z .#/&]{2,22}:\s/i.test(t)) return false; // "BGS NUM: 3809" style label + value
    if (boilerplate.has(up)) return false;
    if (BOILERPLATE_RE.test(t)) return false;
    if (sheetNo && l.items.includes(sheetNo.item)) return false;
    if (looksLikeSheetNumber(t) || looksLikeScale(t)) return false;
    if (findDate(t) && t.replace(NUMERIC_DATE_RE, "").trim().length < 4) return false;
    if (/^[\d\s.\-#/]+$/.test(t)) return false; // project numbers, dates
    const letters = t.replace(/[^A-Za-z]/g, "");
    if (letters.length < 3) return false;
    const upperRatio = letters.replace(/[^A-Z]/g, "").length / letters.length;
    if (upperRatio < 0.6) return false; // titles are capitals; addresses and fine print are not
    return true;
  });
  if (!cands.length) return null;
  const maxSize = Math.max(...cands.map((l) => l.size));
  const dist = (l: Line, items: TextItem[]) => {
    if (!items.length) return 1;
    const c = fracCenter(l, page);
    return Math.min(...items.map((it) => {
      const d = fracCenter(it, page);
      return Math.hypot((d.fx - c.fx) * 0.5, d.fy - c.fy);
    }));
  };
  let best: Line | null = null;
  let bestScore = -Infinity;
  for (const l of cands) {
    let score = 3 * (l.size / maxSize);
    const dt = dist(l, titleLabels);
    if (titleLabels.length) score += dt < 0.03 ? 3 : dt < 0.06 ? 1.5 : 0;
    const dp = dist(l, projectLabels);
    if (projectLabels.length && dp < 0.02 && dp < dt) score -= 1.5;
    if (/\b(PLAN|ELEVATION|SECTION|DETAIL|SCHEDULE|NOTES|SHEET|LEGEND|DIAGRAM|ABBREVIATION|SYMBOL|INDEX|COVER|TITLE)S?\b/i.test(l.text)) score += 1.5;
    if (/\b(RENOVATION|PROJECT|CENTER|BUILDING|SCHOOL|COLLEGE|UNIVERSITY|STATE OF|DEPARTMENT|BUREAU|INC\.?|LLC|PLLC|ARCHITECTS?|ENGINEERS?|STREET|ROAD|AVENUE|SUITE)\b/i.test(l.text)) score -= 1.5;
    if (score > bestScore) {
      bestScore = score;
      best = l;
    }
  }
  if (!best) return null;
  // Multi-line titles: join neighbours of the same size stacked right under or over the pick.
  const parts: Line[] = [best];
  const same = (l: Line) => Math.abs(l.size - best!.size) <= best!.size * 0.15;
  let changed = true;
  while (changed) {
    changed = false;
    for (const l of cands) {
      if (parts.includes(l) || !same(l)) continue;
      const top = parts.reduce((a, b) => (a.y + a.h > b.y + b.h ? a : b));
      const bottom = parts.reduce((a, b) => (a.y < b.y ? a : b));
      const overlapX = l.x < Math.max(...parts.map((p) => p.x + p.w)) + l.size && l.x + l.w > Math.min(...parts.map((p) => p.x)) - l.size;
      if (!overlapX) continue;
      const gapBelow = bottom.y - (l.y + l.h);
      const gapAbove = l.y - (top.y + top.h);
      if ((gapBelow >= -1 && gapBelow < 0.9 * l.size) || (gapAbove >= -1 && gapAbove < 0.9 * l.size)) {
        parts.push(l);
        changed = true;
      }
    }
  }
  parts.sort((a, b) => b.y - a.y);
  return normalizeSpaces(parts.map((p) => p.text).join(" "));
}

// ---------- drawing index (sheet list on the cover) ----------

/** Reads "AE101  FIRST FLOOR PLAN & DETAILS" pairs from sheet-list tables. Returns sheet number -> title. */
const INDEX_HEADER_RE = /\b(DRAWING|SHEET)S?\s+(LIST|INDEX)\b|\bINDEX\s+OF\s+(DRAWINGS|SHEETS)\b|\bLIST\s+OF\s+(DRAWINGS|SHEETS)\b|^INDEX$/i;
const DRAWING_WORDS_RE = /\b(PLAN|PLANS|ELEVATIONS?|SECTIONS?|DETAILS?|SCHEDULES?|NOTES|SHEET|LEGENDS?|DIAGRAMS?|SYMBOLS|ABBREVIATIONS|COVER)\b/i;

export function parseDrawingIndex(pages: PageText[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const page of pages) {
    const hasHeader = page.items.some((it) => it.str.length <= 40 && INDEX_HEADER_RE.test(it.str.trim()));
    const pairs: [string, string][] = [];
    const items = page.items.filter((it) => !isVertical(it));
    for (const it of items) {
      const t = normalizeSheetNumber(it.str);
      if (!SHEET_NO_RE.test(t) || !KNOWN_PREFIX_LETTERS.has(t[0]) || NOT_SHEET_RE.test(t)) continue;
      const cy = it.y + it.h / 2;
      let best: TextItem | null = null;
      for (const o of items) {
        if (o === it) continue;
        if (Math.abs(o.y + o.h / 2 - cy) > it.h * 0.45) continue;
        const gap = o.x - (it.x + it.w);
        if (gap < 0 || gap > it.h * 12) continue;
        if (!best || o.x < best.x) best = o;
      }
      if (!best) continue;
      const title = normalizeSpaces(best.str);
      const letters = title.replace(/[^A-Za-z]/g, "");
      if (letters.length < 3 || looksLikeSheetNumber(title) || looksLikeScale(title)) continue;
      pairs.push([t, title]);
    }
    const wordy = pairs.filter(([, t]) => DRAWING_WORDS_RE.test(t)).length;
    const isIndex = (hasHeader && pairs.length >= 3) || (pairs.length >= 8 && wordy >= pairs.length * 0.6);
    if (isIndex) for (const [k, v] of pairs) if (!out.has(sheetKey(k))) out.set(sheetKey(k), v);
  }
  return out;
}

// ---------- discipline ----------

const PREFIX_MAP: [RegExp, Discipline][] = [
  [/^(AD|DM|DEMO|ID?D)$/, "demolition"],
  [/^(I|ID|IN|IA|IF|IP|IE|IL)$/, "interiors"],
  [/^(A|AE|AS|AF|AP|AR|AC|AA|AG|AI|AL|AM|AW|AX|AT|AK)$/, "architectural"],
  [/^(S|SD|SF|SS|SB|ST|SP)$/, "structural"],
  [/^(M|MD|MH|MP|MA|ME|MI|MS|MV|H|HV|HVAC)$/, "mechanical"],
  [/^(E|ED|EL|EP|ES|EA|EF|EI|ET|EY|ESS|T|TA|TC|TN|TY|TD)$/, "electrical"],
  [/^(P|PD|PL|PP|PS|PF|PG)$/, "plumbing"],
  [/^(F|FP|FA|FS|FX|FE|FD|FPD|FAD)$/, "fire_protection"],
  [/^(C|CV|CG|CU|CD|CP|CE|CT|CS|V|VA|VF|B|L|LP|LI|LD|LL)$/, "civil"],
  [/^(G|GI|GN|GA|GC|GR|GS|TS|CO|LS)$/, "general"],
];

export function prefixOf(sheetNumber: string | null): string | null {
  if (!sheetNumber) return null;
  const m = sheetNumber.toUpperCase().match(/^([A-Z]{1,4})/);
  return m ? m[1] : null;
}

export function disciplineFor(sheetNumber: string | null, title: string | null): Discipline {
  const t = (title ?? "").toUpperCase();
  const prefix = prefixOf(sheetNumber);
  let d: Discipline = "other";
  if (prefix) {
    for (const [re, disc] of PREFIX_MAP) {
      if (re.test(prefix)) {
        d = disc;
        break;
      }
    }
  }
  if (/\b(COVER|TITLE SHEET|DRAWING (LIST|INDEX)|SHEET INDEX)\b/.test(t)) return "general";
  if (/\bLIFE SAFETY\b/.test(t)) return "general";
  if ((d === "architectural" || d === "interiors" || d === "other" || d === "general") && /\b(DEMO|DEMOLITION|REMOVALS?)\b/.test(t) && !/\b(CONSTRUCTION|NEW)\b/.test(t)) return "demolition";
  if (d === "civil" && prefix === "LS" && /\bLIFE SAFETY|CODE\b/.test(t)) return "general";
  if (d === "other") {
    if (/\bPLUMBING\b/.test(t)) return "plumbing";
    if (/\b(MECHANICAL|HVAC)\b/.test(t)) return "mechanical";
    if (/\b(ELECTRICAL|LIGHTING|POWER|TELECOM|DATA)\b/.test(t)) return "electrical";
    if (/\bFIRE (PROTECTION|SPRINKLER|ALARM)\b/.test(t)) return "fire_protection";
    if (/\b(STRUCTURAL|FRAMING|FOUNDATION)\b/.test(t)) return "structural";
    if (/\b(SITE|GRADING|UTILITY|UTILITIES|PAVING|EROSION|LANDSCAPE|PLANTING)\b/.test(t)) return "civil";
    if (/\b(FLOOR PLAN|ELEVATIONS?|SECTIONS?|DETAILS?|SCHEDULES?|CEILING|PARTITION|FINISH)\b/.test(t)) return "architectural";
  }
  return d;
}

// ---------- narrative / spec pages ----------

export type NarrativeKind = "addendum" | "rfi" | "spec" | "letter" | "scan" | "other";

export function narrativeKind(page: PageText, text: string): NarrativeKind {
  if (!page.items.length) return "scan";
  const head = text.slice(0, 600);
  if (/\bADDENDUM\s+(NUMBER|NO\.?|#)\s*\d+/i.test(text.slice(0, 250)) || /END OF ADDENDUM|This Addendum forms a part/i.test(text)) return "addendum";
  if (/request\s+for\s+information|\bRFI\b/i.test(head)) return "rfi";
  if (/\bADDENDUM\s+(NUMBER|NO\.?|#)?\s*\d+/i.test(head)) return "addendum";
  if (/\bSECTION\s+\d{2}\s?\d{2}\s?\d{2}\b|\bEND OF SECTION\b|\b\d{6}\s*-\s*\d+\b|\bPART\s+[123]\s*[-–]\s*(GENERAL|PRODUCTS|EXECUTION)\b/i.test(text)) return "spec";
  if (/\b(dear|sincerely|to:|from:|re:)\b/i.test(head)) return "letter";
  return "other";
}

/** Share of lines that read like sentences (many words, mostly lower case). */
function proseShare(lines: Line[]): number {
  if (!lines.length) return 0;
  let prose = 0;
  for (const l of lines) {
    const words = l.text.split(/\s+/).filter((w) => /[A-Za-z]{2,}/.test(w));
    if (words.length >= 6) {
      const letters = l.text.replace(/[^A-Za-z]/g, "");
      const lower = letters.replace(/[^a-z]/g, "").length / Math.max(1, letters.length);
      if (lower > 0.5) prose++;
    }
  }
  return prose / lines.length;
}

// ---------- trade relevance ----------

const TRADE_RE =
  /\b(GWB|GYP(?:SUM)?\.?(?:\s*BD\.?|\s*BOARD)?|DRYWALL|PARTITIONS?|(?:MTL\.?|METAL|WOOD)\s+STUDS?|STUDS?|FURRING|SHAFT\s*WALL|PAINT(?:ED|ING)?|PRIMER|CEILINGS?|SOFFITS?|BULKHEADS?|ACOUSTICAL|FINISH(?:ES)?|LEVEL\s+[45]|WALL\s+TYPES?|CMU)\b/gi;

export function tradeHits(text: string): number {
  return (text.match(TRADE_RE) ?? []).length;
}

const DISC_NAME: Record<Discipline, string> = {
  general: "General",
  civil: "Civil or site",
  architectural: "Architectural",
  interiors: "Interiors",
  structural: "Structural",
  mechanical: "Mechanical",
  electrical: "Electrical",
  plumbing: "Plumbing",
  fire_protection: "Fire protection",
  demolition: "Demolition",
  narrative: "Text",
  other: "Unknown",
};

export function relevanceFor(discipline: Discipline, title: string | null, hits: number): { relevant: boolean; reason: string } {
  const t = (title ?? "").toUpperCase();
  switch (discipline) {
    case "narrative":
      return { relevant: false, reason: "Text page (addendum, RFI log or spec section), not a drawing." };
    case "general":
      if (/LIFE SAFETY|CODE (PLAN|ANALYSIS)|RATED|EGRESS/.test(t))
        return { relevant: true, reason: "Life safety or code plan: shows fire-rated walls, which set the drywall assemblies." };
      return { relevant: false, reason: "General information sheet (cover, symbols, code notes); nothing to measure for drywall or paint." };
    case "architectural":
      if (/\bROOF PLAN\b/.test(t) && !/FLOOR/.test(t)) return { relevant: false, reason: "Roof plan; no interior drywall or paint scope." };
      if (/\bSITE (PLAN|DETAILS?)\b/.test(t)) return { relevant: false, reason: "Site sheet; no drywall or paint scope." };
      if (/DOOR|WINDOW|FRAME/.test(t) && /SCHEDULE/.test(t)) return { relevant: true, reason: "Door and frame schedule sets paint counts for doors and frames." };
      if (/PARTITION|WALL TYPE|LEGEND/.test(t)) return { relevant: true, reason: "Partition types define the drywall assemblies to price." };
      if (/CODE|RATING/.test(t)) return { relevant: true, reason: "Code plan shows fire-rated walls, which set the drywall assemblies." };
      if (/REFLECTED|CEILING/.test(t)) return { relevant: true, reason: "Ceiling plan shows drywall ceilings, soffits and heights." };
      if (/INTERIOR ELEVATION/.test(t)) return { relevant: true, reason: "Interior elevations show wall finishes and heights." };
      if (/EXTERIOR ELEVATION|BUILDING ELEVATION/.test(t)) return { relevant: true, reason: "Elevations can carry exterior paint and soffit scope." };
      if (/\bPLAN\b/.test(t)) return { relevant: true, reason: "Floor plan shows the walls, doors and rooms to measure." };
      if (/DETAIL|SECTION/.test(t)) return { relevant: true, reason: "Details and sections show wall assemblies, heights and finishes." };
      return { relevant: true, reason: "Architectural sheet; may carry wall, ceiling or finish scope." };
    case "interiors":
      return { relevant: true, reason: "Interior finish sheet: wall finishes and paint." };
    case "demolition":
      return { relevant: true, reason: "Removals plan shows walls and openings being removed or infilled, which sets patch, repair and paint scope." };
    case "other":
      if (hits >= 6) return { relevant: true, reason: `Mentions drywall, ceilings or paint ${hits} times; a person should confirm.` };
      return { relevant: false, reason: "Could not tell the trade from the sheet number or title; a person should check." };
    default:
      return { relevant: false, reason: `${DISC_NAME[discipline]} sheet; drywall and paint are not shown here.` };
  }
}

// ---------- page and set analysis ----------

export type PageAnalysis = {
  pageIndex: number;
  widthIn: number;
  heightIn: number;
  isNarrative: boolean;
  narrativeKind: NarrativeKind | null;
  sheetNumber: SheetNumberPick | null;
  title: string | null;
  titleSource: "titleblock" | "index" | null;
  revision: RevisionPick;
  scales: ScalePick;
  discipline: Discipline;
  hits: number;
  relevant: boolean;
  reason: string;
  titleBlock: TitleBlock;
  /** Heuristic confidence that this entry is right without a person looking at it. */
  confidence: "high" | "medium" | "low";
};

export function analyzeSet(pages: PageText[]): PageAnalysis[] {
  const tbs = pages.map(detectTitleBlock);
  const boiler = boilerplateLines(pages, tbs);
  const index = parseDrawingIndex(pages);
  return pages.map((p, i) => analyzePage(p, { titleBlock: tbs[i], boilerplate: boiler, index }));
}

export function analyzePage(
  page: PageText,
  ctx: { titleBlock?: TitleBlock; boilerplate?: Set<string>; index?: Map<string, string> } = {},
): PageAnalysis {
  const tb = ctx.titleBlock ?? detectTitleBlock(page);
  const widthIn = page.width / 72;
  const heightIn = page.height / 72;
  const lines = pageLines(page, { maxGap: 3 });
  const text = lines.map((l) => l.text).join("\n");
  const hits = tradeHits(text);
  const big = Math.max(widthIn, heightIn) >= 18;
  let sheetNo = tb.layout === "unknown" && !big ? null : findSheetNumber(page, tb);
  const prose = proseShare(lines.filter((l) => !l.vertical));
  const nk = narrativeKind(page, text);
  // A page is narrative when it has no confident title block sheet number and reads like a document.
  let isNarrative = false;
  if (!page.items.length) isNarrative = !big;
  else if (!sheetNo || sheetNo.confidence === "low") isNarrative = !big || prose > 0.25 || nk === "addendum" || nk === "spec" || nk === "rfi";
  else if (!big && tb.layout === "unknown") isNarrative = true;
  if (isNarrative) sheetNo = null;

  let title: string | null = null;
  let titleSource: PageAnalysis["titleSource"] = null;
  if (!isNarrative) {
    title = findTitle(page, tb, sheetNo, ctx.boilerplate);
    if (title) titleSource = "titleblock";
    const fromIndex = sheetNo ? ctx.index?.get(sheetKey(sheetNo.value)) : undefined;
    if (fromIndex && (!title || title.length < 4)) {
      title = fromIndex;
      titleSource = "index";
    }
  }
  const revision: RevisionPick = isNarrative ? { revision: "0", date: null, description: null, rows: [], rowsBox: null } : findRevision(page, tb);
  // The revision table belongs to the title block even when its rows sit above the REV / DESCRIPTION header.
  if (revision.rowsBox && tb.layout !== "unknown") tb.region = padFrac(unionFrac(tb.region, revision.rowsBox), 0.004, 0.004);
  const scales = isNarrative ? { titleBlockScale: null, mainScale: null, views: [] } : findScales(page, tb);
  const discipline: Discipline = isNarrative ? "narrative" : disciplineFor(sheetNo?.value ?? null, title);
  const rel = relevanceFor(discipline, title, hits);
  let confidence: PageAnalysis["confidence"] = "low";
  if (isNarrative) confidence = page.items.length ? "high" : "medium";
  else if (sheetNo?.confidence === "high" && title) confidence = "high";
  else if (sheetNo) confidence = "medium";
  return {
    pageIndex: page.pageIndex,
    widthIn: Math.round(widthIn * 10) / 10,
    heightIn: Math.round(heightIn * 10) / 10,
    isNarrative,
    narrativeKind: isNarrative ? nk : null,
    sheetNumber: sheetNo,
    title,
    titleSource,
    revision,
    scales,
    discipline,
    hits,
    relevant: rel.relevant,
    reason: !page.items.length && !big ? "Scanned page with no text layer (for example a sign-in sheet); not a drawing." : rel.reason,
    titleBlock: tb,
    confidence,
  };
}

export function toSheetIndexEntry(a: PageAnalysis): SheetIndexEntry {
  return {
    pageIndex: a.pageIndex,
    sheetNumber: a.sheetNumber?.value ?? null,
    title: a.title,
    revision: a.revision.revision,
    revisionDate: a.revision.date,
    discipline: a.discipline,
    tradeRelevant: a.relevant,
    relevanceReason: a.reason,
    scaleText: a.scales.mainScale ?? a.scales.titleBlockScale,
    isNarrative: a.isNarrative,
  };
}

/** Sheet index from heuristics only (no AI). Always returns one entry per page. */
export function heuristicSheetIndex(pages: PageText[]): SheetIndexEntry[] {
  return analyzeSet(pages).map(toSheetIndexEntry);
}

// ---------- compact text for AI prompts ----------

/** Title block text of one page as short lines, for the model. */
export function titleBlockText(page: PageText, a: PageAnalysis, maxChars = 700): string {
  const region = a.titleBlock.layout === "unknown" ? { x0: 0.6, y0: 0.6, x1: 1, y1: 1 } : padFrac(a.titleBlock.region, 0.01, 0.04);
  const lines = pageLines(page, { region, maxGap: 18 }).filter((l) => !l.vertical && l.text.length > 1);
  let out = "";
  for (const l of lines) {
    const s = l.text.slice(0, 90);
    if (out.length + s.length + 3 > maxChars) break;
    out += (out ? " | " : "") + s;
  }
  return out;
}

/** Large view titles on the drawing (FIRST FLOOR PLAN, WALL TYPES, ...), outside the title block. */
export function viewTitles(page: PageText, a: PageAnalysis, max = 12): string[] {
  const lines = pageLines(page, { maxGap: 3 }).filter((l) => !l.vertical && !inFrac(l, page, a.titleBlock.strip));
  if (!lines.length) return [];
  const sizes = lines.map((l) => l.size).sort((x, y) => x - y);
  const med = sizes[Math.floor(sizes.length / 2)];
  const out: string[] = [];
  for (const l of lines.filter((l) => l.size >= med * 1.4).sort((x, y) => y.size - x.size)) {
    const t = l.text.replace(/^[A-Z]{0,2}\d{1,2}[A-Z]?\s+/, "");
    const letters = t.replace(/[^A-Za-z]/g, "");
    if (letters.length < 5 || letters.replace(/[^A-Z]/g, "").length / letters.length < 0.7) continue;
    if (!out.includes(t)) out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

/** Lines that mention drywall, ceilings, partitions or paint, for the model. */
export function tradeLines(page: PageText, max = 12, maxChars = 900): string[] {
  const out: string[] = [];
  let total = 0;
  for (const l of pageLines(page, { maxGap: 3 })) {
    if (l.vertical || l.text.length < 6) continue;
    TRADE_RE.lastIndex = 0;
    if (!TRADE_RE.test(l.text)) continue;
    const s = l.text.slice(0, 120);
    if (total + s.length > maxChars) break;
    out.push(s);
    total += s.length;
    if (out.length >= max) break;
  }
  return out;
}

/** Title block region of a page in image fractions (origin top-left), for labelling diff boxes. */
export function titleBlockRegion(page: PageText): FracBox {
  return detectTitleBlock(page).region;
}
