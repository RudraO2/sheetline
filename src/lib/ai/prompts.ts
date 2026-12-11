// Prompts, answer schemas and answer parsers for the four AI calls. Owner: Engine.
// Pure (no I/O): the model sees compact text built from the Engine heuristics, never whole pages.
import { z } from "zod";
import type { PageText, SheetIndexEntry } from "../types";
import { titleBlockText, tradeLines, viewTitles, type PageAnalysis } from "../pdf/titleblock";
import { normalizeSpaces, pageLines } from "../pdf/lines";
import { extractTakeoffFacts } from "../takeoff/assist";

const DISCIPLINES = [
  "general",
  "civil",
  "architectural",
  "interiors",
  "structural",
  "mechanical",
  "electrical",
  "plumbing",
  "fire_protection",
  "demolition",
  "narrative",
  "other",
] as const;

/** Optional string that may come back as null, "" or "null". */
const optStr = z
  .union([z.string(), z.null()])
  .optional()
  .transform((s) => {
    const t = typeof s === "string" ? normalizeSpaces(s) : "";
    return t && !/^(null|none|n\/a|unknown|-)$/i.test(t) ? t : null;
  });

// ---------- sheet index ----------

export const SHEET_INDEX_SYSTEM = `You build the sheet index of a construction drawing set for a drywall and paint subcontractor in the United States.
For each page you get the page size, a first reading by a rule-based reader (it can be wrong or empty), the title block text, the large view titles drawn on the sheet, and lines that mention drywall, ceilings or paint.
Return one entry for every page listed, with the same pageIndex.
Rules:
- sheetNumber and title: copy them exactly as printed in the title block text. Never invent them. Leave them out when the page has none.
- revision: the highest revision number or letter in the revision table, "0" when there is none. revisionDate: that row's date as YYYY-MM-DD.
- scaleText: the drawing scale of the main view, as printed (for example 1/8" = 1'-0"). Leave it out when unknown.
- discipline: from the sheet number prefix and the title. G general, C civil, L landscape (civil), A architectural, I interiors, S structural, M mechanical, E electrical, P plumbing, FP fire protection, AD or D demolition and removals. isNarrative true for text pages (addendum letter, RFI log, specification section, sign-in sheet), and then discipline "narrative".
- tradeRelevant: true when a drywall and paint estimator needs this sheet to measure or price their work: floor plans, partition and wall type sheets, reflected ceiling plans, interior elevations, finish plans and schedules, door and frame schedules, wall sections and details that show gypsum board, framing or paint, life safety plans that show rated walls, and removal plans that create patching or infill. false for cover sheets, symbol and abbreviation sheets, code notes without plans, structural, mechanical, electrical, plumbing, fire protection, civil and site sheets, and text pages.
- relevanceReason: one plain sentence the customer will read. Name what on this sheet matters for drywall or paint, or why nothing does. No marketing words.`;

export const SHEET_INDEX_SCHEMA = {
  type: "object",
  properties: {
    pages: {
      type: "array",
      items: {
        type: "object",
        properties: {
          pageIndex: { type: "integer" },
          sheetNumber: { type: "string" },
          title: { type: "string" },
          revision: { type: "string" },
          revisionDate: { type: "string" },
          scaleText: { type: "string" },
          discipline: { type: "string", enum: [...DISCIPLINES] },
          isNarrative: { type: "boolean" },
          tradeRelevant: { type: "boolean" },
          relevanceReason: { type: "string" },
        },
        required: ["pageIndex", "discipline", "isNarrative", "tradeRelevant", "relevanceReason"],
      },
    },
  },
  required: ["pages"],
} as const;

const indexEntry = z.object({
  pageIndex: z.number().int(),
  sheetNumber: optStr,
  title: optStr,
  revision: optStr,
  revisionDate: optStr,
  scaleText: optStr,
  discipline: z.enum(DISCIPLINES).catch("other"),
  isNarrative: z.boolean(),
  tradeRelevant: z.boolean(),
  relevanceReason: z.string().transform(normalizeSpaces),
});
export type ModelIndexEntry = z.infer<typeof indexEntry>;
export const parseSheetIndex = (raw: unknown) => z.object({ pages: z.array(indexEntry) }).parse(raw).pages;

/** Compact description of one page for the index prompt (about 0.5 to 1.5 KB). */
export function indexPageDigest(page: PageText, a: PageAnalysis, e: SheetIndexEntry): string {
  const w = Math.round(page.width / 72);
  const h = Math.round(page.height / 72);
  const rule = e.isNarrative
    ? `text page (${a.narrativeKind ?? "other"})`
    : [
        e.sheetNumber ?? "no sheet number",
        e.title ?? "no title",
        `rev ${e.revision}${e.revisionDate ? " " + e.revisionDate : ""}`,
        e.discipline,
        e.scaleText ? `scale ${e.scaleText}` : "scale unknown",
        `confidence ${a.confidence}`,
      ].join(" | ");
  const lines = [`--- page ${page.pageIndex} (${w} x ${h} in, ${page.items.length} text items)`, `rule reader: ${rule}`];
  if (!page.items.length) {
    lines.push("no text layer (scanned page)");
    return lines.join("\n");
  }
  if (e.isNarrative) {
    const head = pageLines(page, { maxGap: 6 })
      .filter((l) => !l.vertical)
      .map((l) => l.text)
      .join(" | ");
    lines.push(`first lines: ${head.slice(0, 420)}`);
    return lines.join("\n");
  }
  lines.push(`title block: ${titleBlockText(page, a, 650)}`);
  const views = viewTitles(page, a, 10);
  if (views.length) lines.push(`view titles: ${views.join("; ").slice(0, 400)}`);
  const trade = tradeLines(page, 6, 420);
  if (trade.length) lines.push(`drywall/ceiling/paint lines: ${trade.join(" | ")}`);
  // Takeoff hints from the text layer (door schedule, rooms, wall types, paint and drywall notes, including
  // shorthand such as "PT TO MATCH EXISTING" that the plain keyword lines miss).
  const f = extractTakeoffFacts(page);
  const hints: string[] = [];
  if (f.doorSchedule.length) hints.push(`door schedule ${f.doorSchedule.length} rows (${f.counts.doorsPainted ?? 0} doors and ${f.counts.framesPainted ?? 0} frames painted)`);
  if (f.rooms.length) hints.push(`rooms: ${f.rooms.slice(0, 8).map((r) => `${r.number ?? ""} ${r.name}`.trim()).join(", ")}`);
  if (f.wallTypes.length) hints.push(`wall types: ${f.wallTypes.slice(0, 6).map((w) => w.tag).join(", ")}`);
  for (const n of [...f.paintNotes.slice(0, 2), ...f.drywallNotes.slice(0, 2), ...f.patchNotes.slice(0, 1), ...f.ceilingNotes.slice(0, 1)]) hints.push(n.slice(0, 110));
  if (hints.length) lines.push(`takeoff hints: ${[...new Set(hints)].join(" | ").slice(0, 600)}`);
  return lines.join("\n");
}

// ---------- addendum ----------

export const ADDENDUM_SYSTEM = `You read a construction addendum (the architect's letter) and list exactly which drawing sheets it replaces, adds or deletes. The list decides what a drywall and paint subcontractor is billed for, so be exact.
Rules:
- replaced: the letter says to delete and replace the sheet, reissue it, revise it with an attached sheet, or supersede it.
- added: a sheet number that is new to the set. deleted: a sheet removed with no replacement.
- A sheet that is only mentioned in an RFI answer, a clarification or a note ("see sheet A101") is NOT replaced. Specification sections are not drawing sheets.
- quote: copy the architect's words for that item exactly, character for character, from the letter text: the numbered item and its lettered sub-items, at most 400 characters. Do not paraphrase.
- specOnly: true when no drawing sheet is replaced, added or deleted.
- otherChanges: short plain sentences for specification section changes, moved dates (bid date, pre-bid meeting, award, start, completion) with old and new dates, and clarifications that matter for a bid.
- summary: two plain sentences for the customer: what the addendum changes, then what it means for their drawings (for example "Only the specifications change, so no drawing sheets need a new takeoff.").
- issuedDate as YYYY-MM-DD. addendumNumber as a number.
A rule-based reader made a draft. Check it against the letter text and correct it.`;

const sheetChange = { type: "object", properties: { sheetNumber: { type: "string" }, quote: { type: "string" } }, required: ["sheetNumber", "quote"] };

export const ADDENDUM_SCHEMA = {
  type: "object",
  properties: {
    addendumNumber: { type: "integer" },
    issuedDate: { type: "string" },
    replaced: { type: "array", items: sheetChange },
    added: { type: "array", items: sheetChange },
    deleted: { type: "array", items: sheetChange },
    specOnly: { type: "boolean" },
    otherChanges: { type: "array", items: { type: "string" } },
    summary: { type: "string" },
  },
  required: ["replaced", "added", "deleted", "specOnly", "otherChanges", "summary"],
} as const;

const change = z.object({ sheetNumber: z.string().transform((s) => normalizeSpaces(s).toUpperCase()), quote: z.string().default("") });
export const parseAddendum = (raw: unknown) =>
  z
    .object({
      addendumNumber: z.union([z.number(), z.null()]).optional(),
      issuedDate: optStr,
      replaced: z.array(change).default([]),
      added: z.array(change).default([]),
      deleted: z.array(change).default([]),
      specOnly: z.boolean(),
      otherChanges: z.array(z.string()).default([]),
      summary: z.string().default(""),
    })
    .parse(raw);
export type ModelAddendum = ReturnType<typeof parseAddendum>;

// ---------- change summary ----------

export const CHANGE_SYSTEM = `You compare two crops of the same area of a construction drawing sheet: the OLD version and the NEW version from the addendum. A pixel comparison found differences in this area; red rectangles, when drawn, mark them.
Write one or two plain sentences for a drywall and paint estimator: what changed (walls, doors, ceilings, soffits, finishes, notes, dimensions, details), then whether it affects drywall or paint work.
Only describe what you can see. If the change is only text or dimensions, say which. Never guess. No preamble, no marketing words.`;

export const CHANGE_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    affectsDrywallOrPaint: { type: "string", enum: ["yes", "no", "unclear"] },
  },
  required: ["summary", "affectsDrywallOrPaint"],
} as const;

export const parseChange = (raw: unknown) =>
  z
    .object({
      summary: z
        .string()
        .transform((s) => normalizeSpaces(s.replace(/[*_#`]/g, "")))
        .refine((s) => s.length >= 12, "summary too short"),
      affectsDrywallOrPaint: z.enum(["yes", "no", "unclear"]).catch("unclear"),
    })
    .parse(raw);

// ---------- takeoff assist ----------

export const ASSIST_SYSTEM = `You help an estimator prepare a drywall and paint takeoff for a US subcontractor from one drawing sheet.
You get facts a rule-based reader pulled from the sheet's text layer (door and frame schedule rows, door tags, rooms, wall type legend, ceiling notes, gypsum board notes, paint and finish notes, patch and infill notes, view titles). The reader is literal and noisy: some notes are not drywall or paint work (concrete, masonry, site, structural).
Suggest 3 to 10 line items the estimator should price for drywall (gypsum board, metal studs, furring, ceilings, soffits, patching and infill) and paint (walls, ceilings, doors, frames, exposed steel to be painted).
Rules:
- Use only what the facts show. Skip notes that are not drywall or paint work.
- When rooms are listed, include wall paint for those rooms (SF, measured). When a ceiling plan or ceiling note shows gypsum board ceilings or soffits, include them (SF or LF, measured).
- Count each door or frame once: either one line for all painted doors (or frames), or one line per material, never both.
- qty: only a count read directly from the facts (for example doors with a paint finish on the schedule). Otherwise leave qty out: the estimator measures it.
- unit: LF for partitions, soffits and trim by length; SF for wall, ceiling and patch areas; EA for counts of doors, frames and items.
- item: short and specific, the way an estimator writes a line ("Paint hollow metal doors 202-205, both faces").
- basis: where it came from on the sheet, quoting the sheet text briefly.
- confidence: high when the sheet states it directly, medium when inferred from a note, low when it is only a reminder to check.
Plain words, no marketing.`;

export const ASSIST_SCHEMA = {
  type: "object",
  properties: {
    suggestions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          item: { type: "string" },
          unit: { type: "string", enum: ["LF", "SF", "EA", "BOARDS", "GAL"] },
          qty: { type: "number" },
          basis: { type: "string" },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
        },
        required: ["item", "unit", "basis", "confidence"],
      },
    },
  },
  required: ["suggestions"],
} as const;

export const parseAssist = (raw: unknown) =>
  z
    .object({
      suggestions: z.array(
        z.object({
          item: z.string().transform(normalizeSpaces),
          unit: z.enum(["LF", "SF", "EA", "BOARDS", "GAL"]).catch("SF"),
          qty: z.union([z.number(), z.null()]).optional(),
          basis: z.string().transform(normalizeSpaces),
          confidence: z.enum(["high", "medium", "low"]).catch("medium"),
        }),
      ),
    })
    .parse(raw).suggestions;
