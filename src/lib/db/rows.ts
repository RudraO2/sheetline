// Row types for the tables in supabase/migrations (001_core, 002_sheet_page_text, 003_core_api).
// Owner: Data. Timestamps come back from PostgREST as ISO strings.
import type { Address, AddendumParse, Meter, PageText, SheetIndexEntry, TakeoffSuggestion } from "../types";

export type WorkspaceRow = {
  id: string;
  company_name: string;
  contact_name: string | null;
  email: string | null;
  address: Partial<Address>;
  currency: string;
  unit_system: "imperial" | "metric";
  persona: string | null;
  status: "new" | "quoted" | "active" | "paused";
  tier: "prepaid" | "trusted";
  threshold_cap_cents: number | null;
  budget_sheets: number | null;
  stripe_customer_id: string | null;
  stripe_test_clock_id: string | null;
  stripe_quote_id: string | null;
  quote_status: string | null;
  quote_pdf_url: string | null;
  stripe_subscription_id: string | null;
  stripe_alert_id: string | null;
  default_payment_method: string | null;
  card_fingerprint: string | null;
  card_brand: string | null;
  card_last4: string | null;
  trial_granted: boolean;
  paid_invoices: number;
  last_seen_at: string | null;
  demo: boolean;
  stripe_setup_error: string | null;
  created_at: string;
  updated_at: string;
};

export type JobStatus = "draft" | "estimating" | "queued" | "in_takeoff" | "delivered";

export type JobRow = {
  id: string;
  workspace_id: string;
  name: string;
  location: string | null;
  bid_due_at: string | null;
  rush: boolean;
  status: JobStatus;
  estimate_cents: number | null;
  created_at: string;
  updated_at: string;
};

/** What we cache in plan_sets.ai_index. */
export type CachedIndex = {
  source: "ai" | "fallback" | "cache";
  error: string | null;
  entries: SheetIndexEntry[];
  narrativeSource?: "ai" | "fallback" | "cache" | null;
  narrativeError?: string | null;
};

export type PlanSetRow = {
  id: string;
  job_id: string;
  kind: "base" | "addendum";
  seq: number;
  file_path: string | null;
  file_name: string | null;
  pages: number | null;
  ai_index: CachedIndex | null;
  narrative: AddendumParse | null;
  status: "processing" | "ready" | "failed";
  error: string | null;
  text_hash: string | null;
  text_path: string | null;
  created_at: string;
};

export type SheetKind = "base" | "revised" | "added" | "narrative";
export type SheetStatus = "excluded" | "queued" | "in_progress" | "review" | "delivered" | "unchanged" | "credited";

/** sheets.ai_summary: sheet-level facts of the automatic takeoff. */
export type AiSummary = {
  wallHeightFt: number | null;
  /** Metric workspaces: the wall height in metres (wallHeightFt is the same height in feet). */
  wallHeightM?: number | null;
  units?: "imperial" | "metric";
  wallHeightBasis: string | null;
  wallHeightDefaulted: boolean;
  scaleUsed: string | null;
  sheetKind: string | null;
  notes: string[];
  ms: number | null;
  imageWidth: number | null;
  lines: number;
};

/** sheets.change as stored: SheetChange plus the crop paths it was computed from. */
export type StoredChange = {
  boxes: { x: number; y: number; w: number; h: number }[];
  ratio: number;
  width: number;
  height: number;
  summary: string | null;
  visiblyChanged: boolean;
  summarySource?: "ai" | "fallback";
  oldCropPath?: string | null;
  newCropPath?: string | null;
  checkedAt?: string;
};

/** Every sheets column except the heavy ones (page_text, assist). Use SHEET_COLS in list queries. */
export type SheetRow = {
  id: string;
  job_id: string;
  set_id: string;
  page_index: number;
  sheet_number: string | null;
  title: string | null;
  revision: string;
  revision_date: string | null;
  discipline: string | null;
  trade_relevant: boolean;
  relevance_reason: string | null;
  kind: SheetKind;
  status: SheetStatus;
  supersedes_sheet_id: string | null;
  architect_quote: string | null;
  change: StoredChange | null;
  image_path: string | null;
  thumb_path: string | null;
  scale_text: string | null;
  due_at: string | null;
  delivered_at: string | null;
  late: boolean;
  billed_meter: "sheets_taken_off" | "sheets_revised" | null;
  price_cents: number | null;
  rush: boolean;
  submitted_at: string | null;
  ai_status: "running" | "done" | "failed" | null;
  ai_started_at: string | null;
  ai_finished_at: string | null;
  ai_error: string | null;
  ai_model: string | null;
  ai_attempts: number;
  ai_summary: AiSummary | null;
  created_at: string;
  updated_at: string;
};

export type SheetHeavyRow = SheetRow & {
  page_text: PageText | null;
  assist: TakeoffSuggestion[] | { suggestions?: TakeoffSuggestion[] } | null;
};

export const SHEET_COLS =
  "id, job_id, set_id, page_index, sheet_number, title, revision, revision_date, discipline, trade_relevant, relevance_reason, kind, status, supersedes_sheet_id, architect_quote, change, image_path, thumb_path, scale_text, due_at, delivered_at, late, billed_meter, price_cents, rush, submitted_at, ai_status, ai_started_at, ai_finished_at, ai_error, ai_model, ai_attempts, ai_summary, created_at, updated_at";

export const SET_COLS =
  "id, job_id, kind, seq, file_path, file_name, pages, ai_index, narrative, status, error, text_hash, text_path, created_at";

export type QuantityRow = {
  id: string;
  sheet_id: string;
  item: string;
  unit: string;
  qty: number | string; // numeric comes back as a string from PostgREST when large
  source: "ai" | "estimator";
  meta: Record<string, unknown>;
  created_at: string;
};

export type UsageEventRow = {
  id: string;
  workspace_id: string;
  sheet_id: string | null;
  job_id: string | null;
  meter: Meter;
  value: number | string;
  identifier: string;
  stripe_status: "pending" | "sent" | "failed";
  error: string | null;
  price_cents: number | null;
  occurred_at: string;
  created_at: string;
};

export type CreditRow = {
  id: string;
  workspace_id: string;
  job_id: string | null;
  kind: "trial" | "pack" | "late" | "goodwill";
  amount_cents: number;
  stripe_object_id: string | null;
  stripe_object_type: "credit_grant" | "credit_note" | null;
  sheet_id: string | null;
  meter: Meter | null;
  stripe_status: "pending" | "sent" | "failed" | null;
  error: string | null;
  note: string | null;
  created_at: string;
};
