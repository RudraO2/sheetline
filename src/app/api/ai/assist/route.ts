// POST /api/ai/assist { sheetId, refresh? } -> { ok: true, suggestions, source, model, cached, error }
// Owner: Engine. Takeoff suggestions for one sheet (estimator desk, no customer session needed), read from the
// sheet's stored text layer (sheets.page_text) and cached in sheets.assist, so a sheet never waits twice.
// source "ai": the model checked the facts; "heuristic": the model was not available and the suggestions come
// from the text layer alone (send refresh: true later to ask the model again).
// No `runtime` export: Cache Components is on (next.config.ts), which runs routes on Node.js and rejects it.
import { z } from "zod";
import { HttpError, notFound, ok, readJson, route } from "@/lib/domain/http";
import { db } from "@/lib/db/client";
import { takeoffAssistDetailed } from "@/lib/ai";
import { claudeVisionAvailable, claudeVisionTakeoff } from "@/lib/ai/claude";
import { mergeSuggestions, NOTES_ITEM } from "@/lib/takeoff/assist";
import type { PageText, SheetIndexEntry, TakeoffSuggestion } from "@/lib/types";

export const maxDuration = 120;

const bodySchema = z.object({ sheetId: z.string().uuid("sheetId must be a sheet id"), refresh: z.boolean().optional() });

type StoredAssist = {
  suggestions: TakeoffSuggestion[];
  source: "ai" | "heuristic";
  model: string | null;
  error: string | null;
  at: string;
};

type SheetRow = {
  id: string;
  page_index: number;
  sheet_number: string | null;
  title: string | null;
  revision: string | null;
  revision_date: string | null;
  discipline: string | null;
  trade_relevant: boolean;
  relevance_reason: string | null;
  scale_text: string | null;
  kind: string;
  page_text: PageText | null;
  image_path: string | null;
  assist: unknown;
};

/** Reads what an older version or another module stored in sheets.assist. */
function storedAssist(a: unknown): StoredAssist | null {
  if (Array.isArray(a)) return { suggestions: a as TakeoffSuggestion[], source: "ai", model: null, error: null, at: "" };
  if (a && typeof a === "object" && Array.isArray((a as { suggestions?: unknown }).suggestions)) {
    const s = a as Partial<StoredAssist> & { suggestions: TakeoffSuggestion[] };
    return { suggestions: s.suggestions, source: s.source === "heuristic" ? "heuristic" : "ai", model: s.model ?? null, error: s.error ?? null, at: s.at ?? "" };
  }
  return null;
}

function validPageText(p: unknown): p is PageText {
  const t = p as PageText | null;
  return !!t && typeof t === "object" && Array.isArray(t.items) && typeof t.width === "number" && typeof t.height === "number";
}

// One model call per sheet at a time on this server instance (two desk tabs opening the same sheet share it).
const inflight = new Map<string, Promise<StoredAssist>>();

async function compute(row: SheetRow & { page_text: PageText }): Promise<StoredAssist> {
  const sheet: SheetIndexEntry = {
    pageIndex: row.page_index,
    sheetNumber: row.sheet_number,
    title: row.title,
    revision: row.revision ?? "0",
    revisionDate: row.revision_date,
    discipline: (row.discipline ?? "other") as SheetIndexEntry["discipline"],
    tradeRelevant: row.trade_relevant,
    relevanceReason: row.relevance_reason ?? "",
    scaleText: row.scale_text,
    isNarrative: row.kind === "narrative",
  };
  const r = await takeoffAssistDetailed({ page: row.page_text, sheet });
  let suggestions = r.value;
  let source = r.source;
  let model = r.model;
  let errorText = r.error;
  // Claude looks at the drawing image itself and counts what the text layer cannot (door swings, rooms, openings).
  if (claudeVisionAvailable() && row.image_path) {
    try {
      const { data: img, error: dlErr } = await db().storage.from("renders").download(row.image_path);
      if (dlErr || !img) throw new Error(dlErr?.message ?? "render not found");
      const buf = Buffer.from(await img.arrayBuffer());
      if (buf.length > 3_700_000) throw new Error("sheet image is too large to send");
      const v = await claudeVisionTakeoff({ pngBase64: buf.toString("base64"), sheet, textFacts: r.value });
      suggestions = mergeSuggestions([...v.suggestions, ...r.value]);
      source = "ai";
      model = r.source === "ai" && r.model ? `${v.model} + ${r.model}` : v.model;
      if (v.notes.length) suggestions.push({ item: NOTES_ITEM, unit: "EA", qty: null, basis: v.notes.join(" "), confidence: "medium" });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn("[engine] Claude vision takeoff failed:", msg);
      errorText = errorText ? `${errorText}; vision: ${msg}` : `vision: ${msg}`;
    }
  }
  const stored: StoredAssist = { suggestions, source, model, error: errorText, at: new Date().toISOString() };
  const { error } = await db().from("sheets").update({ assist: stored }).eq("id", row.id);
  if (error) console.warn("[engine] could not cache takeoff suggestions:", error.message);
  return stored;
}

export const POST = route(async (req) => {
  const { sheetId, refresh } = await readJson(req, bodySchema, 10_000);
  const { data, error } = await db()
    .from("sheets")
    .select("id, page_index, sheet_number, title, revision, revision_date, discipline, trade_relevant, relevance_reason, scale_text, kind, page_text, image_path, assist")
    .eq("id", sheetId)
    .maybeSingle();
  if (error) throw new Error(`sheet read failed: ${error.message}`);
  if (!data) throw notFound("That sheet");
  const row = data as unknown as SheetRow;
  if (row.kind === "narrative") throw new HttpError(409, "This page is addendum or specification text, not a drawing.", { code: "narrative" });

  const cached = storedAssist(row.assist);
  if (cached && !refresh) return ok({ suggestions: cached.suggestions, source: cached.source, model: cached.model, error: cached.error, cached: true });

  if (!validPageText(row.page_text)) {
    throw new HttpError(409, "This sheet has no stored text layer, so there is nothing to read. Measure it from the drawing.", { code: "no_page_text" });
  }
  let job = inflight.get(sheetId);
  if (!job) {
    job = compute(row as SheetRow & { page_text: PageText }).finally(() => inflight.delete(sheetId));
    inflight.set(sheetId, job);
  }
  const result = await job;
  return ok({ suggestions: result.suggestions, source: result.source, model: result.model, error: result.error, cached: false });
});
