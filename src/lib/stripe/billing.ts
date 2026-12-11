// Billing page data (BillingView) and the monthly sheet budget. Owner: Stripe.
// Reading the billing page also works as a pull sync: invoices are copied to our table (which moves the trust tier) and
// recent Stripe events are copied into the feed, so the page is right even before the webhook endpoint is registered.
import "server-only";
import type Stripe from "stripe";
import type { BillingView } from "../types";
import { METER_LABELS } from "../domain/pricing";
import { stripe, stripeErrorMessage } from "./client";
import { METERS, meterForPrice } from "./catalog";
import { archiveAlert, createAlert } from "./alerts";
import { BILLING_TTL_MS, billingCache, invalidateBilling, lastEventPull } from "./cache";
import {
  availableAfterUsage,
  clockNowSec,
  ledgerTotals,
  listGrants,
  retrieveSubscription,
  stripeMeterTotals,
  subscriptionPeriod,
} from "./core";
import { creditsApplied, linePriceId, usd } from "./format";
import { alertTriggers, invoicesForWorkspace, recentEvents, updateWorkspace, type WorkspaceRow } from "./store";
import { pullEventsForWorkspace, reconcileTrust, upsertInvoice } from "./sync";

const iso = (sec: number | null | undefined) => (sec ? new Date(sec * 1000).toISOString() : null);
const idOf = (x: string | { id: string } | null | undefined) => (x ? (typeof x === "string" ? x : x.id) : null);
const LIVE_SUBSCRIPTION = new Set(["active", "trialing", "past_due", "unpaid", "incomplete"]);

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
};

export const TRUST_RULE =
  "Trusted after the first monthly invoice paid with real money: a card charge, or prepaid sheet credits bought in a pack. Free trial credits do not count.";

// ---------- small in-memory cache: several components ask for /api/billing at once ----------

export { invalidateBilling };

export function getBillingView(ws: WorkspaceRow, opts: { fresh?: boolean } = {}): Promise<BillingViewFull> {
  const hit = billingCache.get(ws.id);
  if (!opts.fresh && hit && Date.now() - hit.at < BILLING_TTL_MS) return hit.promise as Promise<BillingViewFull>;
  const promise = buildBillingView(ws).catch((err) => {
    billingCache.delete(ws.id);
    throw err;
  });
  billingCache.set(ws.id, { at: Date.now(), promise });
  return promise;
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
    return `${METER_LABELS[meter]}: ${qty}${unit !== null ? ` x ${usd(unit)}` : ""}`;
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

async function buildBillingView(ws: WorkspaceRow): Promise<BillingViewFull> {
  const warnings: string[] = [];
  const soft = <T>(label: string, p: Promise<T>): Promise<T | null> =>
    p.catch((err) => {
      warnings.push(`${label}: ${stripeErrorMessage(err)}`);
      return null;
    });
  const cust = ws.stripe_customer_id;

  // Event feed: copy recent Stripe events at most every 15 s per workspace (webhooks also write them).
  if (cust && Date.now() - (lastEventPull.get(ws.id) ?? 0) > 15_000) {
    lastEventPull.set(ws.id, Date.now());
    await soft("event feed", pullEventsForWorkspace(ws));
  }

  const base = {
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
    };
  }

  const s = stripe();
  const [sub, clockSec, grantsRaw, invoicesRes, notesRes, events, dbInvoices, triggers] = await Promise.all([
    soft("subscription", retrieveSubscription(ws.stripe_subscription_id)),
    clockNowSec(ws.stripe_test_clock_id),
    soft("credit grants", listGrants(cust)),
    soft("invoices", s.invoices.list({ customer: cust, limit: 12 })),
    soft("credit notes", s.creditNotes.list({ customer: cust, limit: 100 })),
    soft("events", recentEvents(ws.id, 25)),
    soft("invoice rows", invoicesForWorkspace(ws.id)),
    ws.stripe_alert_id ? soft("alert events", alertTriggers(ws.id)) : Promise.resolve([]),
  ]);
  const grants = grantsRaw ?? [];
  const liveSub = sub && LIVE_SUBSCRIPTION.has(sub.status) ? sub : null;
  const period = subscriptionPeriod(liveSub);

  const usableGrants = grants.filter((g) => !g.voided_at && g.amount.monetary?.currency === "usd");
  const [available, ledger, stripeTotals, preview, perGrant] = await Promise.all([
    soft("credit balance", availableAfterUsage(ws, { grants, period })),
    ledgerTotals(ws.id, period),
    period ? soft("meter summaries", stripeMeterTotals(cust, period)) : Promise.resolve(null),
    liveSub ? soft("invoice preview", s.invoices.createPreview({ subscription: liveSub.id })) : Promise.resolve(null),
    mapLimit(usableGrants, 4, async (g) => {
      const sum = await s.billing.creditBalanceSummaries
        .retrieve({ customer: cust, filter: { type: "credit_grant", credit_grant: g.id } })
        .catch(() => null);
      const b = sum?.balances.find((x) => (x.available_balance.monetary?.currency ?? "usd") === "usd");
      return [g.id, b ? (b.available_balance.monetary?.value ?? 0) : null] as const;
    }),
  ]);
  const remaining = new Map(perGrant);

  // Copy new or changed invoices into our table (trust tier and Data's period start read it).
  const known = new Map((dbInvoices ?? []).map((r) => [r.id, r]));
  const invoices = (invoicesRes?.data ?? []).filter((i) => !(i.billing_reason === "subscription_create" && i.total === 0));
  const changed = invoices.filter((i) => {
    const row = i.id ? known.get(i.id) : undefined;
    return !row || row.status !== i.status || row.amount_paid !== i.amount_paid || row.total !== i.total;
  });
  await Promise.all(changed.map((i) => soft(`invoice ${i.id}`, upsertInvoice(ws, i, { trust: false }))));
  if (changed.some((i) => i.status === "paid")) await soft("trust", reconcileTrust(ws, liveSub));

  const notesByInvoice = new Map<string, Stripe.CreditNote[]>();
  for (const cn of notesRes?.data ?? []) {
    const invId = idOf(cn.invoice as string | { id: string });
    if (!invId) continue;
    notesByInvoice.set(invId, [...(notesByInvoice.get(invId) ?? []), cn]);
  }

  const used = ledger.sheets_taken_off;
  const myTriggers = (triggers ?? []).filter((t) => t.alertId && t.alertId === ws.stripe_alert_id);
  const budgetSheets = ws.budget_sheets;

  return {
    ...base,
    // Copying invoices above can move the trust tier (reconcileTrust updates ws in place), so read it again here.
    tier: ws.tier,
    thresholdCapCents: ws.threshold_cap_cents,
    trust: { tier: ws.tier, paidInvoices: ws.paid_invoices, capCents: ws.threshold_cap_cents, rule: TRUST_RULE },
    period: { start: iso(period?.start), end: iso(period?.end), clockTime: iso(clockSec) },
    clockNow: iso(clockSec),
    usage: METERS.map((m) => ({ meter: m, label: METER_LABELS[m], quantity: ledger[m] })),
    stripeUsage: stripeTotals ? METERS.map((m) => ({ meter: m, quantity: stripeTotals[m] })) : null,
    credits: {
      availableCents: available?.availableCents ?? 0,
      ledgerCents: available?.ledgerCents ?? 0,
      stripeAvailableCents: available?.stripeAvailableCents ?? 0,
      accruedCents: available?.accruedCents ?? 0,
      grants: grants
        .filter((g) => !g.voided_at)
        .sort((a, b) => b.created - a.created)
        .map((g) => ({
          id: g.id,
          name: g.name ?? "Credit grant",
          category: g.category,
          amountCents: g.amount.monetary?.value ?? 0,
          remainingCents: remaining.get(g.id) ?? null,
          expiresAt: iso(g.expires_at),
        })),
    },
    preview: preview
      ? {
          totalCents: preview.total,
          subtotalCents: preview.subtotal,
          creditsAppliedCents: creditsApplied(preview),
          lines: preview.lines.data
            .filter((l) => l.amount !== 0 || (l.quantity ?? 0) > 0)
            .map((l) => ({ description: previewLineText(l), quantity: l.quantity ?? null, amountCents: l.amount })),
        }
      : null,
    invoices: invoices.map((i) => invoiceView(i, notesByInvoice.get(i.id ?? "") ?? [])),
    budget: {
      sheets: budgetSheets,
      alertId: ws.stripe_alert_id,
      usedSheets: used,
      triggered: budgetSheets !== null && budgetSheets > 0 && (used >= budgetSheets || myTriggers.length > 0),
    },
    events: events ?? [],
    subscription: sub ? { id: sub.id, status: sub.status } : null,
    stripeAvailableCents: available?.stripeAvailableCents ?? 0,
    accruedCents: available?.accruedCents ?? 0,
    warnings,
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
