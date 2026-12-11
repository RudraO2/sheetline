// Usage ledger reads: billing period start and how many sheets were already used this period. Owner: Data.
import "server-only";
import { db } from "./client";
import type { Meter } from "../types";

/**
 * Start of the current billing period for graduated tiers: the end of the last monthly (cycle) invoice.
 * Threshold invoices do not reset tiers, so only billing_reason = subscription_cycle counts.
 * Null means no month has closed yet, so every event in the ledger is in this period.
 */
export async function periodStart(workspaceId: string): Promise<string | null> {
  const { data } = await db()
    .from("invoices")
    .select("period_end")
    .eq("workspace_id", workspaceId)
    .eq("billing_reason", "subscription_cycle")
    .not("period_end", "is", null)
    .order("period_end", { ascending: false })
    .limit(1);
  return (data?.[0]?.period_end as string | undefined) ?? null;
}

/** Number of meter events recorded this period (our ledger, including ones Stripe has not confirmed yet). */
export async function usedThisPeriod(workspaceId: string, meter: Meter = "sheets_taken_off", since?: string | null): Promise<number> {
  const start = since === undefined ? await periodStart(workspaceId) : since;
  let q = db().from("usage_events").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("meter", meter);
  if (start) q = q.gte("occurred_at", start);
  const { count, error } = await q;
  if (error) throw new Error(`usage count failed: ${error.message}`);
  return count ?? 0;
}

/** Cents of usage recorded this period that no invoice has charged yet (sum of our ledger prices). */
export async function unbilledCentsThisPeriod(workspaceId: string, since?: string | null): Promise<number> {
  const start = since === undefined ? await periodStart(workspaceId) : since;
  let q = db().from("usage_events").select("price_cents").eq("workspace_id", workspaceId);
  if (start) q = q.gte("occurred_at", start);
  const { data, error } = await q.limit(10_000);
  if (error) throw new Error(`usage sum failed: ${error.message}`);
  return (data ?? []).reduce((sum, r) => sum + (Number(r.price_cents) || 0), 0);
}
