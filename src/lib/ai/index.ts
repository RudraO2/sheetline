// AI functions for the sheet index, addendum reading, change summaries and takeoff help. Owner: Engine. Server only.
// Implements AiContracts (src/lib/contracts.ts) on Google Gemini (src/lib/ai/gemini.ts).
//
// Every function starts from the Engine heuristics (src/lib/pdf/titleblock.ts, src/lib/pdf/addendum.ts,
// src/lib/takeoff/assist.ts) and asks the model only to check and fill them in, from compact text, never whole
// pages. Model answers are grounded before use: sheet numbers and titles must be printed on the page, addendum
// quotes must be the architect's exact words, quantities must be counts read from the sheet text.
//
// When the model gives nothing usable, the four contract functions THROW an AiError. Every caller (Data's
// src/lib/db/sets.ts and sheets.ts) catches it and uses the same Engine heuristics, and labels the result as
// "fallback" so a heuristic answer is never cached as an AI answer. The *Detailed functions below never throw for
// AI reasons: they return the heuristic answer with source "heuristic" and the error text.
import "server-only";
import type { AiContracts } from "../contracts";
import type { AddendumParse, PageText, SheetChange, SheetIndexEntry, TakeoffSuggestion } from "../types";
import {
  analyzeSet,
  looksLikeSheetNumber,
  normalizeSheetNumber,
  relevanceFor,
  sheetKey,
  SHEET_NO_IN_TEXT_RE,
  toSheetIndexEntry,
  type PageAnalysis,
} from "../pdf/titleblock";
import { parseAddendumHeuristic, plainParse, summarize, type AddendumHeuristics } from "../pdf/addendum";
import { normalizeSpaces, pageLines, toIsoDate } from "../pdf/lines";
import { describeLocation } from "../pdf/diff-core";
import { parseScale } from "../takeoff/scale";
import { extractTakeoffFacts, factsDigest, heuristicSuggestions } from "../takeoff/assist";
import { AiError, generateJson, png, text } from "./gemini";
import * as P from "./prompts";

export { AiError } from "./gemini";

export type AiSource = "ai" | "heuristic";

/** A result plus where it came from. `error` says why the model was not used (null when it was, or was not needed). */
export type Detailed<T> = { value: T; source: AiSource; model: string | null; error: string | null; ms: number };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 400);

// ---------- grounding helpers ----------

const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, "");
const words = (s: string) => s.toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length >= 3);

type PageTextIndex = { compact: string; words: Set<string> };

function textIndex(page: PageText): PageTextIndex {
  const all = page.items.map((it) => it.str).join(" ");
  return { compact: compact(all), words: new Set(words(all)) };
}

/** True when the string is printed on the page (ignoring spaces, dashes and case). */
function printed(ix: PageTextIndex, s: string | null): s is string {
  if (!s) return false;
  const c = compact(s);
  return c.length >= 2 && ix.compact.includes(c);
}

/** True when at least 80% of the title's words are printed on the page. */
function titlePrinted(ix: PageTextIndex, title: string | null): title is string {
  if (!title) return false;
  const ws = words(title);
  if (!ws.length) return false;
  return ws.filter((w) => ix.words.has(w)).length / ws.length >= 0.8;
}

// ---------- sheet index ----------

const INDEX_DEADLINE_MS = 50_000; // Data waits 60 s for the whole index
const INDEX_ATTEMPT_MS = 25_000;
const INDEX_BATCH_CHARS = 24_000;
const INDEX_CONCURRENCY = 4;
const NEVER_RELEVANT = new Set<SheetIndexEntry["discipline"]>(["structural", "mechanical", "electrical", "plumbing", "fire_protection", "civil", "narrative"]);

/**
 * True when the sheet number prefix and title settle drywall/paint relevance on their own: structural, MEP, civil;
 * cover, symbol and index sheets; removal plans (patch and infill); architectural or interiors plans, ceiling plans,
 * partition types, elevations, schedules, details and sections. Everything else (code notes, generic or unknown
 * sheets) is unsure and the model decides.
 */
export function relevanceIsClear(discipline: SheetIndexEntry["discipline"], title: string | null): boolean {
  const t = (title ?? "").toUpperCase();
  if (NEVER_RELEVANT.has(discipline) || discipline === "demolition") return true;
  if (discipline === "general") return /\b(COVER|TITLE SHEET|SYMBOLS?|ABBREVIATIONS?|LEGENDS?|DRAWING (LIST|INDEX)|SHEET INDEX|LOCATION MAP|VICINITY)\b/.test(t);
  if (discipline === "architectural" || discipline === "interiors") {
    if (/\b(SITE|ROOF PLAN)\b/.test(t) && !/\bFLOOR\b/.test(t)) return true;
    return /\b(FLOOR PLANS?|PLAN|CEILING|RCP|PARTITIONS?|WALL TYPES?|ELEVATIONS?|SCHEDULES?|DETAILS?|SECTIONS?|FINISH)\b/.test(t);
  }
  return false;
}

function mergeIndexEntry(page: PageText, a: PageAnalysis, h: SheetIndexEntry, m: P.ModelIndexEntry | undefined): SheetIndexEntry {
  if (!m) return h;
  const ix = textIndex(page);
  // Text page or drawing: the heuristics decide unless they were unsure.
  let isNarrative = h.isNarrative;
  if (a.confidence !== "high" && m.isNarrative !== h.isNarrative) {
    if (!m.isNarrative && m.sheetNumber && printed(ix, m.sheetNumber) && looksLikeSheetNumber(m.sheetNumber)) isNarrative = false;
    else if (m.isNarrative) isNarrative = true;
  }
  if (isNarrative) {
    return {
      ...h,
      sheetNumber: null,
      revision: "0",
      revisionDate: null,
      scaleText: null,
      isNarrative: true,
      discipline: "narrative",
      tradeRelevant: false,
      relevanceReason: h.isNarrative ? h.relevanceReason : m.relevanceReason || "Text page, not a drawing.",
    };
  }
  const mSheet = m.sheetNumber && printed(ix, m.sheetNumber) && looksLikeSheetNumber(m.sheetNumber) ? normalizeSheetNumber(m.sheetNumber) : null;
  const sheetNumber = a.sheetNumber?.confidence === "high" && h.sheetNumber ? h.sheetNumber : (mSheet ?? h.sheetNumber);
  let title = h.title;
  if (titlePrinted(ix, m.title)) {
    const longer = !h.title || (compact(m.title).includes(compact(h.title)) && m.title.length > h.title.length);
    if (longer || a.confidence !== "high") title = m.title.toUpperCase() === m.title ? m.title : m.title.toUpperCase();
  }
  let revision = h.revision;
  let revisionDate = h.revisionDate;
  if ((h.revision === "0" || !h.revision) && m.revision && m.revision !== "0" && /^[A-Z0-9]{1,3}$/i.test(m.revision) && printed(ix, m.revision)) {
    revision = m.revision.toUpperCase();
    revisionDate = toIsoDate(m.revisionDate) ?? revisionDate;
  }
  if (!revisionDate) revisionDate = toIsoDate(m.revisionDate);
  const scaleText = h.scaleText ?? parseScale(m.scaleText)?.text ?? null;
  const discipline: SheetIndexEntry["discipline"] = h.discipline === "other" || h.discipline === "narrative" ? (m.discipline === "narrative" ? "other" : m.discipline) : h.discipline;
  // Relevance decides billing, so it must not change from one run to the next. Clear cases keep the rule-based
  // decision (the model only words the reason when it agrees); the model decides the unsure ones.
  const rule = discipline === h.discipline && title === h.title ? { relevant: h.tradeRelevant, reason: h.relevanceReason } : relevanceFor(discipline, title, a.hits);
  const clear = relevanceIsClear(discipline, title);
  let tradeRelevant = clear ? rule.relevant : m.tradeRelevant;
  let relevanceReason = m.tradeRelevant === tradeRelevant && m.relevanceReason.length >= 8 ? m.relevanceReason : rule.reason;
  if (NEVER_RELEVANT.has(discipline) && tradeRelevant) {
    // Pricing rule: structural, MEP, civil and text pages are never billed for drywall or paint.
    tradeRelevant = false;
    relevanceReason = relevanceFor(discipline, title, a.hits).reason;
  }
  return { pageIndex: h.pageIndex, sheetNumber, title, revision, revisionDate, discipline, tradeRelevant, relevanceReason: relevanceReason.slice(0, 280), scaleText, isNarrative: false };
}

/** Sheet index: heuristics first, the model checks drawing pages and decides drywall/paint relevance. Never throws for AI reasons. */
export async function sheetIndexDetailed(pages: PageText[], opts: { setKind: "base" | "addendum" }): Promise<Detailed<SheetIndexEntry[]> & { aiPages: number[] }> {
  const t0 = Date.now();
  const analyses = analyzeSet(pages);
  const base = analyses.map(toSheetIndexEntry);
  // The model sees drawing pages and unsure text pages; clear text pages (addendum letter, RFI log, spec section) keep the heuristics.
  const ask = analyses
    .map((a, i) => ({ a, i }))
    .filter(({ a, i }) => pages[i].items.length > 0 && (!a.isNarrative || a.confidence !== "high" || a.narrativeKind === "other" || a.narrativeKind === "letter"));
  if (!ask.length) return { value: base, source: "heuristic", model: null, error: null, ms: Date.now() - t0, aiPages: [] };

  const batches: { i: number[]; text: string }[] = [];
  for (const { a, i } of ask) {
    const d = P.indexPageDigest(pages[i], a, base[i]);
    const last = batches[batches.length - 1];
    if (last && last.text.length + d.length < INDEX_BATCH_CHARS) {
      last.i.push(i);
      last.text += "\n" + d;
    } else batches.push({ i: [i], text: d });
  }
  const deadline = t0 + INDEX_DEADLINE_MS;
  const results: (P.ModelIndexEntry[] | null)[] = new Array(batches.length).fill(null);
  const errors: string[] = [];
  let model: string | null = null;
  let nextBatch = 0;
  const worker = async () => {
    while (nextBatch < batches.length) {
      const b = nextBatch++;
      if (deadline - Date.now() < 8_000) {
        errors.push("out of time for some pages");
        return;
      }
      const batch = batches[b];
      try {
        const r = await generateJson({
          label: "sheet-index",
          system: P.SHEET_INDEX_SYSTEM,
          parts: [text(`Set kind: ${opts.setKind}. Pages in this request: ${batch.i.length} (of ${pages.length} in the PDF).\n${batch.text}`)],
          schema: P.SHEET_INDEX_SCHEMA,
          parse: P.parseSheetIndex,
          timeoutMs: INDEX_ATTEMPT_MS,
          deadline,
          maxOutputTokens: 1200 + 260 * batch.i.length,
          thinking: "low",
          hedgeAfterMs: 15_000,
        });
        results[b] = r.data;
        model = r.model;
      } catch (e) {
        errors.push(errText(e));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(INDEX_CONCURRENCY, batches.length) }, worker));

  const byPage = new Map<number, P.ModelIndexEntry>();
  results.forEach((r, b) => {
    for (const e of r ?? []) if (batches[b].i.includes(e.pageIndex) && !byPage.has(e.pageIndex)) byPage.set(e.pageIndex, e);
  });
  const value = pages.map((p, i) => mergeIndexEntry(p, analyses[i], base[i], byPage.get(p.pageIndex)));
  const aiPages = [...byPage.keys()].sort((x, y) => x - y);
  const error = errors.length ? [...new Set(errors)].join("; ") : null;
  return { value, source: aiPages.length ? "ai" : "heuristic", model, error, ms: Date.now() - t0, aiPages };
}

export const aiSheetIndex: AiContracts["aiSheetIndex"] = async (pages, opts) => {
  const r = await sheetIndexDetailed(pages, opts);
  if (r.source === "heuristic" && r.error) throw new AiError("unavailable", r.error);
  return r.value;
};

// ---------- addendum ----------

const ADDENDUM_DEADLINE_MS = 34_000; // Data waits 40 s
const REPLACE_WORDS = /\b(delete|remove)\s*(and|&)\s*replace|\breplace|\bre-?issue|\bsupersede|\brevised\s+(sheet|drawing)/i;
const ADD_WORDS = /\badd(ed)?\b|\bnew\s+(sheet|drawing)\b|\binsert/i;
const DELETE_WORDS = /\b(delete[ds]?|void(ed)?|omit(ted)?|remove[ds]?)\b/i;

const normQ = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

function letterOf(pages: PageText[], h: AddendumHeuristics): string {
  const lines = h.letterPages.flatMap((i) =>
    pages[i]
      ? pageLines(pages[i], { maxGap: 7 })
          .filter((l) => !l.vertical)
          .map((l) => normalizeSpaces(l.text))
      : [],
  );
  return lines.join("\n").slice(0, 12_000);
}

function addendumContext(pages: PageText[], index: SheetIndexEntry[], h: AddendumHeuristics, letter: string): string {
  const attached = index.filter((e) => !e.isNarrative && e.sheetNumber);
  const specHeads = new Set<string>();
  for (const p of pages) {
    if (h.letterPages.includes(pages.indexOf(p))) continue;
    const first = pageLines(p, { maxGap: 6 })
      .filter((l) => !l.vertical)
      .slice(0, 8)
      .map((l) => normalizeSpaces(l.text))
      .find((t) => /\bSECTION\s+\d{2}\s?\d{2}\s?\d{2}\b/i.test(t));
    if (first && specHeads.size < 20) specHeads.add(first.slice(0, 100));
  }
  const draft = {
    addendumNumber: h.addendumNumber,
    issuedDate: h.issuedDate,
    replaced: h.replaced.map((r) => r.sheetNumber),
    added: h.added.map((r) => r.sheetNumber),
    deleted: h.deleted.map((r) => r.sheetNumber),
    specOnly: h.specOnly,
    otherChanges: h.otherChanges.slice(0, 12),
  };
  return [
    `This addendum PDF has ${pages.length} text pages. The letter is on page(s) ${h.letterPages.map((i) => pages[i]?.pageIndex ?? i).join(", ") || "unknown"}.`,
    `Drawing sheets physically attached to this addendum (read from their title blocks): ${attached.map((e) => `${e.sheetNumber} rev ${e.revision} "${e.title ?? ""}"`).join("; ") || "none"}.`,
    specHeads.size ? `Specification sections attached: ${[...specHeads].join("; ")}.` : "No specification sections attached.",
    `Draft from the rule-based reader: ${JSON.stringify(draft)}`,
    "--- LETTER TEXT ---",
    letter,
    "--- END OF LETTER TEXT ---",
  ].join("\n");
}

type Change = { sheetNumber: string; quote: string };

function mergeAddendum(h: AddendumHeuristics, m: P.ModelAddendum, letter: string, index: SheetIndexEntry[]): AddendumParse {
  const letterN = normQ(letter);
  const mentioned = new Set<string>();
  for (const t of letter.toUpperCase().match(SHEET_NO_IN_TEXT_RE) ?? []) mentioned.add(sheetKey(t));
  const attached = new Set(index.filter((e) => !e.isNarrative && e.sheetNumber).map((e) => sheetKey(e.sheetNumber)));
  const verbatim = (q: string) => {
    const n = normQ(q);
    return n.length >= 10 && letterN.includes(n);
  };
  const hQuote = (k: string) => [...h.replaced, ...h.added, ...h.deleted].find((r) => sheetKey(r.sheetNumber) === k)?.quote;
  const hKind = (k: string) => (h.replaced.some((r) => sheetKey(r.sheetNumber) === k) ? "replaced" : h.added.some((r) => sheetKey(r.sheetNumber) === k) ? "added" : h.deleted.some((r) => sheetKey(r.sheetNumber) === k) ? "deleted" : null);

  const out: Record<"replaced" | "added" | "deleted", Change[]> = { replaced: [], added: [], deleted: [] };
  const seen = new Set<string>();
  const place = (kind: "replaced" | "added" | "deleted", c: Change) => {
    const k = sheetKey(c.sheetNumber);
    if (seen.has(k)) return;
    seen.add(k);
    out[kind].push(c);
  };
  for (const kind of ["replaced", "added", "deleted"] as const) {
    for (const c of m[kind]) {
      const k = sheetKey(c.sheetNumber);
      if (!looksLikeSheetNumber(c.sheetNumber) || (!mentioned.has(k) && !attached.has(k))) continue; // not on the page: invented
      const quote = verbatim(c.quote) ? normalizeSpaces(c.quote).slice(0, 420) : (hQuote(k) ?? "");
      // When the model and the rule reader disagree on the kind, the architect's words decide.
      let finalKind: "replaced" | "added" | "deleted" = kind;
      const hk = hKind(k);
      if (hk && hk !== kind) {
        const q = quote || hQuote(k) || "";
        finalKind = REPLACE_WORDS.test(q) ? "replaced" : ADD_WORDS.test(q) ? "added" : DELETE_WORDS.test(q) ? "deleted" : hk;
      }
      place(finalKind, { sheetNumber: normalizeSheetNumber(c.sheetNumber), quote });
    }
  }
  // Sheets the rule reader found in the letter (or attached) that the model left out stay in.
  for (const kind of ["replaced", "added", "deleted"] as const) for (const c of h[kind]) place(kind, c);

  const specOnly = !out.replaced.length && !out.added.length && !out.deleted.length && attached.size === 0;
  const other = m.otherChanges.map(normalizeSpaces).filter((s) => s.length >= 6 && s.length <= 320).slice(0, 12);
  const otherText = other.join(" ").toUpperCase();
  for (const d of h.movedDates) {
    const day = d.to.replace(/^\w+,\s*/, "").replace(/,\s*\d{4}$/, "").toUpperCase(); // "AUGUST 13"
    if (!otherText.includes(day)) other.push(`${d.what} moved from ${d.from} to ${d.to}${d.time ? `, ${d.time}` : ""}.`);
  }
  for (const s of h.specSections) {
    if (!otherText.includes(s.section) && !otherText.includes(`${s.section.slice(0, 2)} ${s.section.slice(2, 4)} ${s.section.slice(4)}`)) {
      other.push(`Spec section ${s.section}${s.title ? ` (${s.title})` : ""} ${s.action}.`);
    }
  }
  const summaryOk =
    m.summary.length >= 20 &&
    m.summary.length <= 600 &&
    (specOnly ? !out.replaced.some((r) => m.summary.toUpperCase().includes(sheetKey(r.sheetNumber))) : out.replaced.every((r) => compact(m.summary).includes(sheetKey(r.sheetNumber))));
  const summary = summaryOk
    ? normalizeSpaces(m.summary)
    : summarize({ addendumNumber: h.addendumNumber ?? m.addendumNumber ?? null, ...out, specOnly, specSections: h.specSections, movedDates: h.movedDates });
  return {
    addendumNumber: h.addendumNumber ?? (typeof m.addendumNumber === "number" ? m.addendumNumber : null),
    issuedDate: h.issuedDate ?? toIsoDate(m.issuedDate),
    replaced: out.replaced,
    added: out.added,
    deleted: out.deleted,
    specOnly,
    otherChanges: other,
    summary,
  };
}

/** Addendum reading: heuristics first, the model checks the letter. Never throws for AI reasons. */
export async function addendumParseDetailed(pages: PageText[], index: SheetIndexEntry[]): Promise<Detailed<AddendumParse> & { heuristic: AddendumHeuristics }> {
  const t0 = Date.now();
  const h = parseAddendumHeuristic(pages, index);
  const fallback: AddendumParse = plainParse(h);
  const letter = letterOf(pages, h);
  if (letter.replace(/\s/g, "").length < 40) {
    return { value: fallback, source: "heuristic", model: null, error: "The addendum letter has no readable text (scanned?), so it was read by the rule-based reader only.", ms: Date.now() - t0, heuristic: h };
  }
  try {
    const r = await generateJson({
      label: "addendum",
      system: P.ADDENDUM_SYSTEM,
      parts: [text(addendumContext(pages, index, h, letter))],
      schema: P.ADDENDUM_SCHEMA,
      parse: P.parseAddendum,
      timeoutMs: 20_000,
      deadline: t0 + ADDENDUM_DEADLINE_MS,
      maxOutputTokens: 4096,
      thinking: "low",
      hedgeAfterMs: 12_000,
    });
    return { value: mergeAddendum(h, r.data, letter, index), source: "ai", model: r.model, error: null, ms: Date.now() - t0, heuristic: h };
  } catch (e) {
    return { value: fallback, source: "heuristic", model: null, error: errText(e), ms: Date.now() - t0, heuristic: h };
  }
}

export const aiAddendumParse: AiContracts["aiAddendumParse"] = async (pages, index) => {
  const r = await addendumParseDetailed(pages, index);
  if (r.source === "heuristic") throw new AiError("unavailable", r.error ?? "AI addendum reading unavailable");
  return r.value;
};

// ---------- change summary ----------

const CHANGE_DEADLINE_MS = 40_000; // Data waits 45 s

/** Plain description of a diff without AI: how many areas and where. Needs the render size the boxes refer to. */
export function heuristicChangeSummary(change: Pick<SheetChange, "boxes" | "width" | "height" | "visiblyChanged" | "ratio">): string {
  const boxes = change.boxes;
  if (!change.visiblyChanged || !boxes.length) return "No visible change in the drawing area; only the title block or plot stamp differs.";
  const places = [...new Set(boxes.slice(0, 6).map((b) => describeLocation(b, change.width, change.height)))];
  const pct = change.ratio * 100;
  const share = pct < 0.1 ? "less than 0.1%" : `about ${pct.toFixed(pct < 1 ? 1 : 0)}%`;
  return `${boxes.length} changed area${boxes.length > 1 ? "s" : ""} on the drawing (${places.join(", ")}), ${share} of the sheet. Open the sheet to see each area.`;
}

export async function changeSummaryDetailed(input: Parameters<AiContracts["aiChangeSummary"]>[0]): Promise<Detailed<string> & { affectsDrywallOrPaint: "yes" | "no" | "unclear" | null }> {
  const t0 = Date.now();
  const name = `Sheet ${input.sheetNumber}${input.title ? ` (${input.title})` : ""}`;
  const fallback = `${name}: ${input.boxes.length} changed area${input.boxes.length === 1 ? "" : "s"} found by comparing the old and new drawings.`;
  if (!input.oldPngBase64 && !input.newPngBase64) {
    return { value: fallback, source: "heuristic", model: null, error: "No crops to look at.", ms: 0, affectsDrywallOrPaint: null };
  }
  const parts = [text(`${name}. The pixel comparison found ${input.boxes.length} changed area${input.boxes.length === 1 ? "" : "s"} on the sheet.`)];
  if (input.oldPngBase64) parts.push(text("OLD version:"), png(input.oldPngBase64));
  else parts.push(text("The OLD version crop is not available."));
  if (input.newPngBase64) parts.push(text("NEW version:"), png(input.newPngBase64));
  else parts.push(text("The NEW version crop is not available."));
  try {
    const r = await generateJson({
      label: "change-summary",
      system: P.CHANGE_SYSTEM,
      parts,
      schema: P.CHANGE_SCHEMA,
      parse: P.parseChange,
      // Vision on two crops: the lite model answers in about 10 s, flash took 18-44 s on Maine 3843. Lite goes
      // first; flash is asked too if lite has not answered after 14 s.
      timeoutMs: 26_000,
      deadline: t0 + CHANGE_DEADLINE_MS,
      maxOutputTokens: 2048,
      thinking: "minimal",
      prefer: "fallback",
      hedgeAfterMs: 14_000,
    });
    const s = r.data.summary.length > 420 ? r.data.summary.slice(0, 417).trimEnd() + "..." : r.data.summary;
    return { value: s, source: "ai", model: r.model, error: null, ms: Date.now() - t0, affectsDrywallOrPaint: r.data.affectsDrywallOrPaint };
  } catch (e) {
    return { value: fallback, source: "heuristic", model: null, error: errText(e), ms: Date.now() - t0, affectsDrywallOrPaint: null };
  }
}

export const aiChangeSummary: AiContracts["aiChangeSummary"] = async (input) => {
  const r = await changeSummaryDetailed(input);
  if (r.source === "heuristic") throw new AiError("unavailable", r.error ?? "AI change summary unavailable");
  return r.value;
};

// ---------- takeoff assist ----------

const ASSIST_DEADLINE_MS = 75_000; // the assist route allows 120 s

export async function takeoffAssistDetailed(input: { page: PageText; sheet: SheetIndexEntry }): Promise<Detailed<TakeoffSuggestion[]>> {
  const t0 = Date.now();
  const facts = extractTakeoffFacts(input.page);
  const fallback = heuristicSuggestions(facts, input.sheet);
  if (!input.page.items.length) {
    return { value: fallback, source: "heuristic", model: null, error: "The sheet has no text layer to read.", ms: Date.now() - t0 };
  }
  const s = input.sheet;
  const header = `Sheet ${s.sheetNumber ?? `page ${s.pageIndex + 1}`}: ${s.title ?? "untitled"}. Discipline: ${s.discipline}. Drawing scale: ${s.scaleText ?? "unknown"}.`;
  try {
    const r = await generateJson({
      label: "takeoff-assist",
      system: P.ASSIST_SYSTEM,
      parts: [text(`${header}\n\n${factsDigest(facts)}`)],
      schema: P.ASSIST_SCHEMA,
      parse: P.parseAssist,
      timeoutMs: 30_000,
      deadline: t0 + ASSIST_DEADLINE_MS,
      maxOutputTokens: 4096,
      thinking: "low",
      hedgeAfterMs: 22_000,
    });
    // A quantity is kept only when it is a count read from the sheet for the same kind of thing.
    const entries = Object.entries(facts.counts);
    const pool = (item: string) => {
      const keys = /\b(doors?|frames?|openings?)\b/i.test(item) ? entries.filter(([k]) => /^(door|frame)/.test(k)) : /\brooms?\b/i.test(item) ? entries.filter(([k]) => k === "rooms") : entries;
      return new Set(keys.map(([, v]) => v));
    };
    const value: TakeoffSuggestion[] = r.data
      .filter((x) => x.item.length >= 4 && x.basis.length >= 4)
      .slice(0, 12)
      .map((x) => {
        const countOk = typeof x.qty === "number" && Number.isFinite(x.qty) && x.unit === "EA" && pool(`${x.item} ${x.basis}`).has(x.qty);
        return {
          item: x.item.slice(0, 200),
          unit: x.unit,
          qty: countOk ? (x.qty as number) : null,
          basis: x.basis.slice(0, 400),
          confidence: !countOk && typeof x.qty === "number" && x.confidence === "high" ? "medium" : x.confidence,
        };
      });
    // Counts read from the sheet (doors, frames) stay even when the model left them out, but never twice: a model
    // line that already counts doors (or frames) covers the heuristic line for doors (or frames).
    const frames = (t: string) => /\bframes?\b/i.test(t);
    const both = (t: string) => /\bdoors?\s+and\s+frames?\b/i.test(t);
    const doorsOnly = (t: string) => /\bdoors?\b/i.test(t) && !frames(t);
    const counted = value.filter((v) => v.unit === "EA" && v.qty !== null);
    const modelFrames = counted.some((v) => frames(v.item));
    const modelDoors = counted.some((v) => doorsOnly(v.item) || both(v.item));
    for (const f of fallback) {
      if (f.qty === null) continue;
      const covered = both(f.item) ? modelDoors || modelFrames : frames(f.item) ? modelFrames : modelDoors;
      if (!covered) value.unshift(f);
    }
    if (!value.length) throw new AiError("bad_output", "the model suggested nothing usable");
    return { value, source: "ai", model: r.model, error: null, ms: Date.now() - t0 };
  } catch (e) {
    return { value: fallback, source: "heuristic", model: null, error: errText(e), ms: Date.now() - t0 };
  }
}

export const aiTakeoffAssist: AiContracts["aiTakeoffAssist"] = async (input) => {
  const r = await takeoffAssistDetailed(input);
  if (r.source === "heuristic") throw new AiError("unavailable", r.error ?? "AI takeoff assist unavailable");
  return r.value;
};

// Compile-time check that the exports match the shared contract.
const _contract: AiContracts = { aiSheetIndex, aiAddendumParse, aiChangeSummary, aiTakeoffAssist };
void _contract;
