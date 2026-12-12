// Automatic takeoff: Claude Sonnet 5.5 takes off every submitted trade-relevant sheet as soon as its drawing image is
// stored, saves the quantities (source "ai") and moves the sheet to `review`, where an estimator proofreads and
// approves it. Approving is the delivery (src/lib/db/deliver.ts), so billing still waits for a person. Owner: Data.
//
// One run per sheet revision: a sheet row is one revision, and sheets.ai_status is claimed with a conditional update
// (null -> running), so two requests that both try to start it cannot both win. A run that never finished (the server
// stopped) is stale after STALE_MS and can be claimed again. A failure is stored on the sheet (ai_status failed,
// ai_error); the sheet stays at the desk for a manual takeoff, and the desk can retry.
//
// The run happens in the background with Next's after(): the HTTP request that triggered it returns at once, and the
// run continues for up to the route's maxDuration (300 s). Routes that call scheduleTakeoffs must export
// maxDuration = 300.
import "server-only";
import { after } from "next/server";
import { db } from "./client";
import { refreshJobStatus } from "./jobs";
import { SHEET_COLS, type AiSummary, type SheetRow } from "./rows";
import { OPEN_STATUSES } from "../domain/jobs";
import { errorText, withTimeout } from "../domain/util";
import type { PageText, SheetIndexEntry, TakeoffSuggestion } from "../types";
import { claudeAutoTakeoff, claudeVisionAvailable, CLAUDE_VISION_MODEL } from "../ai/claude";
import { extractTakeoffFacts, factsDigest, heuristicSuggestions } from "../takeoff/assist";
import { buildAutoLines, type Units } from "../takeoff/auto";
import { tradeWords } from "../domain/locale";

/** The workspace's takeoff units and board word, through the sheet's job. Imperial drywall when anything is missing. */
async function workspaceUnits(jobId: string): Promise<{ units: Units; boardWord: string }> {
  const { data: job } = await db().from("jobs").select("workspace_id").eq("id", jobId).maybeSingle();
  const wsId = (job as { workspace_id: string } | null)?.workspace_id;
  if (!wsId) return { units: "imperial", boardWord: "drywall" };
  const { data: ws } = await db().from("workspaces").select("unit_system, address").eq("id", wsId).maybeSingle();
  const row = ws as { unit_system: string | null; address: { country?: string } | null } | null;
  return {
    units: row?.unit_system === "metric" ? "metric" : "imperial",
    boardWord: tradeWords(row?.address?.country ?? null).board,
  };
}

/** A run older than this that is still "running" was cut off (server stopped); it may be claimed again. */
export const STALE_MS = 6 * 60_000;
const RUN_TIMEOUT_MS = 240_000;
const MAX_IMAGE_BYTES = 3_700_000; // base64 grows by a third; the API takes images up to 5 MB

const staleIso = () => new Date(Date.now() - STALE_MS).toISOString();

/** PostgREST filter: no live run on this sheet (never started, or a run that was cut off). */
const noLiveRun = () => `ai_status.is.null,and(ai_status.eq.running,ai_started_at.lt."${staleIso()}")`;

/**
 * Claims the run for one sheet. Returns true when this call won it.
 * retry: also claim a failed run, or a finished one the desk wants to run again (the sheet must still be open).
 */
export async function claimTakeoff(sheetId: string, opts: { retry?: boolean } = {}): Promise<boolean> {
  let q = db()
    .from("sheets")
    .update({ ai_status: "running", ai_started_at: new Date().toISOString(), ai_finished_at: null, ai_error: null })
    .eq("id", sheetId)
    .eq("trade_relevant", true)
    .not("due_at", "is", null)
    .not("image_path", "is", null);
  q = opts.retry
    ? q.in("status", OPEN_STATUSES).or(`ai_status.is.null,ai_status.eq.failed,ai_status.eq.done,and(ai_status.eq.running,ai_started_at.lt."${staleIso()}")`)
    : q.in("status", ["queued", "in_progress"]).or(noLiveRun());
  const { data, error } = await q.select("id, ai_attempts, ai_started_at");
  if (error) throw new Error(`takeoff claim failed: ${error.message}`);
  const row = (data ?? [])[0] as { id: string; ai_attempts: number; ai_started_at: string } | undefined;
  if (!row) return false;
  await db().from("sheets").update({ ai_attempts: (Number(row.ai_attempts) || 0) + 1 }).eq("id", sheetId);
  return true;
}

function validPageText(p: unknown): p is PageText {
  const t = p as PageText | null;
  return !!t && typeof t === "object" && Array.isArray(t.items) && typeof t.width === "number" && typeof t.height === "number";
}

/** PNG width from its header (bytes 16-19), for the run summary. */
function pngWidth(buf: Buffer): number | null {
  return buf.length > 24 && buf.toString("ascii", 1, 4) === "PNG" ? buf.readUInt32BE(16) : null;
}

/** Runs Claude on a claimed sheet and saves the result. Never throws: a failure is stored on the sheet. */
export async function runTakeoff(sheetId: string): Promise<{ ok: boolean; lines: number; error: string | null; ms: number }> {
  const t0 = Date.now();
  try {
    const { data, error } = await db().from("sheets").select(`${SHEET_COLS}, page_text`).eq("id", sheetId).maybeSingle();
    if (error) throw new Error(`sheet read failed: ${error.message}`);
    if (!data) throw new Error("sheet not found");
    const s = data as unknown as SheetRow & { page_text: PageText | null };
    if (!claudeVisionAvailable()) throw new Error("Claude is not configured on this server (ANTHROPIC_API_KEY is missing).");
    if (!s.image_path) throw new Error("The drawing image of this sheet is not stored yet.");

    const sheet: Pick<SheetIndexEntry, "sheetNumber" | "title" | "discipline" | "scaleText"> = {
      sheetNumber: s.sheet_number,
      title: s.title,
      discipline: (s.discipline ?? "other") as SheetIndexEntry["discipline"],
      scaleText: s.scale_text,
    };
    let textFacts: TakeoffSuggestion[] = [];
    let digest = "";
    if (validPageText(s.page_text)) {
      const facts = extractTakeoffFacts(s.page_text);
      textFacts = heuristicSuggestions(facts, sheet);
      digest = factsDigest(facts, 5000);
    }

    const { data: img, error: dlErr } = await db().storage.from("renders").download(s.image_path);
    if (dlErr || !img) throw new Error(`The drawing image could not be read from storage: ${dlErr?.message ?? "not found"}`);
    const buf = Buffer.from(await img.arrayBuffer());
    if (buf.length > MAX_IMAGE_BYTES) throw new Error(`The drawing image is ${(buf.length / 1e6).toFixed(1)} MB, above the 3.7 MB we can send. Take this sheet off by hand.`);

    const { units, boardWord } = await workspaceUnits(s.job_id);
    const result = await withTimeout(
      claudeAutoTakeoff({ pngBase64: buf.toString("base64"), sheet, textFacts, factsDigest: digest, units }),
      RUN_TIMEOUT_MS,
      "Claude takeoff",
    );
    const built = buildAutoLines({
      partitions: result.partitions,
      items: result.items,
      wallHeightFt: result.wallHeightFt,
      wallHeightM: result.wallHeightM ?? null,
      wallHeightBasis: result.wallHeightBasis,
      model: result.model,
      units,
      boardWord: units === "metric" ? boardWord : undefined,
    });
    const metric = units === "metric";
    const ms = Date.now() - t0;
    const summary: AiSummary = {
      wallHeightFt: built.wallHeightFt,
      wallHeightM: metric ? built.wallHeightM : null,
      units,
      wallHeightBasis: built.defaulted
        ? `Not on the sheet; ${metric ? `${built.wallHeightM} m` : `${built.wallHeightFt} ft`} default used. ${result.wallHeightBasis}`.trim()
        : result.wallHeightBasis,
      wallHeightDefaulted: built.defaulted,
      scaleUsed: result.scaleUsed,
      sheetKind: result.sheetKind,
      notes: result.notes,
      ms,
      imageWidth: pngWidth(buf),
      lines: built.lines.length,
    };

    // Save only while the sheet is still open at the desk: never overwrite what a person already delivered.
    const { data: still } = await db().from("sheets").select("status, ai_status").eq("id", sheetId).single();
    const st = still as { status: string; ai_status: string | null } | null;
    if (!st || !OPEN_STATUSES.includes(st.status as (typeof OPEN_STATUSES)[number]) || st.ai_status !== "running") {
      await db().from("sheets").update({ ai_status: "done", ai_finished_at: new Date().toISOString(), ai_model: result.model, ai_summary: summary }).eq("id", sheetId).eq("ai_status", "running");
      return { ok: true, lines: 0, error: null, ms };
    }
    await db().from("quantities").delete().eq("sheet_id", sheetId);
    if (built.lines.length) {
      const { error: insErr } = await db()
        .from("quantities")
        .insert(built.lines.map((l) => ({ sheet_id: sheetId, item: l.item.slice(0, 300), unit: l.unit, qty: l.qty, source: "ai", meta: l.meta })));
      if (insErr) throw new Error(`saving quantities failed: ${insErr.message}`);
    }
    // The suggestions panel shows Claude's view too, so opening the sheet does not spend a second model call.
    const assist = {
      suggestions: built.lines
        .filter((l) => !l.meta.derived)
        .map((l): TakeoffSuggestion => ({ item: l.item, unit: (["LF", "SF", "EA", "BOARDS", "GAL", "M", "M2", "L"].includes(l.unit) ? l.unit : "EA") as TakeoffSuggestion["unit"], qty: l.qty, basis: `Seen on the drawing by Claude: ${l.meta.basis}`, confidence: l.meta.confidence ?? "medium" })),
      source: "ai",
      model: result.model,
      error: null,
      at: new Date().toISOString(),
    };
    const { error: upErr } = await db()
      .from("sheets")
      .update({ status: "review", ai_status: "done", ai_finished_at: new Date().toISOString(), ai_model: result.model, ai_error: null, ai_summary: summary, assist })
      .eq("id", sheetId)
      .in("status", OPEN_STATUSES);
    if (upErr) throw new Error(`sheet update failed: ${upErr.message}`);
    await refreshJobStatus(s.job_id);
    console.log(`[takeoff] ${s.sheet_number ?? sheetId}: ${built.lines.length} lines in ${ms} ms (${result.model})`);
    return { ok: true, lines: built.lines.length, error: null, ms };
  } catch (err) {
    const msg = errorText(err).slice(0, 500);
    console.error("[takeoff] failed", sheetId, msg);
    await db()
      .from("sheets")
      .update({ ai_status: "failed", ai_error: msg, ai_finished_at: new Date().toISOString(), ai_model: CLAUDE_VISION_MODEL })
      .eq("id", sheetId)
      .eq("ai_status", "running");
    return { ok: false, lines: 0, error: msg, ms: Date.now() - t0 };
  }
}

/** Runs already-claimed sheets after the response is sent (Next after()). Call only inside a request. */
export function runInBackground(sheetIds: string[]) {
  if (!sheetIds.length) return;
  after(async () => {
    await Promise.all(sheetIds.map((id) => runTakeoff(id)));
  });
}

/** Claims and starts runs for the given sheets (those that are eligible). Returns the ids that were started. */
export async function scheduleTakeoffs(sheetIds: string[]): Promise<string[]> {
  if (!sheetIds.length || !claudeVisionAvailable()) return [];
  const won = (await Promise.all(sheetIds.map(async (id) => ((await claimTakeoff(id).catch(() => false)) ? id : null)))).filter((x): x is string => !!x);
  runInBackground(won);
  return won;
}

/** Starts the automatic takeoff for every eligible sheet of a job (submit, render registration, page polls). */
export async function kickJobTakeoffs(jobId: string): Promise<string[]> {
  if (!claudeVisionAvailable()) return [];
  const { data, error } = await db()
    .from("sheets")
    .select("id")
    .eq("job_id", jobId)
    .eq("trade_relevant", true)
    .in("status", ["queued", "in_progress"])
    .not("due_at", "is", null)
    .not("image_path", "is", null)
    .or(noLiveRun())
    .limit(60);
  if (error) {
    console.warn("[takeoff] eligible sheets query failed:", error.message);
    return [];
  }
  return scheduleTakeoffs(((data ?? []) as { id: string }[]).map((r) => r.id));
}

/** Same, across one workspace's jobs (desk queue polls), or every workspace when null (at most 20 sheets). */
export async function kickWorkspaceTakeoffs(workspaceId: string | null): Promise<string[]> {
  if (!claudeVisionAvailable()) return [];
  let q = db()
    .from("sheets")
    .select("id, jobs!inner(workspace_id)")
    .eq("trade_relevant", true)
    .in("status", ["queued", "in_progress"])
    .not("due_at", "is", null)
    .not("image_path", "is", null)
    .or(noLiveRun());
  if (workspaceId) q = q.eq("jobs.workspace_id", workspaceId);
  const { data, error } = await q.limit(20);
  if (error) {
    console.warn("[takeoff] eligible sheets query failed:", error.message);
    return [];
  }
  return scheduleTakeoffs(((data ?? []) as { id: string }[]).map((r) => r.id));
}
