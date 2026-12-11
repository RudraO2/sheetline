// Addendum narrative parsing without AI. Pure (browser + Node).
//
// Reads the addendum letter (the page that says "ADDENDUM NUMBER 02 ... END OF ADDENDUM"), splits it into numbered
// items, and classifies each item that names a drawing sheet: DELETE and REPLACE -> replaced, ADD -> added,
// DELETE / VOID -> deleted. Quotes are the architect's own words, copied from the text layer.
// RFI logs and spec sections in the same PDF are NOT read for sheet changes (RFI answers say "See Addendum #01 -
// Sheet AE101 ..." many times, which is not a replacement). Spec pages are read only for moved dates (bid date).
import type { AddendumParse, PageText, SheetIndexEntry } from "../types";
import { normalizeSpaces, pageLines, toIsoDate, type Line } from "./lines";
import { narrativeKind, sheetKey } from "./titleblock";

const SHEET_TOKEN = String.raw`[A-Z]{1,3}[-.]?\d{1,4}(?:[.-]\d{1,3})?[A-Z]?`;
const SHEET_REF_RE = new RegExp(String.raw`\b(?:Sheets?|Drawings?|Dwgs?\.?)\s*(?:No\.?\s*)?(${SHEET_TOKEN}(?:\s*(?:,|and|&)\s*${SHEET_TOKEN})*)`, "gi");
const BARE_SHEET_RE = new RegExp(String.raw`\b(${SHEET_TOKEN})\b`, "g");

const REPLACE_RE = /\b(delete|remove)\s*(and|&)\s*replace\b|\breplace(d|ment)?\b|\bre-?issued?\b|\bsupersede[sd]?\b|\bsubstitute\b|\brevised\s+(sheet|drawing)\b|\bupdated\s+(sheet|drawing)\b/i;
const ADD_RE = /\badd(ed|ition|itional)?\b|\bnew\s+(sheet|drawing)\b|\binsert\b/i;
const DELETE_RE = /\b(delete[ds]?|void(ed)?|omit(ted)?|remove[ds]?)\b/i;

const SECTION_HEADER_RE = /^(clarifications?|drawing changes?|changes to (the )?drawings|specification changes?|changes to (the )?specifications|project manual( changes)?|bidding requirements|general( items)?|drawings?|specifications?|attachments?)\s*:?$/i;

export type AddendumItem = {
  number: string | null;
  section: string | null;
  main: string; // the item's own sentence(s)
  subs: string[]; // a., b., c. sub-items
};

export type AddendumHeuristics = AddendumParse & {
  letterPages: number[];
  items: AddendumItem[];
  attachedSheets: { sheetNumber: string; pageIndex: number; revision: string }[];
  movedDates: { what: string; from: string; to: string; time: string | null }[];
  specSections: { section: string; title: string | null; action: "replaced" | "added" | "deleted" | "revised"; quote: string }[];
  warnings: string[];
};

function letterLines(page: PageText): Line[] {
  return pageLines(page, { maxGap: 7 }).filter((l) => !l.vertical);
}

/** Splits letter lines into numbered items with a., b. sub-items. */
export function splitItems(lines: Line[]): AddendumItem[] {
  const items: AddendumItem[] = [];
  let section: string | null = null;
  let cur: AddendumItem | null = null;
  let inSubs = false;
  for (const l of lines) {
    const t = normalizeSpaces(l.text);
    if (!t) continue;
    if (/^END OF ADDENDUM/i.test(t)) break;
    if (SECTION_HEADER_RE.test(t)) {
      section = t.replace(/:$/, "").toUpperCase();
      cur = null;
      continue;
    }
    const num = t.match(/^(\d{1,3})[.)]\s+(.*)$/);
    const sub = t.match(/^([a-z])[.)]\s*(.*)$/);
    if (num) {
      cur = { number: num[1], section, main: num[2], subs: [] };
      items.push(cur);
      inSubs = false;
    } else if (sub && cur) {
      cur.subs.push(`${sub[1]}. ${sub[2]}`.trim());
      inSubs = true;
    } else if (cur) {
      // Continuation of the previous line.
      if (inSubs && cur.subs.length) cur.subs[cur.subs.length - 1] += " " + t;
      else cur.main += " " + t;
    }
  }
  return items;
}

function sheetsIn(text: string, inDrawingSection: boolean): string[] {
  const out: string[] = [];
  SHEET_REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SHEET_REF_RE.exec(text))) {
    for (const tok of m[1].split(/\s*(?:,|and|&)\s*/i)) {
      const t = tok.trim().toUpperCase();
      if (t && new RegExp(`^${SHEET_TOKEN}$`).test(t) && !out.includes(t)) out.push(t);
    }
  }
  if (!out.length && inDrawingSection) {
    // Only the first clause: "AE101, First Floor Plan, DELETE and REPLACE".
    const head = text.split(/[.;]/)[0];
    BARE_SHEET_RE.lastIndex = 0;
    while ((m = BARE_SHEET_RE.exec(head))) {
      const t = m[1].toUpperCase();
      if (/^[A-Z]{1,3}[-.]?\d{2,4}/.test(t) && !out.includes(t)) out.push(t);
    }
  }
  return out;
}

function quoteOf(item: AddendumItem): string {
  const q = [item.main.trim(), ...item.subs].join(" ");
  return q.length > 420 ? q.slice(0, 417).trimEnd() + "..." : q;
}

// ---------- moved dates (bid date) ----------

const MONTH = String.raw`(January|February|March|April|May|June|July|August|September|October|November|December)`;
const MONTH_NUM: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const TIME_RE = /\b(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?))/i;

function cleanLabel(what: string): string {
  return what.replace(/\bon or about\b/i, "").replace(/[-–:,]+\s*$/, "").replace(/\s+/g, " ").trim() || "Date";
}

function fmtDate(month: string, day: number, year: number): string {
  const m = MONTH_NUM[month.toLowerCase()];
  const wd = WEEKDAYS[new Date(Date.UTC(year, m - 1, day)).getUTCDay()];
  const name = month[0].toUpperCase() + month.slice(1).toLowerCase();
  return `${wd}, ${name} ${day}, ${year}`;
}

/**
 * Schedule rows where the old date is struck through and the new one typed after it. The strike line is graphics,
 * so the text layer reads "Bids Due Thursday August 6 13, 2026 - 2:00pm" (old 6, new 13), or
 * "Substantial Completion Monday, November 30 December 7, 2026".
 */
export function findMovedDates(lines: string[]): AddendumHeuristics["movedDates"] {
  const out: AddendumHeuristics["movedDates"] = [];
  const twoDays = new RegExp(String.raw`^(.*?)\s*(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s*)?${MONTH}\s+(\d{1,2})\s+(\d{1,2})\s*,\s*(\d{4})(.*)$`, "i");
  const twoMonths = new RegExp(String.raw`^(.*?)\s*(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s*)?${MONTH}\s+(\d{1,2})\s+${MONTH}\s+(\d{1,2})\s*,\s*(\d{4})(.*)$`, "i");
  const fromTo = new RegExp(String.raw`^(.*?)\b(?:from|was)\s+(?:\w+day,?\s*)?${MONTH}\s+(\d{1,2}),?\s*(\d{4})?\s+(?:to|is now|will be)\s+(?:\w+day,?\s*)?${MONTH}\s+(\d{1,2}),?\s*(\d{4})(.*)$`, "i");
  for (const raw of lines) {
    const t = normalizeSpaces(raw);
    let m = t.match(twoDays);
    if (m) {
      const [, what, month, d1, d2, year, rest] = m;
      if (+d1 !== +d2 && +d1 <= 31 && +d2 <= 31) {
        const label = cleanLabel(what);
        out.push({ what: label, from: fmtDate(month, +d1, +year), to: fmtDate(month, +d2, +year), time: rest.match(TIME_RE)?.[1] ?? null });
      }
      continue;
    }
    m = t.match(twoMonths);
    if (m) {
      const [, what, m1, d1, m2, d2, year, rest] = m;
      const label = cleanLabel(what);
      out.push({ what: label, from: fmtDate(m1, +d1, +year), to: fmtDate(m2, +d2, +year), time: rest.match(TIME_RE)?.[1] ?? null });
      continue;
    }
    m = t.match(fromTo);
    if (m && /\bbid/i.test(t)) {
      const [, what, m1, d1, y1, m2, d2, y2, rest] = m;
      const year2 = +y2;
      out.push({ what: what.trim() || "Bid date", from: fmtDate(m1, +d1, y1 ? +y1 : year2), to: fmtDate(m2, +d2, year2), time: rest.match(TIME_RE)?.[1] ?? null });
    }
  }
  return out;
}

// ---------- main ----------

export function parseAddendumHeuristic(pages: PageText[], index: SheetIndexEntry[]): AddendumHeuristics {
  const warnings: string[] = [];
  const byPage = new Map(index.map((e) => [e.pageIndex, e]));
  const kinds = pages.map((p) => {
    const e = byPage.get(p.pageIndex);
    if (e && !e.isNarrative) return null;
    return narrativeKind(p, letterLines(p).map((l) => l.text).join("\n"));
  });
  let letterIdx = pages.map((p, i) => (kinds[i] === "addendum" ? i : -1)).filter((i) => i >= 0);
  if (!letterIdx.length) {
    letterIdx = pages
      .map((p, i) => (kinds[i] && kinds[i] !== "rfi" && kinds[i] !== "spec" && /addendum/i.test(p.items.map((it) => it.str).join(" ")) ? i : -1))
      .filter((i) => i >= 0)
      .slice(0, 1);
  }
  if (!letterIdx.length) {
    const first = pages.findIndex((p, i) => kinds[i] && kinds[i] !== "scan");
    if (first >= 0) letterIdx = [first];
    warnings.push("No page reads like an addendum letter; used the first text page.");
  }
  const letterText: string[] = [];
  for (const i of letterIdx) letterText.push(...letterLines(pages[i]).map((l) => normalizeSpaces(l.text)));
  const full = letterText.join("\n");

  const numMatch = full.match(/\bADDENDUM\s+(?:NUMBER|NO\.?|#)\s*0*(\d{1,3})\b/i) ?? full.match(/\bADDENDUM\s+0*(\d{1,3})\b/i);
  const addendumNumber = numMatch ? parseInt(numMatch[1], 10) : null;
  const dateMatch = full.match(/\bDate\s*:\s*([^\n]{6,30})/i);
  const issuedDate = toIsoDate(dateMatch?.[1] ?? null);

  const items = letterIdx.flatMap((i) => splitItems(letterLines(pages[i])));
  const replaced: AddendumParse["replaced"] = [];
  const added: AddendumParse["added"] = [];
  const deleted: AddendumParse["deleted"] = [];
  const otherChanges: string[] = [];
  const specSections: AddendumHeuristics["specSections"] = [];
  const seen = new Set<string>();

  for (const it of items) {
    const inDrawings = /DRAWING/i.test(it.section ?? "");
    const main = it.main;
    const spec = main.match(/\bSection\s+(\d{2}\s?\d{2}\s?\d{2}(?:\.\d{1,2})?)\b(?:\s*[,–-]\s*([^,]+?)(?:,|\s+[–-]\s|$))?/i);
    const sheets = spec && !/\bsheet|\bdrawing/i.test(main) ? [] : sheetsIn(main, inDrawings);
    if (sheets.length) {
      const quote = quoteOf(it);
      const action = REPLACE_RE.test(main) ? "replaced" : DELETE_RE.test(main) && !ADD_RE.test(main) ? "deleted" : ADD_RE.test(main) ? "added" : "revised";
      for (const sn of sheets) {
        const k = sheetKey(sn);
        if (seen.has(k + action)) continue;
        seen.add(k + action);
        if (action === "replaced") replaced.push({ sheetNumber: sn, quote });
        else if (action === "added") added.push({ sheetNumber: sn, quote });
        else if (action === "deleted") deleted.push({ sheetNumber: sn, quote });
        else otherChanges.push(`Sheet ${sn} changed by note, no new sheet issued: "${quote}"`);
      }
      continue;
    }
    if (spec) {
      const section = spec[1].replace(/\s/g, "");
      const title = spec[2]?.trim() || null;
      const action = REPLACE_RE.test(main) ? "replaced" : /\badd\b/i.test(main) ? "added" : DELETE_RE.test(main) ? "deleted" : "revised";
      const quote = quoteOf(it);
      specSections.push({ section, title, action, quote });
      otherChanges.push(`Spec section ${section}${title ? ` (${title})` : ""} ${action}: "${quote}"`);
      continue;
    }
    // Clarifications, RFI logs, bid form notes.
    const q = quoteOf(it);
    if (q.length > 3) otherChanges.push(`${it.section ? it.section[0] + it.section.slice(1).toLowerCase() + ": " : ""}"${q}"`);
  }

  // Dates moved in attached spec sections (bid date), read from every text page except RFI logs.
  // Schedule tables put the label far left of the date, so read whole rows (large gap allowed).
  const movedDates = findMovedDates(
    pages.flatMap((p, i) => (kinds[i] && kinds[i] !== "rfi" ? pageLines(p, { maxGap: 60 }).filter((l) => !l.vertical).map((l) => l.text) : [])),
  );
  for (const d of movedDates) {
    otherChanges.push(`${d.what} moved from ${d.from} to ${d.to}${d.time ? `, ${d.time}` : ""}.`);
  }

  // Sheets physically attached to this addendum.
  const attachedSheets = index
    .filter((e) => !e.isNarrative && e.sheetNumber)
    .map((e) => ({ sheetNumber: e.sheetNumber!, pageIndex: e.pageIndex, revision: e.revision }));
  const listed = new Set([...replaced, ...added].map((r) => sheetKey(r.sheetNumber)));
  for (const a of attachedSheets) {
    if (!listed.has(sheetKey(a.sheetNumber))) {
      replaced.push({
        sheetNumber: a.sheetNumber,
        quote: `Attached to the addendum as revision ${a.revision}; the addendum text does not list this sheet.`,
      });
      warnings.push(`Sheet ${a.sheetNumber} is attached but not listed in the addendum text.`);
    }
  }
  const attachedKeys = new Set(attachedSheets.map((a) => sheetKey(a.sheetNumber)));
  for (const r of [...replaced, ...added]) {
    if (!attachedKeys.has(sheetKey(r.sheetNumber))) warnings.push(`Sheet ${r.sheetNumber} is listed in the addendum text but no new page for it is in this PDF.`);
  }

  const specOnly = replaced.length === 0 && added.length === 0 && deleted.length === 0 && attachedSheets.length === 0;
  const summary = summarize({ addendumNumber, replaced, added, deleted, specOnly, specSections, movedDates });
  return {
    addendumNumber,
    issuedDate,
    replaced,
    added,
    deleted,
    specOnly,
    otherChanges,
    summary,
    letterPages: letterIdx,
    items,
    attachedSheets,
    movedDates,
    specSections,
    warnings,
  };
}

/** The shared AddendumParse fields of a heuristic reading (drops the fields kept for debugging). */
export function plainParse(h: AddendumHeuristics): AddendumParse {
  return {
    addendumNumber: h.addendumNumber,
    issuedDate: h.issuedDate,
    replaced: h.replaced,
    added: h.added,
    deleted: h.deleted,
    specOnly: h.specOnly,
    otherChanges: h.otherChanges,
    summary: h.summary,
  };
}

function list(xs: string[]): string {
  if (xs.length <= 1) return xs.join("");
  return `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

export function summarize(p: {
  addendumNumber: number | null;
  replaced: { sheetNumber: string }[];
  added: { sheetNumber: string }[];
  deleted: { sheetNumber: string }[];
  specOnly: boolean;
  specSections: { section: string; action: string }[];
  movedDates: { what: string; from: string; to: string; time: string | null }[];
}): string {
  const name = p.addendumNumber ? `Addendum ${p.addendumNumber}` : "This addendum";
  const bid = p.movedDates.find((d) => /bid/i.test(d.what));
  const bidText = bid ? `The bid date moves from ${bid.from} to ${bid.to}${bid.time ? ` at ${bid.time}` : ""}.` : null;
  const specs = p.specSections.map((s) => s.section);
  if (p.specOnly) {
    const first = `${name} changes the specifications only; no drawing sheets are replaced, added or deleted.`;
    const second = bidText ?? (specs.length ? `It changes spec section${specs.length > 1 ? "s" : ""} ${list(specs)}.` : "It has clarifications only.");
    return `${first} ${second}`;
  }
  const parts: string[] = [];
  if (p.replaced.length) parts.push(`replaces ${p.replaced.length} drawing sheet${p.replaced.length > 1 ? "s" : ""}: ${list(p.replaced.map((r) => r.sheetNumber))}`);
  if (p.added.length) parts.push(`adds ${list(p.added.map((r) => r.sheetNumber))}`);
  if (p.deleted.length) parts.push(`deletes ${list(p.deleted.map((r) => r.sheetNumber))}`);
  const first = `${name} ${list(parts)}.`;
  const second = specs.length
    ? `It also changes spec section${specs.length > 1 ? "s" : ""} ${list(specs)}.${bidText ? " " + bidText : ""}`
    : bidText ?? "No spec sections change.";
  return `${first} ${second}`;
}
