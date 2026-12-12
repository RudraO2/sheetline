// Shared types used across UI, API routes and libraries. Owner: lead. Request changes in docs/requests.md.

export type Meter = "sheets_taken_off" | "sheets_revised" | "rush_sheets";

export type Address = {
  line1: string;
  line2?: string;
  city: string;
  state: string;
  postal_code: string;
  country: string; // ISO 2-letter, never "IN"
};

export type WorkspaceStatus = "new" | "quoted" | "active" | "paused";
export type Tier = "prepaid" | "trusted";

export type WorkspaceView = {
  id: string;
  companyName: string;
  contactName: string | null;
  email: string | null;
  address: Partial<Address>;
  status: WorkspaceStatus;
  tier: Tier;
  thresholdCapCents: number | null;
  budgetSheets: number | null;
  stripeCustomerId: string | null;
  stripeTestClockId: string | null;
  quote: { id: string | null; status: string | null; pdfUrl: string | null };
  subscriptionId: string | null;
  card: { brand: string | null; last4: string | null } | null;
  trialGranted: boolean;
  paidInvoices: number;
  /** Billing country (ISO 2-letter, never IN): address.country. */
  country: string;
  /** Billing currency, lowercase ISO ("usd", "gbp", ...). Fixed once the rate card is accepted. */
  currency: string;
  /** Takeoff units: imperial (ft, SF, gal) or metric (m, m², L). */
  unitSystem: "imperial" | "metric";
  /** Demo persona that created the workspace: "us" (Lone Star Drywall) or "uk" (Manchester plasterboard). */
  persona: string | null;
};

// ---------- PDF / AI ----------

/** Text pulled from one PDF page in the browser (pdfjs). Coordinates are PDF points, origin bottom-left. */
export type PageText = {
  pageIndex: number;
  width: number; // page width in points
  height: number;
  items: { str: string; x: number; y: number; w: number; h: number }[];
};

export type SheetIndexEntry = {
  pageIndex: number;
  sheetNumber: string | null; // e.g. "AE101"
  title: string | null; // e.g. "FIRST FLOOR PLAN"
  revision: string; // "0" when none
  revisionDate: string | null;
  discipline:
    | "general"
    | "civil"
    | "architectural"
    | "interiors"
    | "structural"
    | "mechanical"
    | "electrical"
    | "plumbing"
    | "fire_protection"
    | "demolition"
    | "narrative"
    | "other";
  tradeRelevant: boolean; // matters for drywall / paint takeoff
  relevanceReason: string; // one plain sentence
  scaleText: string | null; // e.g. 1/8" = 1'-0"
  isNarrative: boolean; // addendum text page, spec page, cover letter
};

export type AddendumParse = {
  addendumNumber: number | null;
  issuedDate: string | null;
  replaced: { sheetNumber: string; quote: string }[]; // sheets the architect replaced/revised, with their words
  added: { sheetNumber: string; quote: string }[];
  deleted: { sheetNumber: string; quote: string }[];
  specOnly: boolean; // true when no drawing sheet changes
  otherChanges: string[]; // spec sections, bid date moves, clarifications
  summary: string; // two plain sentences
};

export type DiffBox = { x: number; y: number; w: number; h: number }; // in render pixels

export type SheetChange = {
  boxes: DiffBox[];
  ratio: number; // changed pixels / total
  width: number; // render width the boxes refer to
  height: number;
  summary: string | null; // AI description of what changed
  visiblyChanged: boolean;
};

export type TakeoffSuggestion = {
  item: string; // "Partition type A: 3-5/8in metal stud, 1 layer 5/8in GWB each side"
  unit: "LF" | "SF" | "EA" | "BOARDS" | "GAL" | "M" | "M2" | "L";
  qty: number | null; // null when the estimator must measure
  basis: string; // where it came from: "14 door tags found: 101A, 101B, ..."
  confidence: "high" | "medium" | "low";
};

export type QuantityInput = {
  item: string;
  unit: string;
  qty: number;
  source: "ai" | "estimator";
  meta?: Record<string, unknown>;
};

// ---------- Views ----------

/**
 * Sheet status. `review`: Claude Sonnet 5.5 finished the takeoff and the sheet waits for an estimator to proofread
 * and approve it (approving = delivery, the billable moment).
 */
export type SheetStatus = "excluded" | "queued" | "in_progress" | "review" | "delivered" | "unchanged" | "credited";

/**
 * State of the automatic takeoff on one sheet revision.
 * waiting: submitted, the drawing image is not stored yet (or the run has not been picked up).
 * running: Claude is reading the sheet. done: quantities saved. failed: error says why; the desk can retry or measure by hand.
 */
export type AiTakeoffView = {
  status: "waiting" | "running" | "done" | "failed";
  model: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  attempts: number;
  wallHeightFt: number | null;
  /** Metric runs: the same wall height in metres. */
  wallHeightM?: number | null;
  /** Units Claude took the sheet off in (the workspace's units at the time). */
  units?: "imperial" | "metric";
  wallHeightBasis: string | null;
  notes: string[];
};

/** One delivered or proposed quantity line, with who produced it. */
export type QuantityView = {
  item: string;
  unit: string;
  qty: number;
  source: string; // "ai" (Claude, untouched) | "estimator" (added or changed by the reviewer)
  /** "claude" when Claude produced the line (even if the reviewer then changed it), "reviewer" when a person added it. */
  by?: "claude" | "reviewer";
  edited?: boolean;
  basis?: string | null;
  confidence?: "high" | "medium" | "low" | null;
  derived?: boolean; // worked out from other lines (boards, studs, track, paint) with src/lib/takeoff
  original?: { item: string; unit: string; qty: number } | null; // Claude's value before the reviewer changed it
  model?: string | null;
  /** How a Claude line hangs together with others (partition inputs, derived quantity), so the desk can re-derive. */
  calc?: QuantityCalc | null;
};

export type QuantityCalc = {
  category?: string;
  partition?: { type: string; faces: number; layersPerFace: number; paintFaces: number };
  derived?: boolean;
  derivedFrom?: string;
  calc?: "board_sf" | "boards" | "studs" | "track" | "paint_sf" | "primer" | "finish";
  wallHeightFt?: number;
  wallHeightM?: number;
};

export type SheetView = {
  id: string;
  setId: string;
  setKind: "base" | "addendum";
  setSeq: number;
  pageIndex: number;
  sheetNumber: string | null;
  title: string | null;
  revision: string;
  discipline: string | null;
  tradeRelevant: boolean;
  relevanceReason: string | null;
  kind: "base" | "revised" | "added" | "narrative";
  status: SheetStatus;
  architectQuote: string | null;
  change: SheetChange | null;
  imageUrl: string | null;
  thumbUrl: string | null;
  scaleText: string | null;
  dueAt: string | null;
  /** When the customer sent the sheet to the desk (sandbox clock time, like dueAt and deliveredAt). */
  submittedAt?: string | null;
  deliveredAt: string | null;
  late: boolean;
  billedMeter: "sheets_taken_off" | "sheets_revised" | null;
  priceCents: number | null;
  quantities: QuantityView[];
  /** The automatic Claude takeoff of this sheet revision. null for sheets that never go to the desk. */
  ai: AiTakeoffView | null;
};

export type JobView = {
  id: string;
  name: string;
  location: string | null;
  bidDueAt: string | null;
  rush: boolean;
  status: string;
  estimateCents: number | null;
  sheetCounts: { total: number; relevant: number; delivered: number; revised: number };
  createdAt: string;
  /** Billing currency of the workspace (money fields of this job are in it). */
  currency?: string;
  /** Takeoff units of the workspace. */
  unitSystem?: "imperial" | "metric";
  /** Billing country of the workspace (trade wording: drywall/plasterboard, addendum/tender addendum). */
  country?: string;
};

export type JobDetailView = JobView & {
  sets: {
    id: string;
    kind: "base" | "addendum";
    seq: number;
    fileName: string | null;
    pages: number | null;
    status: string;
    narrative: AddendumParse | null;
    fileUrl: string | null;
  }[];
  sheets: SheetView[];
  billLines: { label: string; sheets: string[]; meter: Meter | null; cents: number; note?: string }[];
};

export type DeskSheetView = SheetView & {
  jobId: string;
  jobName: string;
  companyName: string;
  bidDueAt: string | null;
  rush: boolean;
  currency?: string;
  unitSystem?: "imperial" | "metric";
  country?: string;
};

export type BillingView = {
  /** Billing currency: every *Cents field below is in its minor unit. */
  currency?: string;
  tier: Tier;
  thresholdCapCents: number | null;
  period: { start: string | null; end: string | null; clockTime: string | null };
  usage: { meter: Meter; label: string; quantity: number }[]; // this period, from our ledger
  stripeUsage: { meter: Meter; quantity: number }[] | null; // meter event summaries (may lag)
  credits: { availableCents: number; ledgerCents: number; grants: { id: string; name: string; category: string; amountCents: number; remainingCents: number | null; expiresAt: string | null }[] };
  preview: {
    totalCents: number;
    subtotalCents: number;
    creditsAppliedCents: number;
    lines: { description: string; quantity: number | null; amountCents: number }[];
  } | null;
  invoices: { id: string; number: string | null; status: string; totalCents: number; amountPaidCents: number; hostedUrl: string | null; pdfUrl: string | null; periodStart: string | null; periodEnd: string | null; creditNotes: { id: string; amountCents: number; reason: string | null }[] }[];
  budget: { sheets: number | null; alertId: string | null; usedSheets: number; triggered: boolean };
  events: { id: string; type: string; summary: string | null; receivedAt: string }[];
};
