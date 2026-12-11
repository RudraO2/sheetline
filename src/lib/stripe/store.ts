// Database access used by the Stripe layer (workspaces' Stripe columns, invoices, credits, stripe_events, usage ledger reads).
// Owner: Stripe. Tables are defined in supabase/migrations/001_core.sql (owner: Data).
import "server-only";
import { db } from "../db/client";
import type { Address, Meter, Tier, WorkspaceStatus } from "../types";

export type WorkspaceRow = {
  id: string;
  company_name: string;
  contact_name: string | null;
  email: string | null;
  address: Partial<Address>;
  currency: string;
  status: WorkspaceStatus;
  tier: Tier;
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
  created_at: string;
  updated_at: string;
  last_seen_at?: string | null;
  demo?: boolean;
};

export type WorkspacePatch = Partial<Omit<WorkspaceRow, "id" | "created_at" | "updated_at">>;

export async function loadWorkspace(id: string): Promise<WorkspaceRow | null> {
  const { data, error } = await db().from("workspaces").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(`Could not load workspace: ${error.message}`);
  return (data as WorkspaceRow | null) ?? null;
}

export async function workspaceByCustomer(customerId: string): Promise<WorkspaceRow | null> {
  const { data, error } = await db().from("workspaces").select("*").eq("stripe_customer_id", customerId).maybeSingle();
  if (error) throw new Error(`Could not load workspace by customer: ${error.message}`);
  return (data as WorkspaceRow | null) ?? null;
}

export async function workspaceByClock(clockId: string): Promise<WorkspaceRow | null> {
  const { data, error } = await db().from("workspaces").select("*").eq("stripe_test_clock_id", clockId).limit(1);
  if (error) throw new Error(`Could not load workspace by test clock: ${error.message}`);
  return ((data as WorkspaceRow[] | null) ?? [])[0] ?? null;
}

export async function updateWorkspace(id: string, patch: WorkspacePatch): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  const { error } = await db().from("workspaces").update(patch).eq("id", id);
  if (error) throw new Error(`Could not update workspace: ${error.message}`);
}

/** Event-feed row types we write ourselves (not Stripe events). They never come from Stripe, so ids start with "sl_". */
export const TRIAL_GRANTED_TYPE = "sheetline.trial_granted";
export const TRIAL_REFUSED_TYPE = "sheetline.trial_refused";
export const BUDGET_RENEWED_TYPE = "sheetline.budget_renewed";

/**
 * Trial ledger: another workspace whose trial was granted with this card fingerprint. With a visitor id, only workspaces
 * opened in the same browser count (sandbox scope, see docs/stripe.md "Trial once per card"). Rows live in stripe_events
 * (type sheetline.trial_granted, payload { fingerprint, visitor_id }) and are removed with the workspace's activity on reset.
 */
export async function trialLedgerHit(
  workspaceId: string,
  fingerprint: string,
  visitorId: string | null,
): Promise<{ workspaceId: string | null } | null> {
  let q = db()
    .from("stripe_events")
    .select("workspace_id")
    .eq("type", TRIAL_GRANTED_TYPE)
    .eq("payload->>fingerprint", fingerprint)
    .neq("workspace_id", workspaceId);
  if (visitorId) q = q.eq("payload->>visitor_id", visitorId);
  const { data, error } = await q.limit(1);
  if (error) throw new Error(`Could not check the trial ledger: ${error.message}`);
  const row = ((data as { workspace_id: string | null }[] | null) ?? [])[0];
  return row ? { workspaceId: row.workspace_id } : null;
}

/** Other workspaces that already received the trial with this card fingerprint. */
export async function otherTrialWithFingerprint(workspaceId: string, fingerprint: string): Promise<{ id: string; company_name: string } | null> {
  const { data, error } = await db()
    .from("workspaces")
    .select("id, company_name")
    .eq("card_fingerprint", fingerprint)
    .eq("trial_granted", true)
    .neq("id", workspaceId)
    .limit(1);
  if (error) throw new Error(`Could not check trial history: ${error.message}`);
  return ((data as { id: string; company_name: string }[] | null) ?? [])[0] ?? null;
}

// ---------- credits ----------

export type CreditKind = "trial" | "pack" | "late" | "goodwill";

export type CreditRow = {
  id: string;
  workspace_id: string;
  kind: CreditKind;
  amount_cents: number;
  stripe_object_id: string | null;
  stripe_object_type: "credit_grant" | "credit_note" | null;
  sheet_id: string | null;
  note: string | null;
  created_at: string;
};

/** Inserts a credits row once per Stripe object (credit grant or credit note). Safe to call repeatedly. */
export async function recordCredit(row: {
  workspaceId: string;
  kind: CreditKind;
  amountCents: number;
  stripeObjectId: string;
  stripeObjectType: "credit_grant" | "credit_note";
  sheetId?: string | null;
  meter?: Meter | null;
  note?: string | null;
}): Promise<void> {
  const existing = await db().from("credits").select("id").eq("stripe_object_id", row.stripeObjectId).limit(1);
  if (existing.error) throw new Error(`Could not read credits: ${existing.error.message}`);
  if ((existing.data ?? []).length > 0) return;
  const sheetId = row.sheetId && isUuid(row.sheetId) ? row.sheetId : null;
  if (row.kind === "late" && sheetId) {
    // The deliver flow (owner: Data) writes one late row per sheet and meter before it calls Stripe and fills
    // stripe_object_id afterwards. A webhook can arrive in between: never add a second row for the same sheet and meter.
    let q = db().from("credits").select("id").eq("workspace_id", row.workspaceId).eq("kind", "late").eq("sheet_id", sheetId);
    if (row.meter) q = q.eq("meter", row.meter);
    const sameSheet = await q.limit(1);
    if (sameSheet.error) throw new Error(`Could not read credits: ${sameSheet.error.message}`);
    if ((sameSheet.data ?? []).length > 0) return;
  }
  const base = {
    workspace_id: row.workspaceId,
    kind: row.kind,
    amount_cents: row.amountCents,
    stripe_object_id: row.stripeObjectId,
    stripe_object_type: row.stripeObjectType,
    note: row.note ?? null,
  };
  // meter and stripe_status come from migration 003; fall back to the 001 columns if it is not applied.
  const extra = { ...(row.meter ? { meter: row.meter } : {}), stripe_status: "sent" };
  const attempts: Record<string, unknown>[] = [
    { ...base, ...extra, sheet_id: sheetId },
    { ...base, sheet_id: sheetId },
    { ...base, sheet_id: null },
  ];
  let lastError: { code?: string; message: string } | null = null;
  for (const payload of attempts) {
    if (lastError?.code === "23503" && payload.sheet_id !== null) continue; // FK: the sheet was deleted
    const { error } = await db().from("credits").insert(payload);
    if (!error || error.code === "23505") return; // 23505: a parallel insert (or Data's row) won the race
    lastError = error;
    const columnMissing = error.code === "PGRST204" || error.code === "42703";
    if (!columnMissing && error.code !== "23503") break;
  }
  if (lastError) throw new Error(`Could not record credit: ${lastError.message}`);
}

// ---------- invoices ----------

export type InvoiceRow = {
  id: string;
  workspace_id: string | null;
  status: string | null;
  billing_reason: string | null;
  amount_due: number | null;
  amount_paid: number | null;
  total: number | null;
  currency: string | null;
  hosted_invoice_url: string | null;
  invoice_pdf: string | null;
  period_start: string | null;
  period_end: string | null;
  lines: unknown;
  created_at: string;
  updated_at: string;
};

const INVOICE_STATUS_RANK: Record<string, number> = { draft: 0, open: 1, uncollectible: 2, paid: 3, void: 3 };

/**
 * Upserts an invoice row. A snapshot never moves an invoice backwards (paid -> open) because events can arrive out of order.
 * Returns true when the row changed.
 */
export async function upsertInvoiceRow(row: Omit<InvoiceRow, "created_at" | "updated_at">): Promise<boolean> {
  const current = await db().from("invoices").select("status, amount_paid, total, lines").eq("id", row.id).maybeSingle();
  if (current.error) throw new Error(`Could not read invoice: ${current.error.message}`);
  const cur = current.data as { status: string | null; amount_paid: number | null; total: number | null; lines: unknown } | null;
  if (cur) {
    const curRank = INVOICE_STATUS_RANK[cur.status ?? "draft"] ?? 0;
    const newRank = INVOICE_STATUS_RANK[row.status ?? "draft"] ?? 0;
    if (newRank < curRank) return false;
    // Keep the trust bookkeeping (paid/promotional credit split) that sync.trustInvoiceCount stored on the row.
    const kept = (cur.lines && typeof cur.lines === "object" ? cur.lines : {}) as Record<string, unknown>;
    if (row.lines && typeof row.lines === "object" && kept.paid_credits_cents !== undefined && cur.status === row.status) {
      row = { ...row, lines: { ...(row.lines as Record<string, unknown>), paid_credits_cents: kept.paid_credits_cents, promo_credits_cents: kept.promo_credits_cents } };
    }
    const { error } = await db()
      .from("invoices")
      .update({
        workspace_id: row.workspace_id,
        status: row.status,
        billing_reason: row.billing_reason,
        amount_due: row.amount_due,
        amount_paid: row.amount_paid,
        total: row.total,
        currency: row.currency,
        hosted_invoice_url: row.hosted_invoice_url,
        invoice_pdf: row.invoice_pdf,
        period_start: row.period_start,
        period_end: row.period_end,
        lines: row.lines,
      })
      .eq("id", row.id);
    if (error) throw new Error(`Could not update invoice: ${error.message}`);
    return cur.status !== row.status || cur.amount_paid !== row.amount_paid || cur.total !== row.total;
  }
  const { error } = await db().from("invoices").insert(row);
  if (error && error.code !== "23505") throw new Error(`Could not insert invoice: ${error.message}`);
  return true;
}

export async function invoicesForWorkspace(workspaceId: string): Promise<InvoiceRow[]> {
  const { data, error } = await db()
    .from("invoices")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("period_end", { ascending: false, nullsFirst: false })
    .limit(24);
  if (error) throw new Error(`Could not load invoices: ${error.message}`);
  return (data as InvoiceRow[] | null) ?? [];
}

/** Paid subscription invoices (monthly or spending-cap invoices) as stored, oldest first. */
export async function paidSubscriptionInvoiceRows(workspaceId: string): Promise<InvoiceRow[]> {
  const { data, error } = await db()
    .from("invoices")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("status", "paid")
    .like("billing_reason", "subscription%")
    .order("period_end", { ascending: true, nullsFirst: false })
    .limit(100);
  if (error) throw new Error(`Could not load paid invoices: ${error.message}`);
  return (data as InvoiceRow[] | null) ?? [];
}

/** Merges keys into invoices.lines (jsonb) without touching the rest of the row. */
export async function patchInvoiceLines(id: string, lines: Record<string, unknown>, extra: Record<string, unknown>): Promise<void> {
  const { error } = await db().from("invoices").update({ lines: { ...lines, ...extra } }).eq("id", id);
  if (error) throw new Error(`Could not update invoice: ${error.message}`);
}

// ---------- stripe_events ----------

export async function recordEventRow(row: {
  id: string;
  type: string;
  workspaceId: string | null;
  summary: string | null;
  payload: unknown;
  receivedAt?: string;
}): Promise<{ inserted: boolean }> {
  const insert: Record<string, unknown> = {
    id: row.id,
    type: row.type,
    workspace_id: row.workspaceId,
    summary: row.summary,
    payload: row.payload ?? null,
  };
  if (row.receivedAt) insert.received_at = row.receivedAt;
  const { data, error } = await db().from("stripe_events").upsert(insert, { onConflict: "id", ignoreDuplicates: true }).select("id");
  if (error) {
    // The workspace may have been deleted between lookup and insert: keep the event without it.
    if (error.code === "23503" && row.workspaceId) return recordEventRow({ ...row, workspaceId: null });
    throw new Error(`Could not record Stripe event: ${error.message}`);
  }
  return { inserted: (data ?? []).length > 0 };
}

/** Many feed rows in one call (pull sync). Rows that already exist are left as they are. */
export async function recordEventRows(
  rows: { id: string; type: string; workspaceId: string; summary: string | null; payload: unknown; receivedAt?: string }[],
): Promise<number> {
  if (rows.length === 0) return 0;
  const insert = rows.map((r) => ({
    id: r.id,
    type: r.type,
    workspace_id: r.workspaceId,
    summary: r.summary,
    payload: r.payload ?? null,
    ...(r.receivedAt ? { received_at: r.receivedAt } : {}),
  }));
  const { data, error } = await db().from("stripe_events").upsert(insert, { onConflict: "id", ignoreDuplicates: true }).select("id");
  if (error) throw new Error(`Could not record Stripe events: ${error.message}`);
  return (data ?? []).length;
}

export async function eventIdsRecorded(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { data, error } = await db().from("stripe_events").select("id").in("id", ids);
  if (error) throw new Error(`Could not read Stripe events: ${error.message}`);
  return new Set(((data as { id: string }[] | null) ?? []).map((r) => r.id));
}

export async function recentEvents(workspaceId: string, limit = 20) {
  // The trial ledger rows are bookkeeping; the feed already shows Stripe's billing.credit_grant.created for the trial.
  const { data, error } = await db()
    .from("stripe_events")
    .select("id, type, summary, received_at")
    .eq("workspace_id", workspaceId)
    .neq("type", TRIAL_GRANTED_TYPE)
    .order("received_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Could not load events: ${error.message}`);
  return ((data as { id: string; type: string; summary: string | null; received_at: string }[] | null) ?? []).map((r) => ({
    id: r.id,
    type: r.type,
    summary: r.summary,
    receivedAt: r.received_at,
  }));
}

// ---------- usage ledger (usage_events, written by the deliver route) ----------

export type UsageRow = {
  id: string;
  workspace_id: string;
  sheet_id: string | null;
  meter: Meter;
  value: number;
  identifier: string;
  stripe_status: "pending" | "sent" | "failed";
  error: string | null;
  occurred_at: string;
  created_at: string;
};

/** Usage rows whose occurred_at (clock time) falls in [startSec, endSec). Pass nulls for all rows. */
export async function usageInWindow(workspaceId: string, startSec: number | null, endSec: number | null): Promise<UsageRow[]> {
  let q = db().from("usage_events").select("*").eq("workspace_id", workspaceId);
  if (startSec !== null) q = q.gte("occurred_at", new Date(startSec * 1000).toISOString());
  if (endSec !== null) q = q.lt("occurred_at", new Date(endSec * 1000).toISOString());
  const { data, error } = await q.order("occurred_at", { ascending: true }).limit(5000);
  if (error) throw new Error(`Could not load usage: ${error.message}`);
  return ((data as UsageRow[] | null) ?? []).map((r) => ({ ...r, value: Number(r.value) }));
}

export async function unsentUsage(workspaceId: string): Promise<UsageRow[]> {
  const { data, error } = await db()
    .from("usage_events")
    .select("*")
    .eq("workspace_id", workspaceId)
    .in("stripe_status", ["pending", "failed"])
    .order("occurred_at", { ascending: true })
    .limit(500);
  if (error) throw new Error(`Could not load unsent usage: ${error.message}`);
  return ((data as UsageRow[] | null) ?? []).map((r) => ({ ...r, value: Number(r.value) }));
}

export async function markUsage(id: string, patch: { stripe_status: "sent" | "failed"; error: string | null; occurred_at?: string }): Promise<void> {
  const { error } = await db().from("usage_events").update(patch).eq("id", id);
  if (error) throw new Error(`Could not update usage row: ${error.message}`);
}

export async function usageForSheet(workspaceId: string, sheetId: string, meter: Meter): Promise<UsageRow | null> {
  if (!isUuid(sheetId)) return null;
  const { data, error } = await db()
    .from("usage_events")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("sheet_id", sheetId)
    .eq("meter", meter)
    .order("occurred_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`Could not load sheet usage: ${error.message}`);
  const row = ((data as UsageRow[] | null) ?? [])[0];
  return row ? { ...row, value: Number(row.value) } : null;
}

export function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

/** Stripe usage-alert events for this workspace (newest first), as [alert id, value, received at]. */
export async function alertTriggers(workspaceId: string): Promise<{ alertId: string | null; value: number | null; receivedAt: string }[]> {
  const { data, error } = await db()
    .from("stripe_events")
    .select("payload, received_at")
    .eq("workspace_id", workspaceId)
    .eq("type", "billing.alert.triggered")
    .order("received_at", { ascending: false })
    .limit(20);
  if (error) throw new Error(`Could not load alert events: ${error.message}`);
  return ((data as { payload: { object?: { alert?: { id?: string } | string; value?: number | string } } | null; received_at: string }[] | null) ?? []).map(
    (r) => {
      const obj = r.payload?.object;
      const alert = obj?.alert;
      return {
        alertId: typeof alert === "string" ? alert : (alert?.id ?? null),
        value: obj?.value === undefined || obj?.value === null ? null : Number(obj.value),
        receivedAt: r.received_at,
      };
    },
  );
}

/** Removes everything a workspace did (jobs and their sheets, usage, credits, invoices, event feed). Used by the demo reset. */
export async function clearWorkspaceActivity(workspaceId: string): Promise<void> {
  for (const table of ["usage_events", "credits", "invoices", "stripe_events", "jobs"] as const) {
    const { error } = await db().from(table).delete().eq("workspace_id", workspaceId);
    if (error) throw new Error(`Could not clear ${table}: ${error.message}`);
  }
}
