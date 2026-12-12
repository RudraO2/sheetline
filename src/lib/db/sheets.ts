// Sheet operations: render and change registration (customer), relevance override (customer),
// desk queue, desk sheet detail and start (estimator team). Owner: Data. Server only.
import "server-only";
import { db } from "./client";
import { defaultDeps, type Deps } from "./deps";
import { refreshJobStatus } from "./jobs";
import { assertOwnPath, downloadBase64, planFileUrl, signPaths } from "./storage";
import { usedThisPeriod } from "./usage";
import { QTY_COLS, selectAll, toSheetView, type DeskSheetViewX, type SheetViewX } from "./views";
import { SHEET_COLS, type JobRow, type QuantityRow, type SheetRow, type StoredChange, type WorkspaceRow } from "./rows";
import type { AddendumParse, TakeoffSuggestion } from "../types";
import { rateCard, toCurrency, unitPriceCents } from "../domain/pricing";
import { describeChange } from "../domain/sheet-index";
import { OPEN_STATUSES, isOpenStatus } from "../domain/jobs";
import { HttpError, errorText, notFound, withTimeout } from "../domain/util";

type SetInfo = { kind: "base" | "addendum"; seq: number; narrative: AddendumParse | null; file_path: string | null };
type JobInfo = Pick<JobRow, "id" | "name" | "bid_due_at" | "rush" | "workspace_id" | "status">;
export type SheetCtx = SheetRow & { plan_sets: SetInfo; jobs: JobInfo };

const CTX_COLS = `${SHEET_COLS}, plan_sets!inner(kind, seq, narrative, file_path), jobs!inner(id, name, bid_due_at, rush, workspace_id, status)`;

export async function getSheetCtx(sheetId: string): Promise<SheetCtx> {
  const { data, error } = await db().from("sheets").select(CTX_COLS).eq("id", sheetId).maybeSingle();
  if (error) throw new Error(`sheet lookup failed: ${error.message}`);
  if (!data) throw notFound("That sheet");
  return data as unknown as SheetCtx;
}

/** Sheet of the customer's own workspace, or 404 (never reveal that another workspace's sheet exists). */
export async function getOwnSheet(ws: WorkspaceRow, sheetId: string): Promise<SheetCtx> {
  const s = await getSheetCtx(sheetId);
  if (s.jobs.workspace_id !== ws.id) throw notFound("That sheet");
  return s;
}

async function quantitiesOf(sheetIds: string[]) {
  if (!sheetIds.length) return new Map<string, QuantityRow[]>();
  const { data } = await db().from("quantities").select(QTY_COLS).in("sheet_id", sheetIds).order("created_at").order("id");
  const m = new Map<string, QuantityRow[]>();
  for (const q of (data ?? []) as QuantityRow[]) m.set(q.sheet_id, [...(m.get(q.sheet_id) ?? []), q]);
  return m;
}

/** Estimated price shown on a pending sheet: $3 for a revised sheet, else the next tier price this period. */
function pendingUnitPrice(s: SheetRow, used: number, currency?: string | null) {
  if (!(s.trade_relevant && isOpenStatus(s.status))) return null;
  return s.kind === "revised" ? rateCard(currency).revisedCents : unitPriceCents("sheets_taken_off", used, currency);
}

export async function sheetView(s: SheetCtx): Promise<SheetViewX & { currency?: string; unitSystem?: "imperial" | "metric"; country?: string }> {
  const [urls, q, used, info] = await Promise.all([
    signPaths("renders", [s.image_path, s.thumb_path]),
    quantitiesOf([s.id]),
    usedThisPeriod(s.jobs.workspace_id),
    workspaceInfo([s.jobs.workspace_id]),
  ]);
  const w = info.get(s.jobs.workspace_id);
  return {
    ...toSheetView(s, { set: s.plan_sets, urls, quantities: q.get(s.id) ?? [], pendingPrice: pendingUnitPrice(s, used, w?.currency) }),
    currency: w?.currency ?? "usd",
    unitSystem: w?.unitSystem ?? "imperial",
    country: w?.country,
  };
}

type WsInfo = { name: string; currency: string; unitSystem: "imperial" | "metric"; country: string | undefined };

/** Company name, billing currency, takeoff units and country of each workspace. */
async function workspaceInfo(workspaceIds: string[]) {
  const ids = [...new Set(workspaceIds)];
  if (!ids.length) return new Map<string, WsInfo>();
  const { data } = await db().from("workspaces").select("id, company_name, currency, unit_system, address").in("id", ids);
  type Row = { id: string; company_name: string; currency: string | null; unit_system: string | null; address: { country?: string } | null };
  return new Map(
    ((data ?? []) as Row[]).map((w): [string, WsInfo] => [
      w.id,
      { name: w.company_name, currency: toCurrency(w.currency), unitSystem: w.unit_system === "metric" ? "metric" : "imperial", country: w.address?.country },
    ]),
  );
}

async function toDeskViews(rows: SheetCtx[], withQuantities = false): Promise<DeskSheetViewX[]> {
  const wsIds = [...new Set(rows.map((r) => r.jobs.workspace_id))];
  const [urls, names, q, usedByWs] = await Promise.all([
    signPaths("renders", rows.flatMap((r) => [r.image_path, r.thumb_path])),
    workspaceInfo(wsIds),
    withQuantities ? quantitiesOf(rows.map((r) => r.id)) : Promise.resolve(new Map<string, QuantityRow[]>()),
    Promise.all(wsIds.map(async (id) => [id, await usedThisPeriod(id)] as const)).then((e) => new Map(e)),
  ]);
  return rows.map((r) => ({
    ...toSheetView(r, { set: r.plan_sets, urls, quantities: q.get(r.id) ?? [], pendingPrice: pendingUnitPrice(r, usedByWs.get(r.jobs.workspace_id) ?? 0, names.get(r.jobs.workspace_id)?.currency) }),
    jobId: r.jobs.id,
    jobName: r.jobs.name,
    companyName: names.get(r.jobs.workspace_id)?.name ?? "Customer",
    currency: names.get(r.jobs.workspace_id)?.currency ?? "usd",
    unitSystem: names.get(r.jobs.workspace_id)?.unitSystem ?? "imperial",
    country: names.get(r.jobs.workspace_id)?.country,
    bidDueAt: r.jobs.bid_due_at,
    rush: r.due_at ? r.rush : r.jobs.rush,
  }));
}

/**
 * Desk queue: trade-relevant sheets the customer submitted that are queued (Claude working), in progress or waiting
 * for review, soonest due first.
 * workspaceId limits it to one customer (the demo visitor's own work); null shows every customer.
 * recent: the last sheets delivered, newest first.
 */
export async function deskQueue(workspaceId: string | null, opts: { recent?: number } = {}) {
  const base = () => {
    let q = db().from("sheets").select(CTX_COLS);
    if (workspaceId) q = q.eq("jobs.workspace_id", workspaceId);
    return q;
  };
  const [queue, recent] = await Promise.all([
    selectAll<SheetCtx>((a, b) =>
      base()
        .eq("trade_relevant", true)
        .in("status", OPEN_STATUSES)
        .not("due_at", "is", null)
        .order("due_at", { ascending: true })
        .order("page_index", { ascending: true })
        .order("id")
        .range(a, b),
    ),
    base()
      .in("status", ["delivered", "credited"])
      .not("delivered_at", "is", null)
      .order("updated_at", { ascending: false })
      .limit(opts.recent ?? 20),
  ]);
  if (recent.error) throw new Error(`recent deliveries failed: ${recent.error.message}`);
  const [sheets, recentViews] = await Promise.all([toDeskViews(queue), toDeskViews((recent.data ?? []) as unknown as SheetCtx[])]);
  return { sheets, recent: recentViews };
}

function normalizeAssist(a: unknown): TakeoffSuggestion[] | null {
  if (Array.isArray(a)) return a as TakeoffSuggestion[];
  if (a && typeof a === "object" && Array.isArray((a as { suggestions?: unknown }).suggestions)) return (a as { suggestions: TakeoffSuggestion[] }).suggestions;
  return null;
}

/** Everything the estimator needs to work on one sheet. */
export async function deskSheetDetail(sheetId: string) {
  const s = await getSheetCtx(sheetId);
  const [extra, view, fileUrl, previous] = await Promise.all([
    db().from("sheets").select("assist, page_width:page_text->width, page_height:page_text->height").eq("id", sheetId).single(),
    toDeskViews([s], true).then((v) => v[0]),
    planFileUrl(s.plan_sets.file_path),
    s.supersedes_sheet_id ? getSheetCtx(s.supersedes_sheet_id).then((p) => toDeskViews([p], true).then((v) => v[0])).catch(() => null) : Promise.resolve(null),
  ]);
  const ex = (extra.data ?? {}) as { assist?: unknown; page_width?: number | null; page_height?: number | null };
  return {
    sheet: view,
    assist: normalizeAssist(ex.assist),
    scaleText: s.scale_text,
    page: ex.page_width && ex.page_height ? { width: Number(ex.page_width), height: Number(ex.page_height) } : null,
    setFileUrl: fileUrl,
    pageIndex: s.page_index,
    previous,
  };
}

/** Estimator opens a sheet: queued -> in_progress (a sheet Claude already took off stays in `review`). Idempotent. */
export async function startSheet(sheetId: string) {
  const s = await getSheetCtx(sheetId);
  if (!s.trade_relevant || s.status === "excluded") throw new HttpError(409, "This sheet has no drywall or paint work, so it is not in the queue.", { code: "not_billable" });
  if (!s.due_at) throw new HttpError(409, "The customer has not submitted this sheet yet.", { code: "not_submitted" });
  if (s.status === "delivered" || s.status === "credited") throw new HttpError(409, "This sheet was already delivered.", { code: "already_delivered" });
  if (s.status === "unchanged") throw new HttpError(409, "This replaced sheet has no visible change, so there is nothing to re-measure.", { code: "unchanged" });
  if (s.status === "queued") {
    await db().from("sheets").update({ status: "in_progress" }).eq("id", sheetId).eq("status", "queued");
    await refreshJobStatus(s.job_id);
  }
  const fresh = await getSheetCtx(sheetId);
  return (await toDeskViews([fresh], true))[0];
}

/** Customer registers the PNG render (and thumbnail) of a sheet after uploading it to the renders bucket. */
export async function registerRender(ws: WorkspaceRow, sheetId: string, input: { imagePath: string; thumbPath?: string | null }) {
  const s = await getOwnSheet(ws, sheetId);
  assertOwnPath(input.imagePath, ws.id, s.job_id, "image");
  if (input.thumbPath) assertOwnPath(input.thumbPath, ws.id, s.job_id, "thumbnail");
  const { error } = await db()
    .from("sheets")
    .update({ image_path: input.imagePath, thumb_path: input.thumbPath ?? null })
    .eq("id", sheetId);
  if (error) throw new Error(`render update failed: ${error.message}`);
  return sheetView(await getSheetCtx(sheetId));
}

export type ChangeInput = {
  boxes: { x: number; y: number; w: number; h: number }[];
  ratio: number;
  width: number;
  height: number;
  visiblyChanged: boolean;
  oldCropPath?: string | null;
  newCropPath?: string | null;
};

const sameBoxes = (a: ChangeInput["boxes"], b: ChangeInput["boxes"]) =>
  a.length === b.length && a.every((x, i) => x.x === b[i].x && x.y === b[i].y && x.w === b[i].w && x.h === b[i].h);

/**
 * Customer registers the pixel diff of a replaced sheet against its previous version.
 * Asks the AI to describe the change from the two crops; a replaced sheet with no visible change becomes
 * "unchanged" (not billed, shown as a $0 bill line).
 */
export async function registerChange(ws: WorkspaceRow, sheetId: string, inputRaw: ChangeInput, deps: Deps = defaultDeps) {
  const s = await getOwnSheet(ws, sheetId);
  // A noisy diff can report hundreds of regions: keep the 300 largest, which is plenty to draw and to describe.
  const input: ChangeInput =
    inputRaw.boxes.length > 300 ? { ...inputRaw, boxes: [...inputRaw.boxes].sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 300) } : inputRaw;
  if (s.kind !== "revised") throw new HttpError(409, "Only sheets replaced in an addendum have a change to compare.", { code: "not_revised" });
  if (input.oldCropPath) assertOwnPath(input.oldCropPath, ws.id, s.job_id, "crop");
  if (input.newCropPath) assertOwnPath(input.newCropPath, ws.id, s.job_id, "crop");

  const prev = s.change;
  let summary: string | null = null;
  let summarySource: "ai" | "fallback" = "fallback";
  if (input.visiblyChanged && input.boxes.length) {
    const reuse =
      prev?.summary && prev.summarySource === "ai" && sameBoxes(prev.boxes ?? [], input.boxes) && prev.newCropPath === (input.newCropPath ?? null);
    if (reuse) {
      summary = prev!.summary;
      summarySource = "ai";
    } else if (input.oldCropPath || input.newCropPath) {
      try {
        const [oldPng, newPng] = await Promise.all([downloadBase64("renders", input.oldCropPath), downloadBase64("renders", input.newCropPath)]);
        if (!oldPng && !newPng) throw new Error("crops could not be read from storage");
        const text = await withTimeout(
          deps.ai.aiChangeSummary({ sheetNumber: s.sheet_number ?? `Page ${s.page_index + 1}`, title: s.title, oldPngBase64: oldPng, newPngBase64: newPng, boxes: input.boxes }),
          45_000,
          "AI change summary",
        );
        if (typeof text === "string" && text.trim()) {
          summary = text.trim().slice(0, 800);
          summarySource = "ai";
        }
      } catch (err) {
        console.warn("[data] aiChangeSummary failed, using fallback:", errorText(err));
      }
    }
  }
  if (!summary) summary = describeChange(input);

  const change: StoredChange = {
    boxes: input.boxes,
    ratio: input.ratio,
    width: input.width,
    height: input.height,
    visiblyChanged: input.visiblyChanged,
    summary,
    summarySource,
    oldCropPath: input.oldCropPath ?? null,
    newCropPath: input.newCropPath ?? null,
    checkedAt: new Date().toISOString(),
  };
  const patch: Partial<SheetRow> = { change };
  if (s.trade_relevant) {
    if (!input.visiblyChanged && isOpenStatus(s.status)) patch.status = "unchanged";
    if (input.visiblyChanged && s.status === "unchanged") patch.status = "queued";
  }
  const { error } = await db().from("sheets").update(patch).eq("id", sheetId);
  if (error) throw new Error(`change update failed: ${error.message}`);
  if (patch.status) await refreshJobStatus(s.job_id);
  return { sheet: await sheetView(await getSheetCtx(sheetId)), summarySource };
}

/** Customer overrides the relevance call on a sheet before submitting it (pay only for what they need). */
export async function setRelevance(ws: WorkspaceRow, sheetId: string, tradeRelevant: boolean) {
  const s = await getOwnSheet(ws, sheetId);
  if (s.kind === "narrative") throw new HttpError(409, "This page is addendum or specification text, not a drawing.", { code: "narrative" });
  if (s.due_at || !(s.status === "queued" || s.status === "excluded")) {
    throw new HttpError(409, "This sheet was already sent to the desk, so it can no longer be changed.", { code: "already_submitted" });
  }
  const { error } = await db()
    .from("sheets")
    .update({
      trade_relevant: tradeRelevant,
      status: tradeRelevant ? "queued" : "excluded",
      relevance_reason: tradeRelevant ? "You included this sheet." : "You excluded this sheet.",
    })
    .eq("id", sheetId)
    .is("due_at", null);
  if (error) throw new Error(`relevance update failed: ${error.message}`);
  await refreshJobStatus(s.job_id);
  return sheetView(await getSheetCtx(sheetId));
}
