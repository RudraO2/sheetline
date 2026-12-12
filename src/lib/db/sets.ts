// Plan set registration: sheet index (AI, else fallback heuristics), addendum reading, one sheets row per page.
// Owner: Data. Server only. AI results are cached by a hash of the text layer, so a re-used PDF never waits twice.
import "server-only";
import { createHash } from "node:crypto";
import { db } from "./client";
import { defaultDeps, type Deps } from "./deps";
import { refreshJobStatus } from "./jobs";
import { buildJobDetail, selectAll, toSheetView, type SheetViewX } from "./views";
import { SHEET_COLS, type CachedIndex, type JobRow, type PlanSetRow, type SheetRow, type WorkspaceRow } from "./rows";
import type { AddendumParse, PageText, SheetIndexEntry } from "../types";
import { compactPageText, fallbackAddendumParse, fallbackSheetIndex, normalizeIndex } from "../domain/sheet-index";
import { heuristicSheetIndex } from "../pdf/titleblock";
import { parseAddendumHeuristic } from "../pdf/addendum";
import { normalizeSheetNumber, revisedRevision } from "../domain/jobs";
import { HttpError, errorText, withTimeout } from "../domain/util";

const INDEX_TIMEOUT_MS = 60_000;
const PARSE_TIMEOUT_MS = 40_000;

export type RegisterSetInput = {
  kind: "base" | "addendum";
  path: string;
  fileName: string;
  pages: number;
  pagesText: PageText[];
  textPath?: string | null;
};

export function textHash(pages: PageText[]) {
  return createHash("sha256").update(JSON.stringify(pages)).digest("hex");
}

/** Pads or trims the page list so there is exactly one PageText per page of the PDF. */
function alignPages(pagesText: PageText[], pageCount: number): PageText[] {
  const byIndex = new Map(pagesText.map((p) => [p.pageIndex, p]));
  const n = Math.max(pageCount, pagesText.length ? Math.max(...pagesText.map((p) => p.pageIndex)) + 1 : 0);
  const out: PageText[] = [];
  for (let i = 0; i < n; i++) out.push(compactPageText(byIndex.get(i) ?? { pageIndex: i, width: 0, height: 0, items: [] }));
  return out;
}

/** Bump when the AI prompts change, so answers cached for the old prompts are not reused. */
const AI_CACHE_VERSION = 2; // 2: Engine prompts changed on 11 Dec (AE501 relevance), version 1 answers are not reused

type AiCacheHit = { entries: SheetIndexEntry[] | null; narrative: AddendumParse | null };

/**
 * AI answers for this text layer: the ai_cache table first (kept apart from workspaces, so a demo reset or a deleted
 * workspace does not lose it and every visitor who uses the sample gets the same index), then older plan sets.
 */
async function cachedFor(hash: string, kind: "base" | "addendum"): Promise<AiCacheHit | null> {
  const { data: hit } = await db()
    .from("ai_cache")
    .select("entries, narrative")
    .eq("text_hash", hash)
    .eq("kind", kind)
    .eq("version", AI_CACHE_VERSION)
    .maybeSingle();
  if (hit && (hit.entries || hit.narrative)) {
    return { entries: (hit.entries as SheetIndexEntry[] | null) ?? null, narrative: (hit.narrative as AddendumParse | null) ?? null };
  }
  const { data } = await db()
    .from("plan_sets")
    .select("ai_index, narrative")
    .eq("text_hash", hash)
    .eq("kind", kind)
    .eq("status", "ready")
    .eq("ai_index->>source", "ai")
    .order("created_at", { ascending: false })
    .limit(1);
  const row = data?.[0] as Pick<PlanSetRow, "ai_index" | "narrative"> | undefined;
  if (!row?.ai_index?.entries?.length) return null;
  // Only an AI reading of the narrative counts as cached; a fallback reading is redone.
  return { entries: row.ai_index.entries, narrative: row.ai_index.narrativeSource === "ai" ? row.narrative : null };
}

/** Keeps the AI's answers for the next upload of the same PDF, in any workspace. Best effort. */
async function saveAiCache(hash: string, kind: "base" | "addendum", patch: { entries?: SheetIndexEntry[]; narrative?: AddendumParse }) {
  if (!patch.entries && !patch.narrative) return;
  const { error } = await db()
    .from("ai_cache")
    .upsert({ text_hash: hash, kind, version: AI_CACHE_VERSION, ...patch }, { onConflict: "text_hash,kind,version" });
  if (error) console.warn("[data] ai_cache save failed:", error.message);
}

/**
 * No-AI index: the Engine's title block heuristics (src/lib/pdf/titleblock.ts), and if they throw,
 * the minimal regex reader in src/lib/domain/sheet-index.ts. Always one entry per page.
 */
function heuristicIndex(pages: PageText[], kind: "base" | "addendum"): { entries: SheetIndexEntry[]; method: string } {
  const mine = fallbackSheetIndex(pages, { setKind: kind });
  try {
    const entries = heuristicSheetIndex(pages);
    if (Array.isArray(entries) && entries.length) return { entries: normalizeIndex(entries, pages, mine), method: "engine heuristics" };
  } catch (err) {
    console.warn("[data] Engine heuristicSheetIndex failed, using the regex fallback:", errorText(err));
  }
  return { entries: mine, method: "regex fallback" };
}

async function buildIndex(pages: PageText[], kind: "base" | "addendum", hash: string, deps: Deps) {
  const cached = await cachedFor(hash, kind);
  const cachedNarrative = cached?.narrative ?? null;
  if (cached?.entries?.length === pages.length) {
    return { entries: cached.entries, source: "cache" as const, error: null, cachedNarrative };
  }
  const fallback = heuristicIndex(pages, kind);
  try {
    const entries = await withTimeout(deps.ai.aiSheetIndex(pages, { setKind: kind }), INDEX_TIMEOUT_MS, "AI sheet index");
    if (!Array.isArray(entries) || !entries.length) throw new Error("AI sheet index returned no entries");
    return { entries: normalizeIndex(entries, pages, fallback.entries), source: "ai" as const, error: null, cachedNarrative };
  } catch (err) {
    const error = `${errorText(err)} (used ${fallback.method})`;
    console.warn("[data] aiSheetIndex failed:", error);
    return { entries: fallback.entries, source: "fallback" as const, error, cachedNarrative };
  }
}

function cleanParse(p: AddendumParse | null | undefined): AddendumParse | null {
  if (!p || typeof p !== "object") return null;
  const list = (l: unknown) =>
    (Array.isArray(l) ? l : [])
      .filter((x): x is { sheetNumber: string; quote?: string } => !!x && typeof x.sheetNumber === "string" && !!x.sheetNumber.trim())
      .map((x) => ({ sheetNumber: x.sheetNumber.trim().toUpperCase(), quote: typeof x.quote === "string" ? x.quote.trim().slice(0, 1200) : "" }));
  const replaced = list(p.replaced);
  const added = list(p.added);
  const deleted = list(p.deleted);
  return {
    addendumNumber: typeof p.addendumNumber === "number" && Number.isFinite(p.addendumNumber) ? p.addendumNumber : null,
    issuedDate: typeof p.issuedDate === "string" ? p.issuedDate : null,
    replaced,
    added,
    deleted,
    specOnly: Boolean(p.specOnly) && !replaced.length && !added.length,
    otherChanges: Array.isArray(p.otherChanges) ? p.otherChanges.filter((s) => typeof s === "string").slice(0, 30) : [],
    summary: typeof p.summary === "string" ? p.summary.slice(0, 600) : "",
  };
}

/** A quote that names the sheet is the architect's own words; prefer it over a generic note. */
function betterQuote(sheet: string, a: string | undefined, b: string | undefined) {
  const key = normalizeSheetNumber(sheet);
  const names = (q: string | undefined) => !!q && normalizeSheetNumber(q).includes(key);
  if (names(a)) return a!;
  if (names(b)) return b!;
  return a || b || "";
}

/** Union of two readings of the same addendum (Engine heuristics first, regex reader second). */
export function mergeParses(primary: AddendumParse, secondary: AddendumParse): AddendumParse {
  const merge = (x: AddendumParse["replaced"], y: AddendumParse["replaced"]) => {
    const out = new Map<string, { sheetNumber: string; quote: string }>();
    for (const r of [...x, ...y]) {
      const k = normalizeSheetNumber(r.sheetNumber);
      const prev = out.get(k);
      out.set(k, { sheetNumber: prev?.sheetNumber ?? r.sheetNumber, quote: betterQuote(r.sheetNumber, prev?.quote, r.quote) });
    }
    return [...out.values()];
  };
  const replaced = merge(primary.replaced, secondary.replaced);
  const added = merge(primary.added, secondary.added).filter((a) => !replaced.some((r) => normalizeSheetNumber(r.sheetNumber) === normalizeSheetNumber(a.sheetNumber)));
  const deleted = merge(primary.deleted, secondary.deleted);
  const specOnly = !replaced.length && !added.length && !deleted.length;
  const sameSheets = replaced.length === primary.replaced.length && added.length === primary.added.length && specOnly === primary.specOnly;
  return {
    addendumNumber: primary.addendumNumber ?? secondary.addendumNumber,
    issuedDate: primary.issuedDate ?? secondary.issuedDate,
    replaced,
    added,
    deleted,
    specOnly,
    otherChanges: primary.otherChanges.length ? primary.otherChanges : secondary.otherChanges,
    summary: sameSheets && primary.summary ? primary.summary : secondary.summary || primary.summary,
  };
}

function heuristicParse(pages: PageText[], index: SheetIndexEntry[]): { parse: AddendumParse; method: string } {
  const mine = fallbackAddendumParse(pages, index);
  try {
    const engine = cleanParse(parseAddendumHeuristic(pages, index));
    if (engine) return { parse: mergeParses(engine, mine), method: "engine heuristics" };
  } catch (err) {
    console.warn("[data] Engine parseAddendumHeuristic failed, using the regex reader:", errorText(err));
  }
  return { parse: mine, method: "regex fallback" };
}

async function parseAddendum(pages: PageText[], index: SheetIndexEntry[], cached: AddendumParse | null, deps: Deps) {
  if (cached) return { parse: cleanParse(cached)!, source: "cache" as const, error: null };
  const narrativePages = pages.filter((p) => index.find((e) => e.pageIndex === p.pageIndex)?.isNarrative);
  try {
    const parse = cleanParse(await withTimeout(deps.ai.aiAddendumParse(narrativePages.length ? narrativePages : pages, index), PARSE_TIMEOUT_MS, "AI addendum reading"));
    if (!parse) throw new Error("AI addendum reading returned nothing");
    return { parse, source: "ai" as const, error: null };
  } catch (err) {
    const fb = heuristicParse(pages, index);
    const error = `${errorText(err)} (used ${fb.method})`;
    console.warn("[data] aiAddendumParse failed:", error);
    return { parse: fb.parse, source: "fallback" as const, error };
  }
}

type SheetInsert = Omit<SheetRow, "id" | "created_at" | "updated_at" | "change" | "image_path" | "thumb_path" | "due_at" | "delivered_at" | "late" | "billed_meter" | "price_cents" | "submitted_at" | "ai_status" | "ai_started_at" | "ai_finished_at" | "ai_error" | "ai_model" | "ai_attempts" | "ai_summary"> & {
  page_text: PageText;
};

/**
 * Registers an uploaded plan set on a job and creates its sheets.
 * Base set: one row per page; trade-relevant sheets are queued (they reach the desk on submit), the rest excluded.
 * Addendum: the architect's narrative decides which sheets were replaced; each replaced sheet becomes a "revised"
 * row that supersedes the latest earlier version, keeps its relevance and quotes the architect. New sheet numbers
 * are "added". Narrative pages are excluded. A spec-only addendum creates no billable rows.
 */
export async function registerSet(ws: WorkspaceRow, job: JobRow, input: RegisterSetInput, deps: Deps = defaultDeps) {
  const existingSets = (await db().from("plan_sets").select("id, kind, seq").eq("job_id", job.id).order("seq")).data as Pick<PlanSetRow, "id" | "kind" | "seq">[] | null;
  const base = existingSets?.find((s) => s.kind === "base");
  const addenda = existingSets?.filter((s) => s.kind === "addendum") ?? [];

  if (input.kind === "addendum" && !base) {
    throw new HttpError(409, "Upload the base drawings before an addendum, so we can tell which sheets changed.", { code: "no_base_set" });
  }
  if (input.kind === "base" && base) {
    const { count } = await db().from("sheets").select("id", { count: "exact", head: true }).eq("job_id", job.id).not("due_at", "is", null);
    if (addenda.length || (count ?? 0) > 0) {
      throw new HttpError(409, "This job already has drawings that were submitted or have addenda. Upload changes as an addendum, or start a new job.", {
        code: "base_locked",
      });
    }
    await db().from("plan_sets").delete().eq("id", base.id); // replaces an unsubmitted base set (sheets cascade)
  }

  const pages = alignPages(input.pagesText, input.pages);
  if (!pages.length) throw new HttpError(400, "The PDF has no pages.", { code: "no_pages" });
  const hash = textHash(pages);

  // Insert the set first (status processing) so a slow AI call is visible; retry once on a seq race.
  let set: PlanSetRow | null = null;
  for (let attempt = 0; attempt < 3 && !set; attempt++) {
    const seq = input.kind === "base" ? 0 : Math.max(0, ...addenda.map((a) => a.seq)) + 1 + attempt;
    const { data, error } = await db()
      .from("plan_sets")
      .insert({
        job_id: job.id,
        kind: input.kind,
        seq,
        file_path: input.path,
        file_name: input.fileName,
        pages: pages.length,
        status: "processing",
        text_hash: hash,
        text_path: input.textPath ?? null,
      })
      .select("*")
      .single();
    if (!error) set = data as PlanSetRow;
    else if (error.code !== "23505") throw new Error(`plan set insert failed: ${error.message}`);
  }
  if (!set) throw new HttpError(409, "Another upload for this job is in progress. Try again.", { code: "set_conflict" });

  try {
    const idx = await buildIndex(pages, input.kind, hash, deps);
    let narrative: AddendumParse | null = null;
    let narrativeSource: CachedIndex["narrativeSource"] = null;
    let narrativeError: string | null = null;
    if (input.kind === "addendum") {
      const parsed = await parseAddendum(pages, idx.entries, idx.cachedNarrative, deps);
      narrative = parsed.parse;
      narrativeSource = parsed.source;
      narrativeError = parsed.error;
    }

    const rows =
      input.kind === "base" ? baseRows(job, set, pages, idx.entries) : await addendumRows(job, set, pages, idx.entries, narrative!, narrativeSource !== "fallback");
    // Each row carries its page text, so insert in batches of at most 100 rows or about 2 MB of JSON.
    let batch: SheetInsert[] = [];
    let batchBytes = 0;
    const flush = async () => {
      if (!batch.length) return;
      const { error } = await db().from("sheets").insert(batch);
      if (error) throw new Error(`sheet insert failed: ${error.message}`);
      batch = [];
      batchBytes = 0;
    };
    for (const row of rows) {
      const bytes = JSON.stringify(row.page_text).length + 1000;
      if (batch.length && (batch.length >= 100 || batchBytes + bytes > 2_000_000)) await flush();
      batch.push(row);
      batchBytes += bytes;
    }
    await flush();

    const aiIndex: CachedIndex = {
      source: idx.source,
      error: idx.error,
      entries: idx.entries,
      narrativeSource,
      narrativeError,
    };
    const { error: upErr } = await db()
      .from("plan_sets")
      .update({ ai_index: aiIndex, narrative, status: "ready", error: idx.error || narrativeError ? [idx.error, narrativeError].filter(Boolean).join(" | ").slice(0, 900) : null })
      .eq("id", set.id);
    if (upErr) throw new Error(`plan set update failed: ${upErr.message}`);
    await saveAiCache(hash, input.kind, {
      ...(idx.source === "ai" ? { entries: idx.entries } : {}),
      ...(narrativeSource === "ai" && narrative ? { narrative } : {}),
    });

    const fresh = await refreshJobStatus(job.id);
    const detail = await buildJobDetail(fresh);
    const sheets: SheetViewX[] = detail.sheets.filter((s) => s.setId === set!.id);
    const setView = detail.sets.find((s) => s.id === set!.id)!;
    return {
      set: setView,
      sheets,
      job: detail,
      indexSource: idx.source,
      narrativeSource,
      warnings: [
        idx.source === "fallback" ? "The AI index was not available, so sheet numbers and relevance come from the title block text. Check them before you submit." : null,
        narrativeSource === "fallback" ? "The AI could not read the addendum narrative, so replaced sheets come from a text search of the addendum." : null,
      ].filter(Boolean) as string[],
    };
  } catch (err) {
    const msg = errorText(err);
    await db().from("plan_sets").update({ status: "failed", error: msg }).eq("id", set.id);
    await db().from("sheets").delete().eq("set_id", set.id);
    throw err;
  }
}

function baseRows(job: JobRow, set: PlanSetRow, pages: PageText[], index: SheetIndexEntry[]): SheetInsert[] {
  return pages.map((p, i) => {
    const e = index[i];
    const narrative = e.isNarrative;
    const relevant = !narrative && e.tradeRelevant;
    return {
      job_id: job.id,
      set_id: set.id,
      page_index: p.pageIndex,
      sheet_number: e.sheetNumber,
      title: e.title,
      revision: e.revision || "0",
      revision_date: e.revisionDate,
      discipline: e.discipline,
      trade_relevant: relevant,
      relevance_reason: e.relevanceReason,
      kind: narrative ? "narrative" : "base",
      status: relevant ? "queued" : "excluded",
      supersedes_sheet_id: null,
      architect_quote: null,
      scale_text: e.scaleText,
      rush: false,
      page_text: p,
    };
  });
}

async function addendumRows(job: JobRow, set: PlanSetRow, pages: PageText[], index: SheetIndexEntry[], parse: AddendumParse, trustQuotes: boolean): Promise<SheetInsert[]> {
  // Every earlier version of every sheet in this job, latest first.
  const earlier = await selectAll<Pick<SheetRow, "id" | "sheet_number" | "revision" | "trade_relevant" | "relevance_reason" | "discipline" | "kind" | "set_id"> & { plan_sets: { seq: number } }>((a, b) =>
    db()
      .from("sheets")
      .select("id, sheet_number, revision, trade_relevant, relevance_reason, discipline, kind, set_id, plan_sets!inner(seq)")
      .eq("job_id", job.id)
      .neq("kind", "narrative")
      .lt("plan_sets.seq", set.seq)
      .order("id")
      .range(a, b),
  );
  earlier.sort((a, b) => b.plan_sets.seq - a.plan_sets.seq);
  const latest = new Map<string, (typeof earlier)[number]>();
  const revisionsTaken = new Map<string, Set<string>>();
  for (const s of earlier) {
    const key = normalizeSheetNumber(s.sheet_number);
    if (!key) continue;
    if (!latest.has(key)) latest.set(key, s);
    revisionsTaken.set(key, new Set([...(revisionsTaken.get(key) ?? []), s.revision]));
  }
  // The architect's words for each sheet. From the fallback readers, only text that names the sheet counts
  // as a quote (their generic notes such as "attached to the addendum" are not the architect's words).
  const quoteFor = new Map<string, string>();
  for (const r of [...parse.replaced, ...parse.added]) {
    const k = normalizeSheetNumber(r.sheetNumber);
    if (r.quote && (trustQuotes || normalizeSheetNumber(r.quote).includes(k))) quoteFor.set(k, r.quote);
  }
  const seenInThisSet = new Set<string>();

  return pages.map((p, i): SheetInsert => {
    const e = index[i];
    const key = normalizeSheetNumber(e.sheetNumber);
    const common = {
      job_id: job.id,
      set_id: set.id,
      page_index: p.pageIndex,
      sheet_number: e.sheetNumber,
      title: e.title,
      revision_date: e.revisionDate,
      discipline: e.discipline,
      scale_text: e.scaleText,
      rush: false,
      page_text: p,
    };
    const narrativeRow = (reason: string): SheetInsert => ({
      ...common,
      revision: e.revision || "0",
      trade_relevant: false,
      relevance_reason: reason,
      kind: "narrative",
      status: "excluded",
      supersedes_sheet_id: null,
      architect_quote: null,
    });

    if (e.isNarrative || !key) return narrativeRow(e.relevanceReason || "Addendum text page: not a drawing.");
    if (parse.specOnly) return narrativeRow("Specification-only addendum: no drawing sheets changed.");
    if (seenInThisSet.has(key)) return narrativeRow(`Second copy of ${e.sheetNumber} in this addendum: not billed twice.`);
    seenInThisSet.add(key);

    const prev = latest.get(key);
    if (prev) {
      const quote = quoteFor.get(key) ?? null;
      const revision = revisedRevision({ indexRevision: e.revision, previousRevision: prev.revision, addendumSeq: set.seq, taken: revisionsTaken.get(key) ?? new Set() });
      const relevant = prev.trade_relevant;
      return {
        ...common,
        revision,
        trade_relevant: relevant,
        relevance_reason: relevant
          ? quote
            ? prev.relevance_reason || "Replaced by the architect in this addendum."
            : "Included in the addendum drawings, though the addendum text does not list it."
          : prev.relevance_reason || "Not a drywall or paint sheet.",
        discipline: prev.discipline ?? e.discipline,
        kind: "revised",
        status: relevant ? "queued" : "excluded",
        supersedes_sheet_id: prev.id,
        architect_quote: quote,
      };
    }
    // A sheet number this job has never seen: a new sheet, billed as a first takeoff if relevant.
    return {
      ...common,
      revision: e.revision || "0",
      trade_relevant: e.tradeRelevant,
      relevance_reason: e.relevanceReason,
      kind: "added",
      status: e.tradeRelevant ? "queued" : "excluded",
      supersedes_sheet_id: null,
      architect_quote: quoteFor.get(key) ?? null,
    };
  });
}

/** Sheets of a single set as SheetViews (used after registration). */
export async function setSheetViews(setId: string): Promise<SheetViewX[]> {
  const { data } = await db().from("sheets").select(`${SHEET_COLS}, plan_sets!inner(kind, seq, narrative)`).eq("set_id", setId).order("page_index");
  return ((data ?? []) as unknown as (SheetRow & { plan_sets: { kind: "base" | "addendum"; seq: number; narrative: AddendumParse | null } })[]).map((s) =>
    toSheetView(s, { set: s.plan_sets, urls: new Map(), quantities: [] }),
  );
}
