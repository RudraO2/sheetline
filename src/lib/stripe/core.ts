// Shared Stripe helpers: clocks, billing periods, credit balances, credit grants, ledger pricing. Owner: Stripe.
import "server-only";
import type Stripe from "stripe";
import type { Meter } from "../types";
import { rateCard, toCurrency, unitPriceCents } from "../domain/pricing";
import { stripe, stripeErrorCode, stripeErrorMessage } from "./client";
import { catalog, meteredPriceIds, METERS } from "./catalog";
import { invalidateBilling } from "./cache";
import { usageInWindow, type WorkspaceRow } from "./store";

export const nowSec = () => Math.floor(Date.now() / 1000);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- test clocks ----------

export async function retrieveClock(clockId: string | null): Promise<Stripe.TestHelpers.TestClock | null> {
  if (!clockId) return null;
  try {
    const c = await stripe().testHelpers.testClocks.retrieve(clockId);
    return (c as unknown as { deleted?: boolean }).deleted ? null : c;
  } catch (err) {
    if (stripeErrorCode(err) === "resource_missing") return null;
    throw err;
  }
}

/** Seconds since epoch for this workspace: the test clock's frozen time, else real time. */
export async function clockNowSec(clockId: string | null): Promise<number> {
  const c = await retrieveClock(clockId).catch(() => null);
  return c ? c.frozen_time : nowSec();
}

/** Polls until the clock is ready (or failed) or the deadline passes. */
export async function waitForClockReady(clockId: string, deadlineMs: number): Promise<Stripe.TestHelpers.TestClock> {
  for (;;) {
    const c = await stripe().testHelpers.testClocks.retrieve(clockId);
    if (c.status !== "advancing" || Date.now() > deadlineMs) return c;
    await sleep(2000);
  }
}

// ---------- subscription period ----------

export type Period = { start: number; end: number };

export async function retrieveSubscription(subId: string | null): Promise<Stripe.Subscription | null> {
  if (!subId) return null;
  try {
    return await stripe().subscriptions.retrieve(subId);
  } catch (err) {
    if (stripeErrorCode(err) === "resource_missing") return null;
    throw err;
  }
}

/** Current billing period of a subscription (periods live on the items since API 2025-03-31). */
export function subscriptionPeriod(sub: Stripe.Subscription | null): Period | null {
  if (!sub || sub.items.data.length === 0) return null;
  const start = Math.min(...sub.items.data.map((i) => i.current_period_start));
  const end = Math.max(...sub.items.data.map((i) => i.current_period_end));
  return { start, end };
}

// ---------- ledger pricing ----------

/** What our own usage ledger says this period costs before credits, using the same tiers as the Stripe prices. */
export function ledgerCostCents(totals: Record<Meter, number>, currency?: string | null): number {
  let cents = 0;
  const rc = rateCard(currency);
  const takeoff = Math.max(0, Math.round(totals.sheets_taken_off));
  for (let i = 0; i < takeoff; i++) cents += unitPriceCents("sheets_taken_off", i, currency);
  cents += Math.max(0, Math.round(totals.sheets_revised)) * rc.revisedCents;
  cents += Math.max(0, Math.round(totals.rush_sheets)) * rc.rushCents;
  return cents;
}

export function emptyTotals(): Record<Meter, number> {
  return { sheets_taken_off: 0, sheets_revised: 0, rush_sheets: 0 };
}

export async function ledgerTotals(workspaceId: string, period: Period | null): Promise<Record<Meter, number>> {
  const rows = await usageInWindow(workspaceId, period?.start ?? null, period?.end ?? null);
  const totals = emptyTotals();
  for (const r of rows) if (METERS.includes(r.meter)) totals[r.meter] += r.value;
  return totals;
}

// ---------- credit grants and balances ----------

/** The three metered prices of the customer's billing currency (grants and balance summaries are per currency). */
export function grantScopeAll(currency?: string | null): Stripe.Billing.CreditGrantCreateParams.ApplicabilityConfig {
  return { scope: { prices: meteredPriceIds(currency).map((id) => ({ id })) } };
}

export async function listGrants(customerId: string): Promise<Stripe.Billing.CreditGrant[]> {
  const out: Stripe.Billing.CreditGrant[] = [];
  for await (const g of stripe().billing.creditGrants.list({ customer: customerId, limit: 100 })) {
    out.push(g);
    if (out.length >= 200) break;
  }
  return out;
}

export function grantCoversAll(g: Stripe.Billing.CreditGrant): boolean {
  const scope = g.applicability_config?.scope;
  if (!scope) return false;
  if (scope.price_type === "metered") return true;
  const ids = new Set((scope.prices ?? []).map((p) => (typeof p === "string" ? p : p.id)));
  return meteredPriceIds(g.amount.monetary?.currency).every((id) => ids.has(id));
}

function isUsable(g: Stripe.Billing.CreditGrant, currency: string): boolean {
  return !g.voided_at && g.amount.monetary?.currency === currency;
}

function sumBalances(s: Stripe.Billing.CreditBalanceSummary | null, currency: string) {
  let available = 0;
  let ledger = 0;
  for (const b of s?.balances ?? []) {
    if ((b.available_balance.monetary?.currency ?? currency) !== currency) continue;
    available += b.available_balance.monetary?.value ?? 0;
    ledger += b.ledger_balance.monetary?.value ?? 0;
  }
  return { available, ledger };
}

/**
 * Stripe credit balance in the customer's currency (minor units).
 * Verified 11 Dec: the summary filtered by a price list only counts grants that cover every price in the list, and the
 * `price_type=metered` filter returns nothing for price-scoped grants. So: one summary for the three-price scope, plus one
 * per grant scoped to a single price (late-delivery credits).
 */
export async function creditBalanceCents(
  customerId: string,
  grants?: Stripe.Billing.CreditGrant[],
  currencyIn?: string | null,
): Promise<{ available: number; ledger: number }> {
  const s = stripe();
  const currency = toCurrency(currencyIn);
  // The scope summary does not need the grant list, so it runs while the list loads (saves about a second per submit).
  const mainP = s.billing.creditBalanceSummaries.retrieve({
    customer: customerId,
    filter: { type: "applicability_scope", applicability_scope: { prices: meteredPriceIds(currency).map((id) => ({ id })) } },
  });
  mainP.catch(() => {}); // awaited below; this only keeps an early failure from being reported as unhandled
  const all = grants ?? (await listGrants(customerId));
  // Expired grants report 0 in the summary, so only voided and non-USD grants are skipped here.
  const partial = all.filter((g) => !grantCoversAll(g) && isUsable(g, currency));
  const [main, ...parts] = await Promise.all([
    mainP,
    ...partial.map((g) =>
      s.billing.creditBalanceSummaries
        .retrieve({ customer: customerId, filter: { type: "credit_grant", credit_grant: g.id } })
        .catch(() => null),
    ),
  ]);
  const total = sumBalances(main, currency);
  for (const p of parts) {
    const b = sumBalances(p, currency);
    total.available += b.available;
    total.ledger += b.ledger;
  }
  return total;
}

export async function createCreditGrant(input: {
  customerId: string;
  name: string;
  category: "paid" | "promotional";
  amountCents: number;
  /** The customer's billing currency (default usd). Grants must be in it to apply. */
  currency?: string | null;
  prices?: string[]; // default: all three metered prices of that currency
  metadata: Record<string, string>;
  idempotencyKey: string;
}): Promise<Stripe.Billing.CreditGrant> {
  const grant = await stripe().billing.creditGrants.create(
    {
      customer: input.customerId,
      name: input.name.slice(0, 100),
      category: input.category,
      amount: { type: "monetary", monetary: { currency: toCurrency(input.currency), value: input.amountCents } },
      applicability_config: input.prices ? { scope: { prices: input.prices.map((id) => ({ id })) } } : grantScopeAll(input.currency),
      // Bought credits (packs) draw down before free ones (default priority 50), so an invoice covered after buying a
      // pack is paid with real money and counts toward Trusted, as the billing page promises.
      ...(input.category === "paid" ? { priority: 10 } : {}),
      metadata: { app: "sheetline", ...input.metadata },
    },
    { idempotencyKey: input.idempotencyKey },
  );
  // New credits change the billing page (grants, balance, preview): drop this instance's cached Stripe reads.
  if (input.metadata.workspace_id) invalidateBilling(input.metadata.workspace_id);
  return grant;
}

/** Credits still unspent after this period's usage so far: Stripe's available balance minus what our ledger says the period costs. */
export async function availableAfterUsage(ws: WorkspaceRow, opts?: { grants?: Stripe.Billing.CreditGrant[]; period?: Period | null }) {
  if (!ws.stripe_customer_id) return { availableCents: 0, ledgerCents: 0, stripeAvailableCents: 0, accruedCents: 0 };
  const [balance, period] = await Promise.all([
    creditBalanceCents(ws.stripe_customer_id, opts?.grants, ws.currency),
    opts?.period !== undefined ? Promise.resolve(opts.period) : retrieveSubscription(ws.stripe_subscription_id).then(subscriptionPeriod),
  ]);
  const accruedCents = period ? ledgerCostCents(await ledgerTotals(ws.id, period), ws.currency) : 0;
  return {
    availableCents: Math.max(0, balance.available - accruedCents),
    ledgerCents: balance.ledger,
    stripeAvailableCents: balance.available,
    accruedCents,
  };
}

// ---------- meter events ----------

/** Verified 11 Dec: a repeated identifier returns HTTP 400 "An event already exists with identifier ..." (no error code). */
export function isDuplicateMeterEvent(err: unknown): boolean {
  return /already exists with identifier/i.test(stripeErrorMessage(err));
}

export function meterIdFor(meter: Meter): string {
  return catalog.meters[meter];
}

/** Stripe's meter event summaries for a customer in a period (lag about a minute behind sent events). */
export async function stripeMeterTotals(customerId: string, period: Period): Promise<Record<Meter, number>> {
  const start = period.start - (period.start % 60);
  const end = period.end % 60 === 0 ? period.end : period.end - (period.end % 60) + 60;
  const s = stripe();
  const entries = await Promise.all(
    METERS.map(async (m) => {
      const res = await s.billing.meters.listEventSummaries(catalog.meters[m], { customer: customerId, start_time: start, end_time: end, limit: 100 });
      return [m, res.data.reduce((sum, r) => sum + r.aggregated_value, 0)] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<Meter, number>;
}
