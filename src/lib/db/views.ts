// Row -> view mapping for sheets and jobs, plus the shared loaders the views need. Owner: Data. Server only.
import "server-only";
import { db } from "./client";
import { signPaths, planFileUrl } from "./storage";
import { periodStart, usedThisPeriod } from "./usage";
import { SET_COLS, SHEET_COLS, type CreditRow, type JobRow, type PlanSetRow, type QuantityRow, type SheetRow, type StoredChange, type UsageEventRow } from "./rows";
import type { AiTakeoffView, DeskSheetView, JobDetailView, JobView, QuantityCalc, QuantityView, SheetChange, SheetView } from "../types";
import { addendumNumber, buildBillLines, type BillLine, type BillSet } from "../domain/bill";
import { DONE_STATUSES, isOpenStatus } from "../domain/jobs";
import { rateCard, toCurrency } from "../domain/pricing";

/** Billing currency of a workspace (usd when unknown). */
async function workspaceCurrency(workspaceId: string): Promise<string> {
  const { data } = await db().from("workspaces").select("currency").eq("id", workspaceId).maybeSingle();
  return toCurrency((data as { currency: string | null } | null)?.currency);
}

/** Fetch every row of a query in pages of 1000 (PostgREST caps a single response). */
export async function selectAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  pageSize = 1000,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < pageSize) break;
  }
  return out;
}

export type SetLite = Pick<PlanSetRow, "id" | "job_id" | "kind" | "seq" | "file_path" | "file_name" | "pages" | "narrative" | "status" | "error" | "created_at"> & {
  index_source: string | null;
};

export const SET_LITE_COLS = "id, job_id, kind, seq, file_path, file_name, pages, narrative, status, error, created_at, index_source:ai_index->>source";

/** Extra fields on SheetView the UI can use (not yet in types.ts; requested in docs/requests.md). */
export type SheetViewX = SheetView & {
  rush: boolean;
  submittedAt: string | null;
  supersedesSheetId: string | null;
  revisionDate: string | null;
  addendumNumber: number | null;
};

export type DeskSheetViewX = DeskSheetView & SheetViewX;

type QtyLite = Pick<QuantityRow, "sheet_id" | "item" | "unit" | "qty" | "source"> & { meta?: Record<string, unknown> | null };

/** Columns of quantities the views read (meta carries who produced the line and Claude's original value). */
export const QTY_COLS = "sheet_id, item, unit, qty, source, meta, created_at";

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

/** Quantity row -> view line: who produced it (Claude or the reviewer), its basis and Claude's original value. */
export function toQuantityView(q: QtyLite): QuantityView {
  const m = (q.meta ?? {}) as Record<string, unknown>;
  const orig = m.original as { item?: unknown; unit?: unknown; qty?: unknown } | null | undefined;
  const by = m.by === "claude" || m.by === "reviewer" ? m.by : q.source === "ai" ? "claude" : "reviewer";
  const conf = m.confidence === "high" || m.confidence === "medium" || m.confidence === "low" ? m.confidence : null;
  return {
    item: q.item,
    unit: q.unit,
    qty: Number(q.qty),
    source: q.source,
    by,
    edited: Boolean(m.edited),
    basis: str(m.basis) ?? str(m.rule),
    confidence: conf,
    derived: Boolean(m.derived),
    original:
      orig && typeof orig === "object" && orig.qty !== undefined
        ? { item: String(orig.item ?? q.item), unit: String(orig.unit ?? q.unit), qty: Number(orig.qty) }
        : null,
    model: str(m.model),
    calc:
      by === "claude"
        ? {
            category: str(m.category) ?? undefined,
            partition: (m.partition as QuantityCalc["partition"]) ?? undefined,
            derived: Boolean(m.derived),
            derivedFrom: str(m.derivedFrom) ?? undefined,
            calc: (str(m.calc) as QuantityCalc["calc"]) ?? undefined,
            wallHeightFt: typeof m.wallHeightFt === "number" ? m.wallHeightFt : undefined,
            wallHeightM: typeof m.wallHeightM === "number" ? m.wallHeightM : undefined,
          }
        : null,
  };
}

/** The automatic takeoff state of a sheet, for sheets that are (or were) at the desk. */
export function toAiView(s: SheetRow): AiTakeoffView | null {
  if (!s.trade_relevant || s.kind === "narrative") return null;
  if (!s.due_at && !s.ai_status) return null;
  const sum = s.ai_summary;
  const status: AiTakeoffView["status"] = s.ai_status ?? "waiting";
  return {
    status,
    model: s.ai_model,
    startedAt: s.ai_started_at,
    finishedAt: s.ai_finished_at,
    error: s.ai_error,
    attempts: Number(s.ai_attempts) || 0,
    wallHeightFt: sum?.wallHeightFt ?? null,
    wallHeightM: sum?.wallHeightM ?? null,
    units: sum?.units === "metric" ? "metric" : "imperial",
    wallHeightBasis: sum?.wallHeightBasis ?? null,
    notes: Array.isArray(sum?.notes) ? sum!.notes : [],
  };
}

export function toSheetChange(c: StoredChange | null): SheetChange | null {
  if (!c || !Array.isArray(c.boxes)) return null;
  return {
    boxes: c.boxes,
    ratio: Number(c.ratio) || 0,
    width: Number(c.width) || 0,
    height: Number(c.height) || 0,
    summary: c.summary ?? null,
    visiblyChanged: Boolean(c.visiblyChanged),
  };
}

export function toSheetView(
  s: SheetRow,
  ctx: {
    set: { kind: "base" | "addendum"; seq: number; narrative?: PlanSetRow["narrative"] } | undefined;
    urls: Map<string, string>;
    quantities: QtyLite[];
    pendingPrice?: number | null;
  },
): SheetViewX {
  const done = DONE_STATUSES.includes(s.status);
  const pending = s.trade_relevant && isOpenStatus(s.status);
  const priceCents = done ? s.price_cents : pending ? ctx.pendingPrice ?? null : 0;
  return {
    id: s.id,
    setId: s.set_id,
    setKind: ctx.set?.kind ?? "base",
    setSeq: ctx.set?.seq ?? 0,
    pageIndex: s.page_index,
    sheetNumber: s.sheet_number,
    title: s.title,
    revision: s.revision,
    discipline: s.discipline,
    tradeRelevant: s.trade_relevant,
    relevanceReason: s.relevance_reason,
    kind: s.kind,
    status: s.status,
    architectQuote: s.architect_quote,
    change: toSheetChange(s.change),
    imageUrl: s.image_path ? ctx.urls.get(s.image_path) ?? null : null,
    thumbUrl: s.thumb_path ? ctx.urls.get(s.thumb_path) ?? null : s.image_path ? ctx.urls.get(s.image_path) ?? null : null,
    scaleText: s.scale_text,
    dueAt: s.due_at,
    deliveredAt: s.delivered_at,
    late: s.late,
    billedMeter: done ? s.billed_meter : null,
    priceCents,
    quantities: ctx.quantities.map(toQuantityView),
    ai: toAiView(s),
    rush: s.rush,
    submittedAt: s.submitted_at,
    supersedesSheetId: s.supersedes_sheet_id,
    revisionDate: s.revision_date,
    addendumNumber: ctx.set?.kind === "addendum" ? addendumNumber({ id: "", kind: "addendum", seq: ctx.set.seq, narrative: ctx.set.narrative ?? null }) : null,
  };
}

function countSheets(sheets: SheetRow[]): JobView["sheetCounts"] {
  return {
    total: sheets.filter((s) => s.kind !== "narrative").length,
    relevant: sheets.filter((s) => s.trade_relevant).length,
    delivered: sheets.filter((s) => s.status === "delivered" || s.status === "credited").length,
    revised: sheets.filter((s) => s.kind === "revised").length,
  };
}

function toJobView(job: JobRow, sheets: SheetRow[], hasSets: boolean, totalCents: number | null): JobView {
  return {
    id: job.id,
    name: job.name,
    location: job.location,
    bidDueAt: job.bid_due_at,
    rush: job.rush,
    status: job.status,
    estimateCents: hasSets ? totalCents : null,
    sheetCounts: countSheets(sheets),
    createdAt: job.created_at,
  };
}

/** Everything bill lines need for a set of jobs, in four queries. */
async function loadJobData(workspaceId: string, jobIds: string[]) {
  if (!jobIds.length) return { sets: [] as SetLite[], sheets: [] as SheetRow[], usage: [] as UsageEventRow[], credits: [] as CreditRow[] };
  const [sets, sheets, usage, credits] = await Promise.all([
    selectAll<SetLite>((a, b) => db().from("plan_sets").select(SET_LITE_COLS).in("job_id", jobIds).order("seq").order("id").range(a, b)),
    selectAll<SheetRow>((a, b) => db().from("sheets").select(SHEET_COLS).in("job_id", jobIds).order("page_index").order("id").range(a, b)),
    selectAll<UsageEventRow>((a, b) =>
      db().from("usage_events").select("id, sheet_id, job_id, meter, price_cents, identifier, stripe_status, occurred_at").eq("workspace_id", workspaceId).in("job_id", jobIds).order("id").range(a, b),
    ),
    selectAll<CreditRow>((a, b) =>
      db().from("credits").select("id, sheet_id, job_id, meter, amount_cents, stripe_status, kind, created_at").eq("workspace_id", workspaceId).eq("kind", "late").in("job_id", jobIds).order("id").range(a, b),
    ),
  ]);
  return { sets, sheets, usage, credits };
}

function billFor(job: JobRow, data: Awaited<ReturnType<typeof loadJobData>>, used: number, currency: string) {
  const sets = data.sets.filter((s) => s.job_id === job.id);
  const sheets = data.sheets.filter((s) => s.job_id === job.id);
  const bill = buildBillLines({
    jobRush: job.rush,
    sets: sets.map((s): BillSet => ({ id: s.id, kind: s.kind, seq: s.seq, narrative: s.narrative })),
    sheets,
    usage: data.usage.filter((u) => u.job_id === job.id),
    credits: data.credits.filter((c) => c.job_id === job.id),
    usedThisPeriod: used,
    currency,
  });
  return { sets, sheets, bill };
}

export async function listJobViews(workspaceId: string): Promise<JobView[]> {
  const { data, error } = await db().from("jobs").select("*").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error(`jobs list failed: ${error.message}`);
  const jobs = (data ?? []) as JobRow[];
  const [jd, used, currency] = await Promise.all([loadJobData(workspaceId, jobs.map((j) => j.id)), usedThisPeriod(workspaceId), workspaceCurrency(workspaceId)]);
  return jobs.map((job) => {
    const { sets, sheets, bill } = billFor(job, jd, used, currency);
    return { ...toJobView(job, sheets, sets.length > 0, bill.totalCents), currency };
  });
}

export type JobDetailViewX = Omit<JobDetailView, "sheets" | "billLines" | "sets"> & {
  sets: (JobDetailView["sets"][number] & { indexSource: string | null; error: string | null; addendumNumber: number | null })[];
  sheets: SheetViewX[];
  billLines: BillLine[];
  bill: { billedCents: number; pendingCents: number; creditCents: number; totalCents: number };
  unsubmitted: { sheets: number; estimateCents: number };
  usedThisPeriod: number;
};

export async function buildJobDetail(job: JobRow): Promise<JobDetailViewX> {
  const since = await periodStart(job.workspace_id);
  const [jd, used, qtys, currency] = await Promise.all([
    loadJobData(job.workspace_id, [job.id]),
    usedThisPeriod(job.workspace_id, "sheets_taken_off", since),
    selectAll<QtyLite & { sheets: unknown }>((a, b) =>
      db().from("quantities").select(`${QTY_COLS}, sheets!inner(job_id)`).eq("sheets.job_id", job.id).order("created_at").order("id").range(a, b),
    ),
    workspaceCurrency(job.workspace_id),
  ]);
  const { sets, sheets, bill } = billFor(job, jd, used, currency);
  const setById = new Map(sets.map((s) => [s.id, s]));
  const ordered = [...sheets].sort((a, b) => (setById.get(a.set_id)?.seq ?? 0) - (setById.get(b.set_id)?.seq ?? 0) || a.page_index - b.page_index);

  const [urls, fileUrls] = await Promise.all([
    signPaths("renders", ordered.flatMap((s) => [s.image_path, s.thumb_path])),
    Promise.all(sets.map((s) => planFileUrl(s.file_path))),
  ]);
  // The customer sees quantities only once a person approved the sheet (Claude's unreviewed numbers stay at the desk).
  const doneIds = new Set(sheets.filter((s) => DONE_STATUSES.includes(s.status)).map((s) => s.id));
  const qBySheet = new Map<string, QtyLite[]>();
  for (const q of qtys) if (doneIds.has(q.sheet_id)) qBySheet.set(q.sheet_id, [...(qBySheet.get(q.sheet_id) ?? []), q]);

  const unsub = ordered.filter((s) => s.trade_relevant && s.status === "queued" && !s.due_at);
  const unsubCents = unsub.reduce((sum, s) => sum + (bill.pendingPrice.get(s.id) ?? 0) + (job.rush ? rateCard(currency).rushCents : 0), 0);

  return {
    ...toJobView(job, sheets, sets.length > 0, bill.totalCents),
    currency,
    sets: sets.map((s, i) => ({
      id: s.id,
      kind: s.kind,
      seq: s.seq,
      fileName: s.file_name,
      pages: s.pages,
      status: s.status,
      narrative: s.narrative,
      fileUrl: fileUrls[i],
      indexSource: s.index_source,
      error: s.error,
      addendumNumber: s.kind === "addendum" ? addendumNumber({ id: s.id, kind: s.kind, seq: s.seq, narrative: s.narrative }) : null,
    })),
    sheets: ordered.map((s) =>
      toSheetView(s, { set: setById.get(s.set_id), urls, quantities: qBySheet.get(s.id) ?? [], pendingPrice: bill.pendingPrice.get(s.id) ?? null }),
    ),
    billLines: bill.lines,
    bill: { billedCents: bill.billedCents, pendingCents: bill.pendingCents, creditCents: bill.creditCents, totalCents: bill.totalCents },
    unsubmitted: { sheets: unsub.length, estimateCents: unsubCents },
    usedThisPeriod: used,
  };
}

export async function loadSetsLite(jobId: string): Promise<SetLite[]> {
  const { data, error } = await db().from("plan_sets").select(SET_LITE_COLS).eq("job_id", jobId).order("seq");
  if (error) throw new Error(`sets load failed: ${error.message}`);
  return (data ?? []) as unknown as SetLite[];
}

export { SET_COLS };
