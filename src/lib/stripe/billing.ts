// Billing page data (BillingView) and the monthly sheet budget. Owner: Stripe.
// Reading the billing page also works as a pull sync: invoices are copied to our table (which moves the trust tier) and
// recent Stripe events are copied into the feed, so the page is right even before the webhook endpoint is registered.
import "server-only";
import type Stripe from "stripe";
import type { BillingView } from "../types";
import { METER_LABELS } from "../domain/pricing";
import { stripe, stripeErrorMessage } from "./client";
import { catalog, METERS, meterForPrice } from "./catalog";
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
import { pullEventsForWorkspace, upsertInvoice } from "./sync";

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
  subscription: { id: string; status: string } | null;
  customerId: string | null;
  testClockId: string | null;
  stripeAvailableCents: number;
  accruedCents: number;
  budgetMeter: "sheets_taken_off";
  warnings: string[];
};

// ---------- small in-memory cache: several components ask for /api/billing at once ----------

const TTL_MS = 4000;
const cache = new Map<string, { at: number; promise: Promise<BillingViewFull> }>();
const lastEventPull = new Map<string, number>();

export function invalidateBilling(workspaceId: string): void {
  cache.delete(workspaceId);
  lastEventPull.delete(workspaceId);
}

export function getBillingView(ws: WorkspaceRow, opts: { fresh?: boolean } = {}): Promise<BillingViewFull> {
  const hit = cache.get(ws.id);
  if (!opts.fresh && hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const promise = buildBillingView(ws).catch((err) => {
    cache.delete(ws.id);
    throw err;
  });
  cache.set(ws.id, { at: Date.now(), promise });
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

export function invoiceTitle(inv: Pick<Stripe.Invoice, "billing_reason" | "period_end">): string {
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
    budgetMeter: "sheets_taken_off" as const,
  };
  if (!cust) {
    const events = (await soft("events", recentEvents(ws.id, 25))) ?? [];
    return {
      ...base,
      period: { start: null, end: null, clockTime: null },
      usage: METERS.map((m) => ({ meter: m, label: METER_LABELS[m], quantity: 0 })),
      stripeUsage: null,
      credits: { availableCents: 0, ledgerCents: 0, grants: [] },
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
  await Promise.all(
    invoices
      .filter((i) => {
        const row = i.id ? known.get(i.id) : undefined;
        return !row || row.status !== i.status || row.amount_paid !== i.amount_paid || row.total !== i.total;
      })
      .map((i) => soft(`invoice ${i.id}`, upsertInvoice(ws, i))),
  );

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
    period: { start: iso(period?.start), end: iso(period?.end), clockTime: iso(clockSec) },
    usage: METERS.map((m) => ({ meter: m, label: METER_LABELS[m], quantity: ledger[m] })),
    stripeUsage: stripeTotals ? METERS.map((m) => ({ meter: m, quantity: stripeTotals[m] })) : null,
    credits: {
      availableCents: available?.availableCents ?? 0,
      ledgerCents: available?.ledgerCents ?? 0,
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

function alertTitle(ws: WorkspaceRow, sheets: number): string {
  return `Sheetline budget: ${sheets} sheets taken off this month (${ws.company_name})`.slice(0, 100);
}

async function archiveAlert(alertId: string | null): Promise<void> {
  if (!alertId) return;
  await stripe()
    .billing.alerts.archive(alertId)
    .catch((err) => console.warn("[stripe] alert archive failed", alertId, stripeErrorMessage(err)));
}

async function createAlert(ws: WorkspaceRow, sheets: number): Promise<{ id: string | null; reason: string | null }> {
  if (!ws.stripe_customer_id) return { id: null, reason: "Billing is not set up yet, so only the in-app check runs." };
  try {
    const alert = await stripe().billing.alerts.create({
      alert_type: "usage_threshold",
      title: alertTitle(ws, sheets),
      usage_threshold: {
        gte: sheets,
        meter: catalog.meters.sheets_taken_off,
        recurrence: "one_time",
        filters: [{ type: "customer", customer: ws.stripe_customer_id }],
      },
    });
    return { id: alert.id, reason: null };
  } catch (err) {
    return { id: null, reason: `Stripe did not create the usage alert (${stripeErrorMessage(err)}). The budget is still checked in the app.` };
  }
}

/**
 * Stores the monthly sheet budget and creates a Stripe usage alert on the sheets_taken_off meter for this customer
 * (verified 11 Dec: alerts work for test-clock customers, before and after the clock moves). 0 or null clears the budget.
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

/**
 * Stripe usage alerts fire once ("one_time" is the only recurrence), so after a month closes the alert is replaced
 * with a fresh one for the new month.
 */
export async function renewBudgetAlert(ws: WorkspaceRow): Promise<string | null> {
  if (!ws.budget_sheets) return null;
  await archiveAlert(ws.stripe_alert_id);
  const created = await createAlert(ws, ws.budget_sheets);
  await updateWorkspace(ws.id, { stripe_alert_id: created.id });
  return created.id;
}
