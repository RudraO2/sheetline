// Typed fetch helpers for every route in docs/SPEC.md. Browser only (relative URLs, session cookie).
// Routes answer { ok: true, ...data } or { ok: false, error } with a status code.
import type {
  Address,
  BillingView,
  DeskSheetView,
  JobDetailView,
  JobView,
  Meter,
  PageText,
  QuantityInput,
  SheetChange,
  SheetView,
  TakeoffSuggestion,
  WorkspaceView,
} from "@/lib/types";
import { noteClockNow } from "./clock";

export class ApiError extends Error {
  readonly status: number;
  readonly body: Record<string, unknown> | null;
  constructor(message: string, status: number, body: Record<string, unknown> | null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
  /** True when the route does not exist yet or the method is not wired. */
  get notReady() {
    return this.status === 404 || this.status === 405 || this.status === 501;
  }
}

type Json = Record<string, unknown>;

export async function call<T = Json>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError("Could not reach the server. Check your connection and try again.", 0, null);
  }
  let json: Json | null = null;
  const text = await res.text();
  if (text) {
    try {
      json = JSON.parse(text) as Json;
    } catch {
      json = null;
    }
  }
  if (!res.ok || (json && json.ok === false)) {
    const fallback =
      res.status === 404
        ? `${path} is not available yet.`
        : res.status === 401
          ? "No workspace in this browser yet."
          : `Request failed (${res.status}).`;
    const message = json && typeof json.error === "string" && json.error ? json.error : fallback;
    throw new ApiError(message, res.status, json);
  }
  if (!json) throw new ApiError(`${path} returned an empty or non-JSON answer.`, res.status, null);
  if (json && typeof json.clockNow === "string") noteClockNow(json.clockNow);
  return json as T;
}

export const errorMessage = (e: unknown) =>
  e instanceof Error ? e.message : typeof e === "string" ? e : "Something went wrong.";

// ---------- Workspace, quote, checkout ----------

export type WorkspaceResponse = { workspace: WorkspaceView; setupError?: string | null; clockNow?: string | null };

export const getWorkspace = () => call<WorkspaceResponse>("GET", "/api/workspace");

/** Retries the Stripe customer + test clock + quote creation after /start failed (?setup_error=1). */
export const retryStripeSetup = () => call<{ workspace: WorkspaceView; alreadySetUp?: boolean }>("POST", "/api/workspace/stripe-retry", {});

export const patchWorkspace = (input: {
  companyName?: string;
  contactName?: string | null;
  email?: string;
  address?: Address;
  unitSystem?: "imperial" | "metric";
}) =>
  call<{
    workspace: WorkspaceView;
    stripeSynced?: boolean;
    stripeError?: string | null;
    /** The new country moved the billing currency (only before the rate card is accepted). */
    currencyChanged?: boolean;
    /** The rate card is accepted, so the currency stays as it is. */
    currencyLocked?: boolean;
  }>("PATCH", "/api/workspace", input);

export const acceptQuote = () => call<{ subscriptionId: string | null }>("POST", "/api/quote/accept", {});

export const startCardSetup = () => call<{ url: string }>("POST", "/api/checkout/setup", {});

export const startPackCheckout = (packs = 1) => call<{ url: string }>("POST", "/api/checkout/pack", { packs });

export const completeCheckout = (sessionId: string) => call<Json>("POST", "/api/checkout/complete", { sessionId });

export const openPortal = () => call<{ url: string }>("POST", "/api/portal", {});

export const QUOTE_PDF_URL = "/api/quote/pdf";

// ---------- Billing ----------

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Accepts { ok, ...BillingView } or { ok, billing: BillingView } and fills missing lists. */
export function normalizeBilling(json: unknown): BillingView {
  const raw = ((json as Json)?.billing ?? json) as Partial<BillingView>;
  const credits = (raw.credits ?? {}) as Partial<BillingView["credits"]>;
  const budget = (raw.budget ?? {}) as Partial<BillingView["budget"]>;
  return {
    tier: raw.tier ?? "prepaid",
    thresholdCapCents: raw.thresholdCapCents ?? null,
    period: raw.period ?? { start: null, end: null, clockTime: null },
    usage: arr(raw.usage),
    stripeUsage: raw.stripeUsage == null ? null : arr(raw.stripeUsage),
    credits: {
      ...credits,
      availableCents: credits.availableCents ?? 0,
      ledgerCents: credits.ledgerCents ?? 0,
      grants: arr(credits.grants),
    },
    preview: raw.preview ? { ...raw.preview, lines: arr(raw.preview.lines) } : null,
    invoices: arr<BillingView["invoices"][number]>(raw.invoices).map((i) => ({ ...i, creditNotes: arr(i.creditNotes) })),
    budget: {
      ...budget,
      sheets: budget.sheets ?? null,
      alertId: budget.alertId ?? null,
      usedSheets: budget.usedSheets ?? 0,
      triggered: budget.triggered ?? false,
    },
    events: arr(raw.events),
    // Extra fields the Stripe route already sends (docs/requests.md asks Lead to type them on BillingView).
    ...({ trust: (raw as { trust?: unknown }).trust ?? null, clockNow: (raw as { clockNow?: unknown }).clockNow ?? null } as object),
  };
}

/** Trust rule as the billing answer gives it: `paidInvoices` is the count that moves the tier (pack receipts excluded). */
export type BillingTrust = { tier?: string; paidInvoices?: number; capCents?: number | null; rule?: string | null };
export const billingTrust = (b: BillingView | undefined): BillingTrust | null =>
  ((b as (BillingView & { trust?: BillingTrust | null }) | undefined)?.trust ?? null);

export const getBilling = async () => normalizeBilling(await call("GET", "/api/billing"));

export const setBudget = (sheets: number) => call<{ alertId: string | null }>("POST", "/api/billing/budget", { sheets });

// ---------- Demo console ----------

export type ClockStatus = {
  id: string | null;
  status: string | null; // "ready" | "advancing" | "internal_failure" | ...
  frozenTime: string | null; // ISO
  periodStart: string | null;
  periodEnd: string | null;
  raw: Json;
};

const isoFrom = (v: unknown): string | null => {
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === "string" && v) return Number.isNaN(Date.parse(v)) ? null : new Date(v).toISOString();
  return null;
};

/** Reads the clock answer whatever its exact nesting: { clock: {...}, period } or flat fields. */
export function normalizeClock(json: unknown): ClockStatus {
  const j = (json ?? {}) as Json;
  const c = ((j.clock ?? j.testClock ?? j) as Json) || {};
  const p = ((j.period ?? c.period ?? {}) as Json) || {};
  return {
    id: (c.id as string) ?? (j.testClockId as string) ?? null,
    status: (c.status as string) ?? (j.status as string) ?? null,
    frozenTime: isoFrom(c.frozenTime ?? c.frozen_time ?? j.frozenTime ?? j.clockTime),
    periodStart: isoFrom(p.start ?? j.periodStart ?? j.currentPeriodStart),
    periodEnd: isoFrom(p.end ?? j.periodEnd ?? j.currentPeriodEnd),
    raw: j,
  };
}

function noted(c: ClockStatus) {
  noteClockNow(c.frozenTime);
  return c;
}

export const getClock = async () => noted(normalizeClock(await call("GET", "/api/demo/clock")));

export const closeMonth = async () => noted(normalizeClock(await call("POST", "/api/demo/clock", { action: "close_month" })));

export const resetSandbox = () =>
  call<{ workspace: WorkspaceView; clock: DemoClock["clock"]; clockNow: string | null; oldClockDeleted: boolean }>("POST", "/api/demo/reset", {});

/** GET /api/demo/clock as the Stripe route sends it (src/lib/stripe/demo.ts ClockStatus). */
export type DemoClock = {
  clock: { id: string; name: string | null; status: string; frozenTime: string | null; deletesAfter: string | null } | null;
  period: { start: string | null; end: string | null } | null;
  clockNow: string | null;
  subscription: { id: string; status: string } | null;
  lastInvoice: {
    id: string;
    number: string | null;
    status: string | null;
    totalCents: number | null;
    amountPaidCents: number | null;
    periodEnd: string | null;
    hostedUrl: string | null;
  } | null;
  canCloseMonth: boolean;
  reason: string | null;
};

export type InvoiceSummary = {
  id: string;
  number: string | null;
  status: string;
  billingReason: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  subtotalCents: number;
  creditsAppliedCents: number;
  totalCents: number;
  amountPaidCents: number;
  amountDueCents: number;
  hostedUrl: string | null;
  pdfUrl: string | null;
  finalizedAt: string | null;
  paidAt: string | null;
  lines: { description: string | null; meter: Meter | null; quantity: number | null; amountCents: number; creditsCents: number }[];
};

export type CloseMonthResult = DemoClock & {
  closedPeriod: { start: string | null; end: string | null };
  invoice: InvoiceSummary | null;
  trust: { tier: "prepaid" | "trusted"; paidInvoices: number; thresholdCapCents: number | null };
  steps: { step: string; atSeconds: number; detail?: string }[];
  warnings: string[];
  seconds: number;
  finished: boolean;
};

export const getDemoClock = () => call<DemoClock>("GET", "/api/demo/clock");

/** Moves the test clock past the period end; Stripe invoices the month and charges the card. Takes 1-2 minutes. */
export const closeMonthNow = () => call<CloseMonthResult>("POST", "/api/demo/clock", { action: "close_month" });

// ---------- Jobs, sets, sheets ----------

export const listJobs = () => call<{ jobs: JobView[] }>("GET", "/api/jobs");

export const createJob = (input: { name: string; location?: string; bidDueAt: string; rush: boolean }) =>
  call<{ job: JobView }>("POST", "/api/jobs", input);

export const getJob = (id: string) => call<{ job: JobDetailView }>("GET", `/api/jobs/${id}`);

export const patchJob = (id: string, input: { name?: string; location?: string | null; bidDueAt?: string | null; rush?: boolean }) =>
  call<{ job: JobDetailView }>("PATCH", `/api/jobs/${id}`, input);

/** Customer override before submit: include or exclude a sheet from the takeoff. */
export const patchSheet = (id: string, input: { tradeRelevant: boolean }) => call<{ sheet: SheetView }>("PATCH", `/api/sheets/${id}`, input);

/** plan → plans bucket (PDF), pagetext → plans bucket (JSON), render → renders bucket (PNG renders, thumbnails, crops). */
export type UploadKind = "plan" | "render" | "pagetext";

export const signUpload = (input: { jobId: string; fileName: string; kind: UploadKind; sheetId?: string }) =>
  call<{ path: string; signedUrl: string; token: string; bucket?: string }>("POST", "/api/uploads/sign", input);

export type RegisteredSet = {
  id: string;
  kind: "base" | "addendum";
  seq: number;
  fileName?: string | null;
  pages?: number | null;
  status?: string;
  narrative?: JobDetailView["sets"][number]["narrative"];
};

export const registerSet = (
  jobId: string,
  body: {
    kind: "base" | "addendum";
    path: string;
    fileName: string;
    pages: number;
    pagesText?: PageText[];
    pagesTextPath?: string;
  },
) => call<{ set: RegisteredSet; sheets: SheetView[] }>("POST", `/api/jobs/${jobId}/sets`, body);

export const registerRender = (sheetId: string, body: { imagePath: string; thumbPath?: string | null }) =>
  call<{ sheet: SheetView }>("POST", `/api/sheets/${sheetId}/render`, body);

export const registerChange = (
  sheetId: string,
  body: Omit<SheetChange, "summary"> & { oldCropPath?: string | null; newCropPath?: string | null },
) => call<{ sheet: SheetView; summarySource?: string }>("POST", `/api/sheets/${sheetId}/change`, body);

export type SubmitResult = { job: JobDetailView; queuedSheets: number; estimateCents: number; dueAt: string; clockNow: string };

export const submitJob = (jobId: string, input: { rush?: boolean } = {}) => call<SubmitResult>("POST", `/api/jobs/${jobId}/submit`, input);

export const expireJob = (jobId: string) =>
  call<{ job: JobDetailView; expiredSheets: number; dueAt: string; clockNow: string }>("POST", `/api/jobs/${jobId}/expire`, {});

// ---------- Desk ----------

export type DeskQueueResponse = { sheets: DeskSheetView[]; recent?: DeskSheetView[]; scope?: "mine" | "all" };

export const getDeskQueue = (scope?: "mine" | "all") =>
  call<DeskQueueResponse>("GET", scope === "all" ? "/api/desk/queue?scope=all" : "/api/desk/queue");

/** GET /api/sheets/[id]: everything the takeoff workspace needs for one sheet. */
export type DeskSheetDetail = {
  sheet: DeskSheetView & { supersedesSheetId?: string | null; addendumNumber?: number | null; revisionDate?: string | null; submittedAt?: string | null };
  assist: TakeoffSuggestion[] | null;
  scaleText: string | null;
  page: { width: number; height: number } | null; // PDF points
  setFileUrl: string | null;
  pageIndex: number;
  previous: DeskSheetView | null;
};

export const getDeskSheet = (sheetId: string) => call<DeskSheetDetail>("GET", `/api/sheets/${sheetId}`);

/** Runs Claude's automatic takeoff of a sheet again (after a failure, or for a fresh pass). It continues in the background. */
export const retryTakeoff = (sheetId: string) => call<DeskSheetDetail & { started: boolean }>("POST", `/api/sheets/${sheetId}/takeoff`, {});

/** Estimator opens a sheet: queued → in progress. Idempotent. */
export const startSheet = (sheetId: string) => call<{ sheet: DeskSheetView }>("POST", `/api/sheets/${sheetId}/start`, {});

export type AssistResponse = {
  suggestions: TakeoffSuggestion[];
  /** "ai": the model checked the lines; "heuristic": the model was not available, lines come from the text layer only. */
  source?: "ai" | "heuristic";
  model?: string | null;
  cached?: boolean;
  error?: string | null;
};

/** Takeoff suggestions for a sheet. `refresh` asks the model again instead of returning the cached answer. */
export const aiAssist = (sheetId: string, refresh = false) =>
  call<AssistResponse>("POST", "/api/ai/assist", refresh ? { sheetId, refresh: true } : { sheetId });

export type DeliveryUsage = {
  meter: Meter | string;
  identifier: string | null;
  priceCents: number | null;
  status: string | null; // "sent" | "failed" | "pending"
  error: string | null;
};

export type DeliveryResult = {
  sheetLabel: string | null;
  billed: boolean;
  duplicateOf: string | null;
  alreadyDelivered: boolean;
  deliveredAt: string | null;
  dueAt: string | null;
  late: boolean;
  lateBy: string | null;
  usage: DeliveryUsage[];
  credit: { amountCents: number; items: { meter: string; amountCents: number; status: string; stripeObjectId: string | null; stripeObjectType: string | null; error: string | null }[] } | null;
  quantities: number | null;
  sheet: SheetView | null;
  raw: Json;
};

/** Reads { delivery, sheet, job } from POST /api/sheets/[id]/deliver into one flat result. */
export function normalizeDelivery(json: unknown): DeliveryResult {
  const j = (json ?? {}) as Json;
  const d = ((j.delivery ?? j) as Json) || {};
  const stripe = (Array.isArray(d.stripe) ? d.stripe : []) as Json[];
  const statusOf = (identifier: unknown) => stripe.find((x) => x.identifier === identifier) as Json | undefined;
  const usage: DeliveryUsage[] = [];
  if (typeof d.identifier === "string") {
    const st = statusOf(d.identifier);
    usage.push({
      meter: (d.meter as string) ?? "sheets_taken_off",
      identifier: d.identifier,
      priceCents: typeof d.priceCents === "number" ? d.priceCents : null,
      status: (st?.status as string) ?? null,
      error: (st?.error as string) ?? null,
    });
  }
  const rush = d.rush as Json | null;
  if (rush && typeof rush.identifier === "string") {
    const st = statusOf(rush.identifier);
    usage.push({
      meter: "rush_sheets",
      identifier: rush.identifier,
      priceCents: typeof rush.priceCents === "number" ? rush.priceCents : null,
      status: (st?.status as string) ?? null,
      error: (st?.error as string) ?? null,
    });
  }
  const sheet = (j.sheet as SheetView) ?? null;
  return {
    sheetLabel: (d.sheetLabel as string) ?? null,
    billed: d.billed !== false,
    duplicateOf: (d.duplicateOf as string) ?? null,
    alreadyDelivered: d.alreadyDelivered === true,
    deliveredAt: (d.deliveredAt as string) ?? sheet?.deliveredAt ?? null,
    dueAt: (d.dueAt as string) ?? sheet?.dueAt ?? null,
    late: d.late === true,
    lateBy: (d.lateBy as string) ?? null,
    usage,
    credit: (d.credit as DeliveryResult["credit"]) ?? null,
    quantities: typeof d.quantities === "number" ? d.quantities : null,
    sheet,
    raw: j,
  };
}

export const deliverSheet = async (sheetId: string, quantities: QuantityInput[]) =>
  normalizeDelivery(await call("POST", `/api/sheets/${sheetId}/deliver`, { quantities }));
