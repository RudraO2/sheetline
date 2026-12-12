// Billing page data (BillingView) and the monthly sheet budget. Owner: Stripe.
// Reading the billing page also works as a pull sync: invoices are copied to our table (which moves the trust tier) and
// recent Stripe events are copied into the feed, so the page is right even before the webhook endpoint is registered.
import "server-only";
import type Stripe from "stripe";
import type { BillingView } from "../types";
import { METER_LABELS } from "../domain/pricing";
import { stripe, stripeErrorMessage } from "./client";
import { meteredPriceIds, METERS, meterForPrice } from "./catalog";
import { toCurrency } from "../domain/pricing";
import { archiveAlert, createAlert } from "./alerts";
import type { Meter } from "../types";
import { BILLING_TTL_MS, background, billingCache, currentGeneration, invalidateBilling, lastEventPull, stillCurrent, swr } from "./cache";
import { grantCoversAll, ledgerCostCents, ledgerTotals, listGrants, stripeMeterTotals } from "./core";
import { creditsApplied, linePriceId, usd } from "./format";
import { cachedClock, cachedSubscription, livePeriod, LIVE_SUBSCRIPTION } from "./reads";
import { alertTriggers, invoicesForWorkspace, recentEvents, updateWorkspace, type InvoiceRow, type WorkspaceRow } from "./store";
import { pullEventsForWorkspace, reconcileTrust, upsertInvoice } from "./sync";

const iso = (sec: number | null | undefined) => (sec ? new Date(sec * 1000).toISOString() : null);
const idOf = (x: string | { id: string } | null | undefined) => (x ? (typeof x === "string" ? x : x.id) : null);

export type InvoiceView = BillingView["invoices"][number] & {
  billingReason: string | null;
  label: string;
  subtotalCents: number;
  creditsAppliedCents: number;
  amountDueCents: number;
  createdAt: string | null;
  paidAt: string | null;
};

export type BillingViewFull = BillingView & {
  invoices: InvoiceView[];
  /** credits.availableCents = stripeAvailableCents - accruedCents (Stripe only draws credits down when the month is invoiced). */
  credits: BillingView["credits"] & { stripeAvailableCents: number; accruedCents: number };
  subscription: { id: string; status: string } | null;
  customerId: string | null;
  testClockId: string | null;
  /** Sandbox time of this customer's test clock (ISO), same as period.clockTime. The UI's countdowns read it. */
  clockNow: string | null;
  stripeAvailableCents: number;
  accruedCents: number;
  trust: { tier: BillingView["tier"]; paidInvoices: number; capCents: number | null; rule: string };
  budgetMeter: "sheets_taken_off";
  warnings: string[];
  /** Optional Stripe data still loading on this (cold) read: "invoice preview", "Stripe meter totals", "invoices". The next poll has it. */
  pending: string[];
};

export const TRUST_RULE =
  "Trusted after the first monthly invoice paid with real money: a card charge, or prepaid sheet credits bought in a pack. Free trial credits do not count.";

// ---------- caching rules (see cache.ts) ----------

export { invalidateBilling };

/** Stripe reads behind the billing page and how long each is kept. Optional ones never hold the answer back for long. */
const TTL = { credits: 20_000, invoices: 30_000, preview: 15_000, meters: 15_000 };
/** On a cold read, optional Stripe data (preview, meter totals, Stripe's invoice list) gets this long, then the page answers
 * without it (listed in `pending`) and the next poll has it. */
const OPTIONAL_WAIT_MS = 1200;
/** Event feed pull from the Events API (one page takes 4-16 s here): never inside a request; at most this often. */
const FEED_PULL_EVERY_MS = () => (process.env.STRIPE_WEBHOOK_SECRET ? 300_000 : 30_000);
const FEED_PULL_BUDGET_MS = 20_000;

export function getBillingView(ws: WorkspaceRow, opts: { fresh?: boolean } = {}): Promise<BillingViewFull> {
  if (opts.fresh) invalidateBilling(ws.id);
  const hit = billingCache.get(ws.id);
  if (!opts.fresh && hit && Date.now() - hit.at < BILLING_TTL_MS) return hit.promise as Promise<BillingViewFull>;
  const promise = buildBillingView(ws, { waitAll: !!opts.fresh }).catch((err) => {
    billingCache.delete(ws.id);
    throw err;
  });
  billingCache.set(ws.id, { at: Date.now(), promise });
  return promise;
}

const feedPulls = new Set<string>();

/** Copies new Stripe events into the feed table in the background (webhooks also write them), throttled per workspace. */
export function refreshEventFeed(ws: WorkspaceRow): void {
  if (!ws.stripe_customer_id || feedPulls.has(ws.id)) return;
  if (Date.now() - (lastEventPull.get(ws.id) ?? 0) < FEED_PULL_EVERY_MS()) return;
  lastEventPull.set(ws.id, Date.now());
  feedPulls.add(ws.id);
  background(
    "event feed pull",
    pullEventsForWorkspace(ws, { deadlineMs: Date.now() + FEED_PULL_BUDGET_MS }).finally(() => feedPulls.delete(ws.id)),
  );
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

function previewLineText(l: Stripe.InvoiceLineItem): string {
  const meter = meterForPrice(linePriceId(l));
  const qty = l.quantity ?? null;
  if (meter && qty !== null) {
    const unit = qty > 0 ? Math.round(l.amount / qty) : null;
    return `${METER_LABELS[meter]}: ${qty}${unit !== null ? ` x ${usd(unit, l.currency)}` : ""}`;
  }
  return l.description ?? "Line";
}

export function invoiceTitle(inv: Pick<Stripe.Invoice, "billing_reason" | "period_end"> & { metadata?: Stripe.Metadata | null }): string {
  if (inv.metadata?.kind === "pack") {
    const packs = Number(inv.metadata.packs ?? "1") || 1;
    return packs > 1 ? `Receipt: ${packs} x 50-sheet packs of prepaid sheet credits` : "Receipt: 50-sheet pack of prepaid sheet credits";
  }
  if (inv.billing_reason === "subscription_threshold") return "Spending cap reached: charged early";
  if (inv.billing_reason === "subscription_cycle") {
    const d = new Date(inv.period_end * 1000);
    return `Monthly bill, period ending ${d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}`;
  }
  if (inv.billing_reason === "manual") return "One-off invoice";
  return "Invoice";
}

function invoiceView(inv: Stripe.Invoice, notes: Stripe.CreditNote[]): InvoiceView {
  return {
    id: inv.id ?? "",
    number: inv.number ?? null,
    status: inv.status ?? "draft",
    totalCents: inv.total,
    amountPaidCents: inv.amount_paid,
    hostedUrl: inv.hosted_invoice_url ?? null,
    pdfUrl: inv.invoice_pdf ?? null,
    periodStart: iso(inv.period_start),
    periodEnd: iso(inv.period_end),
    creditNotes: notes.map((cn) => ({ id: cn.id, amountCents: cn.total, reason: cn.memo ?? cn.reason ?? null })),
    billingReason: inv.billing_reason ?? null,
    label: invoiceTitle(inv),
    subtotalCents: inv.subtotal,
    creditsAppliedCents: creditsApplied(inv),
    amountDueCents: inv.amount_due,
    createdAt: iso(inv.created),
    paidAt: iso(inv.status_transitions?.paid_at),
  };
}

type RowLines = { number?: string | null; subtotal?: number; credits_applied?: number; paid_at?: string | null; kind?: string | null; packs?: string | null };

/** The same view from our invoices table (filled by webhooks, month close and this page), used until Stripe's list is in. */
function invoiceViewFromRow(r: InvoiceRow): InvoiceView {
  const l = (r.lines && typeof r.lines === "object" ? r.lines : {}) as RowLines;
  const periodEndSec = r.period_end ? Math.floor(Date.parse(r.period_end) / 1000) : 0;
  return {
    id: r.id,
    number: l.number ?? null,
    status: r.status ?? "draft",
    totalCents: r.total ?? 0,
    amountPaidCents: r.amount_paid ?? 0,
    hostedUrl: r.hosted_invoice_url,
    pdfUrl: r.invoice_pdf,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    creditNotes: [],
    billingReason: r.billing_reason,
    label: invoiceTitle({
      billing_reason: (r.billing_reason ?? null) as Stripe.Invoice["billing_reason"],
      period_end: periodEndSec,
      metadata: l.kind ? { kind: l.kind, packs: l.packs ?? "1" } : null,
    }),
    subtotalCents: l.subtotal ?? r.total ?? 0,
    creditsAppliedCents: l.credits_applied ?? 0,
    amountDueCents: r.amount_due ?? 0,
    createdAt: r.created_at,
    paidAt: l.paid_at ?? null,
  };
}

const hiddenInvoice = (billingReason: string | null | undefined, total: number | null | undefined) =>
  billingReason === "subscription_create" && (total ?? 0) === 0;

// ---------- cached Stripe loaders (one per piece of the page) ----------

type CreditsSnapshot = { grants: Stripe.Billing.CreditGrant[]; available: number; ledger: number; remaining: Record<string, number | null> };

/**
 * Grants and Stripe's available balance. The total is the three-price scope summary plus one summary per grant scoped to a
 * single price (see core.creditBalanceCents); the per-grant summaries also give each grant's remaining amount for the table.
 */
function cachedCredits(ws: WorkspaceRow, cust: string): Promise<CreditsSnapshot | undefined> {
  return swr<CreditsSnapshot>(ws.id, `credits:${cust}`, { ttlMs: TTL.credits }, async () => {
    const s = stripe();
    const cur = toCurrency(ws.currency);
    const [grants, main] = await Promise.all([
      listGrants(cust),
      s.billing.creditBalanceSummaries.retrieve({
        customer: cust,
        filter: { type: "applicability_scope", applicability_scope: { prices: meteredPriceIds(cur).map((id) => ({ id })) } },
      }),
    ]);
    const usable = grants.filter((g) => !g.voided_at && g.amount.monetary?.currency === cur);
    const perGrant = await mapLimit(usable, 6, async (g) => {
      const sum = await s.billing.creditBalanceSummaries
        .retrieve({ customer: cust, filter: { type: "credit_grant", credit_grant: g.id } })
        .catch(() => null);
      const b = sum?.balances.find((x) => (x.available_balance.monetary?.currency ?? cur) === cur);
      return {
        id: g.id,
        coversAll: grantCoversAll(g),
        available: b ? (b.available_balance.monetary?.value ?? 0) : null,
        ledger: b ? (b.ledger_balance.monetary?.value ?? 0) : null,
      };
    });
    let available = 0;
    let ledger = 0;
    for (const b of main.balances ?? []) {
      if ((b.available_balance.monetary?.currency ?? cur) !== cur) continue;
      available += b.available_balance.monetary?.value ?? 0;
      ledger += b.ledger_balance.monetary?.value ?? 0;
    }
    for (const g of perGrant) {
      if (g.coversAll) continue;
      available += g.available ?? 0;
      ledger += g.ledger ?? 0;
    }
    return { grants, available, ledger, remaining: Object.fromEntries(perGrant.map((g) => [g.id, g.available])) };
  });
}

type InvoicesSnapshot = { invoices: Stripe.Invoice[]; notes: Stripe.CreditNote[] };

/** Paid subscription invoices whose paid/promotional credit split is not stored yet: the trust count still has to see them. */
function trustPending(rows: InvoiceRow[]): boolean {
  return rows.some((r) => {
    const l = (r.lines && typeof r.lines === "object" ? r.lines : {}) as { credits_applied?: number; paid_credits_cents?: number };
    return (
      r.status === "paid" &&
      !!r.billing_reason?.startsWith("subscription") &&
      (r.amount_paid ?? 0) === 0 &&
      (l.credits_applied ?? 0) > 0 &&
      l.paid_credits_cents === undefined
    );
  });
}

/**
 * Stripe's invoice list and credit notes. Loading it also works as a pull sync: new or changed invoices are copied to our
 * table and the trust tier is recounted (so the tier is right before the webhook endpoint exists).
 */
function cachedInvoices(ws: WorkspaceRow, cust: string, waitMs?: number): Promise<InvoicesSnapshot | undefined> {
  const gen = currentGeneration(ws.id);
  return swr<InvoicesSnapshot>(ws.id, `invoices:${cust}`, { ttlMs: TTL.invoices, waitMs }, async () => {
    const s = stripe();
    const [list, notes, rows] = await Promise.all([
      s.invoices.list({ customer: cust, limit: 12 }),
      s.creditNotes.list({ customer: cust, limit: 100 }),
      invoicesForWorkspace(ws.id),
    ]);
    const invoices = list.data.filter((i) => !hiddenInvoice(i.billing_reason, i.total));
    // A reset (new customer) since this load started: do not write the old customer's invoices back.
    if (stillCurrent(ws.id, gen)) {
      const known = new Map(rows.map((r) => [r.id, r]));
      const changed = invoices.filter((i) => {
        const row = i.id ? known.get(i.id) : undefined;
        return !row || row.status !== i.status || row.amount_paid !== i.amount_paid || row.total !== i.total;
      });
      await Promise.all(changed.map((i) => upsertInvoice(ws, i, { trust: false })));
      if (changed.some((i) => i.status === "paid") || trustPending(rows)) {
        await reconcileTrust(ws, (await cachedSubscription(ws).catch(() => null)) ?? null);
      }
    }
    return { invoices, notes: notes.data };
  });
}

type PreviewView = NonNullable<BillingView["preview"]>;

/** Stripe's preview of this month's invoice (credits applied), or null without a live subscription. */
function cachedPreview(ws: WorkspaceRow, waitMs?: number): Promise<PreviewView | null | undefined> {
  return swr<PreviewView | null>(ws.id, `preview:${ws.stripe_subscription_id}`, { ttlMs: TTL.preview, waitMs }, async () => {
    const sub = await cachedSubscription(ws);
    if (!sub || !LIVE_SUBSCRIPTION.has(sub.status)) return null;
    const p = await stripe().invoices.createPreview({ subscription: sub.id });
    return {
      totalCents: p.total,
      subtotalCents: p.subtotal,
      creditsAppliedCents: creditsApplied(p),
      lines: p.lines.data
        .filter((l) => l.amount !== 0 || (l.quantity ?? 0) > 0)
        .map((l) => ({ description: previewLineText(l), quantity: l.quantity ?? null, amountCents: l.amount })),
    };
  });
}

/** Stripe's meter event summaries for this period (lag about a minute behind delivered sheets). */
function cachedMeterTotals(ws: WorkspaceRow, cust: string, waitMs?: number): Promise<Record<Meter, number> | null | undefined> {
  return swr<Record<Meter, number> | null>(ws.id, `meters:${ws.stripe_subscription_id}`, { ttlMs: TTL.meters, waitMs }, async () => {
    const period = livePeriod(await cachedSubscription(ws));
    return period ? stripeMeterTotals(cust, period) : null;
  });
}

// ---------- the billing view ----------

async function buildBillingView(ws: WorkspaceRow, opts: { waitAll: boolean }): Promise<BillingViewFull> {
  const warnings: string[] = [];
  const pending: string[] = [];
  const soft = <T>(label: string, p: Promise<T>): Promise<T | null> =>
    p.catch((err) => {
      warnings.push(`${label}: ${stripeErrorMessage(err)}`);
      return null;
    });
  /** Optional data: undefined means "still loading" (the page answers without it; the next poll has it). */
  const optional = <T>(label: string, p: Promise<T | undefined>): Promise<T | null> =>
    soft(label, p).then((v) => {
      if (v === undefined) {
        pending.push(label);
        return null;
      }
      return v;
    });
  const waitMs = opts.waitAll ? undefined : OPTIONAL_WAIT_MS;
  const cust = ws.stripe_customer_id;
  refreshEventFeed(ws);

  const base = {
    currency: toCurrency(ws.currency),
    tier: ws.tier,
    thresholdCapCents: ws.threshold_cap_cents,
    customerId: cust,
    testClockId: ws.stripe_test_clock_id,
    trust: { tier: ws.tier, paidInvoices: ws.paid_invoices, capCents: ws.threshold_cap_cents, rule: TRUST_RULE },
    budgetMeter: "sheets_taken_off" as const,
  };
  if (!cust) {
    const events = (await soft("events", recentEvents(ws.id, 25))) ?? [];
    return {
      ...base,
      period: { start: null, end: null, clockTime: null },
      clockNow: null,
      usage: METERS.map((m) => ({ meter: m, label: METER_LABELS[m], quantity: 0 })),
      stripeUsage: null,
      credits: { availableCents: 0, ledgerCents: 0, grants: [], stripeAvailableCents: 0, accruedCents: 0 },
      preview: null,
      invoices: [],
      budget: { sheets: ws.budget_sheets, alertId: ws.stripe_alert_id, usedSheets: 0, triggered: false },
      events,
      subscription: null,
      stripeAvailableCents: 0,
      accruedCents: 0,
      warnings: ["Billing is not set up for this workspace yet."],
      pending,
    };
  }

  // Everything starts at once. Cached pieces answer at once; the ledger waits only for the (usually cached) subscription.
  const subP = soft("subscription", cachedSubscription(ws).then((v) => v ?? null));
  const ledgerP = subP.then((sub) => ledgerTotals(ws.id, livePeriod(sub)));
  const [sub, clock, credits, ledger, events, dbInvoices, triggers, stripeInvoices, preview, stripeTotals] = await Promise.all([
    subP,
    soft("test clock", cachedClock(ws).then((v) => v ?? null)),
    soft("credit grants", cachedCredits(ws, cust)),
    ledgerP,
    soft("events", recentEvents(ws.id, 25)),
    soft("invoice rows", invoicesForWorkspace(ws.id)),
    ws.stripe_alert_id ? soft("alert events", alertTriggers(ws.id)) : Promise.resolve([]),
    optional("invoices", cachedInvoices(ws, cust, waitMs)),
    ws.stripe_subscription_id ? optional("invoice preview", cachedPreview(ws, waitMs)) : Promise.resolve(null),
    ws.stripe_subscription_id ? optional("Stripe meter totals", cachedMeterTotals(ws, cust, waitMs)) : Promise.resolve(null),
  ]);
  const period = livePeriod(sub);
  const clockSec = clock ? clock.frozen_time : Math.floor(Date.now() / 1000);

  const notesByInvoice = new Map<string, Stripe.CreditNote[]>();
  for (const cn of stripeInvoices?.notes ?? []) {
    const invId = idOf(cn.invoice as string | { id: string });
    if (!invId) continue;
    notesByInvoice.set(invId, [...(notesByInvoice.get(invId) ?? []), cn]);
  }
  const invoices: InvoiceView[] = stripeInvoices
    ? stripeInvoices.invoices.map((i) => invoiceView(i, notesByInvoice.get(i.id ?? "") ?? []))
    : (dbInvoices ?? []).filter((r) => !hiddenInvoice(r.billing_reason, r.total)).map(invoiceViewFromRow);

  const stripeAvailableCents = credits?.available ?? 0;
  const accruedCents = period ? ledgerCostCents(ledger, ws.currency) : 0;
  const used = ledger.sheets_taken_off;
  const myTriggers = (triggers ?? []).filter((t) => t.alertId && t.alertId === ws.stripe_alert_id);
  const budgetSheets = ws.budget_sheets;

  return {
    ...base,
    // Copying invoices can move the trust tier (reconcileTrust updates ws in place), so read it again here.
    tier: ws.tier,
    thresholdCapCents: ws.threshold_cap_cents,
    trust: { tier: ws.tier, paidInvoices: ws.paid_invoices, capCents: ws.threshold_cap_cents, rule: TRUST_RULE },
    period: { start: iso(period?.start), end: iso(period?.end), clockTime: iso(clockSec) },
    clockNow: iso(clockSec),
    usage: METERS.map((m) => ({ meter: m, label: METER_LABELS[m], quantity: ledger[m] })),
    stripeUsage: stripeTotals ? METERS.map((m) => ({ meter: m, quantity: stripeTotals[m] })) : null,
    credits: {
      availableCents: Math.max(0, stripeAvailableCents - accruedCents),
      ledgerCents: credits?.ledger ?? 0,
      stripeAvailableCents,
      accruedCents,
      grants: (credits?.grants ?? [])
        .filter((g) => !g.voided_at)
        .sort((a, b) => b.created - a.created)
        .map((g) => ({
          id: g.id,
          name: g.name ?? "Credit grant",
          category: g.category,
          amountCents: g.amount.monetary?.value ?? 0,
          remainingCents: credits?.remaining[g.id] ?? null,
          expiresAt: iso(g.expires_at),
        })),
    },
    preview: preview ?? null,
    invoices,
    budget: {
      sheets: budgetSheets,
      alertId: ws.stripe_alert_id,
      usedSheets: used,
      triggered: budgetSheets !== null && budgetSheets > 0 && (used >= budgetSheets || myTriggers.length > 0),
    },
    events: events ?? [],
    subscription: sub ? { id: sub.id, status: sub.status } : null,
    stripeAvailableCents,
    accruedCents,
    warnings,
    pending,
  };
}

// ---------- budget ----------

export type BudgetResult = { sheets: number | null; alertId: string | null; reason: string | null };

/**
 * Stores the monthly sheet budget and creates a Stripe usage alert on the sheets_taken_off meter for this customer
 * (verified 11 Dec: alerts fire for test-clock customers too, before and after the clock moves). 0 or null clears it.
 */
export async function setBudget(ws: WorkspaceRow, sheets: number | null): Promise<BudgetResult> {
  await archiveAlert(ws.stripe_alert_id);
  if (!sheets || sheets <= 0) {
    await updateWorkspace(ws.id, { budget_sheets: null, stripe_alert_id: null });
    invalidateBilling(ws.id);
    return { sheets: null, alertId: null, reason: null };
  }
  const created = await createAlert(ws, sheets);
  await updateWorkspace(ws.id, { budget_sheets: sheets, stripe_alert_id: created.id });
  invalidateBilling(ws.id);
  return { sheets, alertId: created.id, reason: created.reason };
}

export { renewBudgetAlert } from "./alerts";
