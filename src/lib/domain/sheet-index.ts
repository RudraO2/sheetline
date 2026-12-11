// Text-layer helpers and the no-AI fallback for the sheet index and the addendum narrative. Owner: Data.
// Used when the AI call fails or times out, so a plan set always gets an index and the flow keeps moving.
// Pure functions: PageText in, plain data out. Coordinates are PDF points, origin bottom-left (see types.ts).
import type { AddendumParse, PageText, SheetIndexEntry } from "../types";
import { normalizeSheetNumber } from "./jobs";

type Item = PageText["items"][number];

const r1 = (n: number) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : 0);

/** Round coordinates to 0.1 pt and drop empty strings. Keeps stored page_text small. */
export function compactPageText(p: PageText, maxItems = 40_000): PageText {
  const items: Item[] = [];
  for (const it of p.items) {
    if (typeof it.str !== "string" || !it.str.trim()) continue;
    items.push({ str: it.str, x: r1(it.x), y: r1(it.y), w: r1(it.w), h: r1(it.h) });
    if (items.length >= maxItems) break;
  }
  return { pageIndex: p.pageIndex, width: r1(p.width), height: r1(p.height), items };
}

/** Text lines of a page, top to bottom, items joined left to right. */
export function pageLines(p: PageText, tolerance = 3): string[] {
  const rows = [...p.items].filter((i) => i.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: string[] = [];
  let cur: Item[] = [];
  const flush = () => {
    if (cur.length) lines.push(cur.sort((a, b) => a.x - b.x).map((c) => c.str.trim()).join(" ").replace(/\s+/g, " ").trim());
    cur = [];
  };
  for (const it of rows) {
    if (cur.length && Math.abs(it.y - cur[0].y) > tolerance) flush();
    cur.push(it);
  }
  flush();
  return lines.filter(Boolean);
}

export const pageText = (p: PageText) => pageLines(p).join("\n");

/** Sheet number shapes: GI001, AE101, A-101, A1.01, S-201A, FP101, M0.1 */
export const SHEET_NO_RE = /^[A-Z]{1,3}[-.]?\d{1,4}(?:[.-]\d{1,3})?[A-Z]?$/;
const SHEET_NO_IN_TEXT = /\b([A-Z]{1,3}[-.]?\d{1,4}(?:\.\d{1,3})?[A-Z]?)\b/g;

const DISCIPLINE_PREFIX: [RegExp, SheetIndexEntry["discipline"]][] = [
  [/^AD/, "demolition"],
  [/^D/, "demolition"],
  [/^(ID|I)/, "interiors"],
  [/^A/, "architectural"],
  [/^FP|^FA|^F/, "fire_protection"],
  [/^S/, "structural"],
  [/^(M|H)/, "mechanical"],
  [/^(E|T)/, "electrical"],
  [/^P/, "plumbing"],
  [/^(C|L|V)/, "civil"],
  [/^G/, "general"],
];

export function disciplineFromSheetNumber(no: string | null): SheetIndexEntry["discipline"] {
  if (!no) return "other";
  const n = no.toUpperCase();
  for (const [re, d] of DISCIPLINE_PREFIX) if (re.test(n)) return d;
  return "other";
}

const RELEVANCE: Partial<Record<SheetIndexEntry["discipline"], [boolean, string]>> = {
  architectural: [true, "Architectural sheet: walls, partitions, ceilings and finishes are drawn here."],
  interiors: [true, "Interiors sheet: partitions, ceilings and finishes."],
  demolition: [false, "Removals plan: shows what is taken out, not new drywall or paint."],
  structural: [false, "Structural sheet: no drywall or paint work."],
  mechanical: [false, "Mechanical sheet: no drywall or paint work."],
  electrical: [false, "Electrical sheet: no drywall or paint work."],
  plumbing: [false, "Plumbing sheet: no drywall or paint work."],
  fire_protection: [false, "Fire protection sheet: no drywall or paint work."],
  civil: [false, "Civil or site sheet: no drywall or paint work."],
  general: [false, "General sheet (cover, symbols, code notes): nothing to measure."],
  narrative: [false, "Addendum text, specification or letter page: not a drawing."],
  other: [false, "Sheet type not recognised: not taken off unless you include it."],
};

/** A page sized like a letter, legal or tabloid document rather than a drawing sheet. */
export function isDocumentSized(p: PageText) {
  const long = Math.max(p.width, p.height);
  return long > 0 && long <= 1300;
}

function largest(items: Item[]) {
  return [...items].sort((a, b) => b.h - a.h || b.x - a.x)[0];
}

/** Title block reading: sheet number, title, revision, date and scale from the bottom-right of the sheet. */
export function readTitleBlock(p: PageText) {
  const W = p.width || 1;
  const H = p.height || 1;
  const inCorner = p.items.filter((i) => i.x >= 0.72 * W && i.y <= 0.16 * H);
  const inStrip = p.items.filter((i) => i.x >= 0.78 * W && i.y <= 0.45 * H);

  const numberCandidates = inCorner.filter((i) => SHEET_NO_RE.test(i.str.trim()));
  const numberItem = largest(numberCandidates) ?? largest(inStrip.filter((i) => SHEET_NO_RE.test(i.str.trim())));
  const sheetNumber = numberItem ? numberItem.str.trim() : null;

  // Title: larger text close to a "SHEET TITLE" / "TITLE" label.
  let title: string | null = null;
  const label = inStrip.find((i) => /^(SHEET\s+)?TITLE:?$/i.test(i.str.trim()) || /SHEET TITLE/i.test(i.str));
  if (label) {
    const near = inStrip.filter(
      (i) =>
        i !== label &&
        i !== numberItem &&
        i.x >= label.x - 0.01 * W &&
        i.h > label.h * 1.3 &&
        Math.abs(i.y - label.y) <= 0.035 * H &&
        !SHEET_NO_RE.test(i.str.trim()) &&
        /[A-Z]{3,}/i.test(i.str),
    );
    const maxH = Math.max(0, ...near.map((i) => i.h));
    const titleItems = near.filter((i) => i.h >= 0.9 * maxH);
    if (titleItems.length) {
      title = titleItems
        .sort((a, b) => b.y - a.y || a.x - b.x)
        .map((i) => i.str.trim())
        .join(" ")
        .replace(/\s+/g, " ")
        .slice(0, 120);
    }
  }

  // Revision: highest number in the column under a "REV" header, with the date on its row.
  let revision = "0";
  let revisionDate: string | null = null;
  const revHeader = inStrip.find((i) => /^REV\.?$|^REVISION$|^NO\.?$/i.test(i.str.trim()));
  if (revHeader) {
    const rows = inStrip.filter(
      (i) => /^\d{1,2}$/.test(i.str.trim()) && Math.abs(i.x - revHeader.x) <= 0.02 * W && i.y > revHeader.y && i.y - revHeader.y <= 0.15 * H,
    );
    const top = rows.sort((a, b) => Number(b.str) - Number(a.str))[0];
    if (top) {
      revision = String(Number(top.str.trim()));
      const date = inStrip.find((i) => Math.abs(i.y - top.y) <= 3 && /\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/.test(i.str));
      revisionDate = date ? date.str.trim() : null;
    }
  }

  return { sheetNumber, title, revision, revisionDate, scaleText: readScale(p, inStrip) };
}

const SCALE_RE = /(\d+(?:\/\d+)?"\s*=\s*\d+'\s*-?\s*\d+"|\d+"\s*=\s*\d+'(?:\s*-?\s*\d+")?|^1\s*:\s*\d{1,4}$)/;

function readScale(p: PageText, strip: Item[]): string | null {
  const label = strip.find((i) => /^SCALE:?$/i.test(i.str.trim()));
  let tb: string | null = null;
  if (label) {
    const value = strip
      .filter((i) => i !== label && Math.abs(i.y - label.y) <= 6 && i.x > label.x)
      .sort((a, b) => a.x - b.x)[0];
    tb = value ? value.str.trim() : null;
  }
  if (tb && SCALE_RE.test(tb)) return tb.match(SCALE_RE)![1];
  // "As indicated": use the most common scale note on the sheet.
  const counts = new Map<string, number>();
  for (const i of p.items) {
    const m = i.str.match(SCALE_RE);
    if (m) counts.set(m[1].replace(/\s+/g, " "), (counts.get(m[1]) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : tb;
}

/** No-AI sheet index for a set. One entry per page. */
export function fallbackSheetIndex(pages: PageText[], opts: { setKind: "base" | "addendum" }): SheetIndexEntry[] {
  return pages.map((p) => {
    const tb = readTitleBlock(p);
    const docPage = isDocumentSized(p);
    const narrative = docPage || !tb.sheetNumber;
    const discipline: SheetIndexEntry["discipline"] = narrative ? "narrative" : disciplineFromSheetNumber(tb.sheetNumber);
    const [relevant, reason] = RELEVANCE[discipline] ?? [false, "Not a drywall or paint sheet."];
    const firstLine = pageLines(p)[0] ?? null;
    return {
      pageIndex: p.pageIndex,
      sheetNumber: narrative ? null : tb.sheetNumber,
      title: narrative ? (firstLine ? firstLine.slice(0, 120) : null) : tb.title,
      revision: narrative ? "0" : tb.revision,
      revisionDate: narrative ? null : tb.revisionDate,
      discipline,
      tradeRelevant: !narrative && relevant,
      relevanceReason:
        narrative && opts.setKind === "addendum"
          ? "Addendum text page: not a drawing."
          : narrative && !p.items.length
            ? "Blank page or a scan with no text layer."
            : reason,
      scaleText: narrative ? null : tb.scaleText,
      isNarrative: narrative,
    };
  });
}

/** Make an AI index safe to use: one entry per page, in page order, with sane fields. Missing pages use the fallback. */
export function normalizeIndex(entries: SheetIndexEntry[] | null | undefined, pages: PageText[], fallback: SheetIndexEntry[]): SheetIndexEntry[] {
  const byPage = new Map<number, SheetIndexEntry>();
  for (const e of entries ?? []) {
    if (!e || typeof e.pageIndex !== "number" || byPage.has(e.pageIndex)) continue;
    byPage.set(e.pageIndex, e);
  }
  return pages.map((p, i) => {
    const e = byPage.get(p.pageIndex);
    const f = fallback[i];
    if (!e) return f;
    const sheetNumber = typeof e.sheetNumber === "string" && e.sheetNumber.trim() ? e.sheetNumber.trim().toUpperCase().slice(0, 24) : null;
    return {
      pageIndex: p.pageIndex,
      sheetNumber,
      title: typeof e.title === "string" && e.title.trim() ? e.title.trim().slice(0, 200) : null,
      revision: typeof e.revision === "string" && e.revision.trim() ? e.revision.trim().slice(0, 12) : "0",
      revisionDate: typeof e.revisionDate === "string" && e.revisionDate.trim() ? e.revisionDate.trim().slice(0, 40) : null,
      discipline: e.discipline ?? f.discipline,
      tradeRelevant: Boolean(e.tradeRelevant) && !e.isNarrative,
      relevanceReason: typeof e.relevanceReason === "string" && e.relevanceReason.trim() ? e.relevanceReason.trim().slice(0, 300) : f.relevanceReason,
      scaleText: typeof e.scaleText === "string" && e.scaleText.trim() ? e.scaleText.trim().slice(0, 60) : f.scaleText,
      isNarrative: Boolean(e.isNarrative),
    };
  });
}

/** Numbered items of an addendum narrative: "3. Sheet AE101 ... a. Clarified ..." -> one string per item. */
function narrativeItems(lines: string[]) {
  const items: string[] = [];
  let cur: string | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^\d{1,3}[.)]\s+/.test(line)) {
      if (cur) items.push(cur);
      cur = line.replace(/^\d{1,3}[.)]\s+/, "");
    } else if (cur !== null) {
      if (/^(END OF ADDENDUM|Page \d+ of \d+|[A-Z ]{6,}:)$/.test(line)) {
        items.push(cur);
        cur = null;
      } else cur += " " + line;
    }
  }
  if (cur) items.push(cur);
  return items.map((s) => s.replace(/\s+/g, " ").trim());
}

/** No-AI addendum reading: addendum number, date, replaced / added / deleted sheets with the architect's words. */
export function fallbackAddendumParse(pages: PageText[], index: SheetIndexEntry[]): AddendumParse {
  const narrativePages = pages.filter((p) => index.find((e) => e.pageIndex === p.pageIndex)?.isNarrative ?? isDocumentSized(p));
  // Read the addendum letter only (up to "END OF ADDENDUM"), not the attached spec sections.
  const letter: string[] = [];
  for (const p of (narrativePages.length ? narrativePages : pages).slice(0, 6)) {
    const pl = pageLines(p);
    letter.push(...pl);
    if (pl.some((l) => /END OF ADDENDUM/i.test(l))) break;
  }
  const lines = letter;
  const text = lines.join("\n");

  const numMatch = text.match(/ADDENDUM\s+(?:NUMBER|NO\.?|#)?\s*0*(\d{1,3})/i);
  const dateMatch = text.match(/Date:?\s*(\d{1,2}\/\d{1,2}\/\d{2,4}|[A-Z][a-z]+ \d{1,2}, \d{4})/);
  const replaced: AddendumParse["replaced"] = [];
  const added: AddendumParse["added"] = [];
  const deleted: AddendumParse["deleted"] = [];
  const otherChanges: string[] = [];
  const seen = new Set<string>();

  for (const item of narrativeItems(lines)) {
    const refs = /\b(sheets?|drawings?|dwg\.?)\b/i.test(item) ? [...item.matchAll(SHEET_NO_IN_TEXT)].map((m) => m[1]) : [];
    const sheetRefs = refs.filter((r) => SHEET_NO_RE.test(r) && !/^\d/.test(r));
    if (sheetRefs.length) {
      const replace = /\breplace|\brevis|\breissue|\bre-issue|\bsupersede|\bmodif/i.test(item);
      const add = /\badd(ed)?\b|\bnew sheet\b/i.test(item) && !replace;
      const del = /\bdelete\b/i.test(item) && !replace && !add;
      for (const ref of sheetRefs) {
        const key = normalizeSheetNumber(ref);
        if (seen.has(key)) continue;
        seen.add(key);
        const entry = { sheetNumber: ref.toUpperCase(), quote: item.slice(0, 600) };
        if (add) added.push(entry);
        else if (del) deleted.push(entry);
        else replaced.push(entry);
      }
    } else if (/\bsection\b|\bspecification|\bbid date|\bbid opening|\bextend/i.test(item)) {
      otherChanges.push(item.slice(0, 300));
    }
  }

  // Drawing pages inside the addendum that the narrative did not list still count as replaced sheets.
  for (const e of index) {
    if (e.isNarrative || !e.sheetNumber) continue;
    const key = normalizeSheetNumber(e.sheetNumber);
    if (seen.has(key)) continue;
    seen.add(key);
    replaced.push({ sheetNumber: e.sheetNumber, quote: "" });
  }

  const specOnly = replaced.length === 0 && added.length === 0 && deleted.length === 0;
  const n = numMatch ? Number(numMatch[1]) : null;
  const name = n ? `Addendum ${n}` : "This addendum";
  const listed = replaced.map((r) => r.sheetNumber);
  const summary = specOnly
    ? `${name} changes specifications and bid terms only. No drawing sheets were replaced.`
    : `${name} replaces ${listed.length} ${listed.length === 1 ? "sheet" : "sheets"}${listed.length ? `: ${listed.join(", ")}` : ""}.` +
      (added.length ? ` It adds ${added.map((a) => a.sheetNumber).join(", ")}.` : "") +
      (deleted.length ? ` It deletes ${deleted.map((a) => a.sheetNumber).join(", ")}.` : "");

  return {
    addendumNumber: n,
    issuedDate: dateMatch ? dateMatch[1] : null,
    replaced,
    added,
    deleted,
    specOnly,
    otherChanges,
    summary,
  };
}

/** Plain description of a pixel diff when the AI summary is not available. */
export function describeChange(input: { boxes: { w: number; h: number }[]; ratio: number; visiblyChanged: boolean }) {
  if (!input.visiblyChanged || !input.boxes.length) return "No visible change between the old and the new sheet.";
  const pct = input.ratio * 100;
  const share = pct < 0.1 ? "less than 0.1%" : `${pct.toFixed(pct < 1 ? 1 : 0)}%`;
  return `${input.boxes.length} changed ${input.boxes.length === 1 ? "area" : "areas"}, about ${share} of the sheet.`;
}
