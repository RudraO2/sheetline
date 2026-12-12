// Demo console: the customer's Stripe test clock, "Close the month", and the sandbox reset. Owner: Stripe. Sandbox only.
// Verified 11 Dec (docs/stripe.md): one clock advance to period end + 1 h 2 min creates the monthly invoice, applies the
// credit grants, finalizes it and charges the saved card off-session; it takes 60-90 s of real time.
import "server-only";
import { postalOptional } from "../domain/locale";
import type Stripe from "stripe";
import type { Address, Meter } from "../types";
import { db } from "../db/client";
import { stripe, stripeErrorMessage } from "./client";
import { METERS, meterForPrice } from "./catalog";
import { archiveAlert } from "./alerts";
import { invalidateBilling } from "./cache";
import { cachedClock, cachedSubscription } from "./reads";
import { emptyTotals, retrieveClock, retrieveSubscription, sleep, subscriptionPeriod, waitForClockReady, type Period } from "./core";
import { creditsApplied, fmtDateTime, linePriceId } from "./format";
import { deleteClockQuietly } from "./housekeeping";
import { RouteError } from "./http";
import { stripeCreateCustomerWithClockAndQuote } from "./index";
import { clearWorkspaceActivity, invoicesForWorkspace, loadWorkspace, updateWorkspace, usageInWindow, type WorkspaceRow } from "./store";
import { retryPendingUsage, syncAfterMonthClose, syncWorkspaceFromStripe } from "./sync";

const iso = (sec: number | null | undefined) => (sec ? new Date(sec * 1000).toISOString() : null);
const LIVE_SUBSCRIPTION = new Set(["active", "trialing", "past_due", "unpaid"]);

/** Clock advance target: past period end plus the hour Stripe waits before finalizing a draft invoice, plus 2 min. */
const FINALIZE_DELAY_SEC = 3600 + 120;

export type ClockView = { id: string; name: string | null; status: string; frozenTime: string | null; deletesAfter: string | null };

function clockView(c: Stripe.TestHelpers.TestClock): ClockView {
  return { id: c.id, name: c.name ?? null, status: c.status, frozenTime: iso(c.frozen_time), deletesAfter: iso(c.deletes_after) };
}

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

export function invoiceSummary(inv: Stripe.Invoice): InvoiceSummary {
  return {
    id: inv.id ?? "",
    number: inv.number ?? null,
    status: inv.status ?? "draft",
    billingReason: inv.billing_reason ?? null,
    periodStart: iso(inv.period_start),
    periodEnd: iso(inv.period_end),
    subtotalCents: inv.subtotal,
    creditsAppliedCents: creditsApplied(inv),
    totalCents: inv.total,
    amountPaidCents: inv.amount_paid,
    amountDueCents: inv.amount_due,
    hostedUrl: inv.hosted_invoice_url ?? null,
    pdfUrl: inv.invoice_pdf ?? null,
    finalizedAt: iso(inv.status_transitions?.finalized_at),
    paidAt: iso(inv.status_transitions?.paid_at),
    lines: (inv.lines?.data ?? []).map((l) => ({
      description: l.description,
      meter: meterForPrice(linePriceId(l)),
      quantity: l.quantity,
      amountCents: l.amount,
      creditsCents: (l.pretax_credit_amounts ?? []).reduce((s, c) => s + c.amount, 0),
    })),
  };
}

// ---------- status ----------

export type ClockStatus = {
  clock: ClockView | null;
  period: { start: string | null; end: string | null } | null;
  clockNow: string;
  subscription: { id: string; status: string } | null;
  lastInvoice: { id: string; number: string | null; status: string | null; totalCents: number | null; amountPaidCents: number | null; periodEnd: string | null; hostedUrl: string | null } | null;
  canCloseMonth: boolean;
  reason: string | null;
};

export async function clockStatus(ws: WorkspaceRow): Promise<ClockStatus> {
  // Cached reads (reads.ts): the clock only moves when Close the month advances it, which drops the cache.
  const [clock, sub, rows] = await Promise.all([
    cachedClock(ws).then((c) => c ?? null),
    cachedSubscription(ws)
      .then((x) => x ?? null)
      .catch(() => null),
    invoicesForWorkspace(ws.id).catch(() => []),
  ]);
  const live = sub && LIVE_SUBSCRIPTION.has(sub.status) ? sub : null;
  const period = subscriptionPeriod(live);
  const last = rows.find((r) => r.billing_reason?.startsWith("subscription")) ?? null;
  const lines = (last?.lines ?? {}) as { number?: string | null };
  let reason: string | null = null;
  if (!ws.stripe_customer_id) reason = "Billing is not set up for this workspace yet.";
  else if (!clock) reason = "This workspace has no Stripe test clock. Reset the sandbox to get one.";
  else if (clock.status === "advancing") reason = "The test clock is moving. Wait for it to finish.";
  else if (clock.status !== "ready") reason = `The test clock reports "${clock.status}". Reset the sandbox.`;
  else if (!period) reason = "Accept the rate card first: there is no subscription to bill yet.";
  return {
    clock: clock ? clockView(clock) : null,
    period: period ? { start: iso(period.start), end: iso(period.end) } : null,
    clockNow: iso(clock?.frozen_time) ?? new Date().toISOString(),
    subscription: sub ? { id: sub.id, status: sub.status } : null,
    lastInvoice: last
      ? {
          id: last.id,
          number: lines.number ?? null,
          status: last.status,
          totalCents: last.total,
          amountPaidCents: last.amount_paid,
          periodEnd: last.period_end,
          hostedUrl: last.hosted_invoice_url,
        }
      : null,
    canCloseMonth: reason === null,
    reason,
  };
}

// ---------- close the month ----------

export type CloseStep = { step: string; atSeconds: number; detail?: string };

export type CloseMonthResult = ClockStatus & {
  closedPeriod: { start: string | null; end: string | null };
  invoice: InvoiceSummary | null;
  trust: { tier: WorkspaceRow["tier"]; paidInvoices: number; thresholdCapCents: number | null };
  steps: CloseStep[];
  warnings: string[];
  seconds: number;
  finished: boolean;
};

/** Usage per meter in the period that our ledger says Stripe accepted. */
async function sentUsage(workspaceId: string, period: Period): Promise<Record<Meter, number>> {
  const rows = await usageInWindow(workspaceId, period.start, period.end);
  const totals = emptyTotals();
  for (const r of rows) if (r.stripe_status === "sent" && METERS.includes(r.meter)) totals[r.meter] += r.value;
  return totals;
}

/** Stripe's view of this period's usage, from the invoice preview (same numbers the invoice will use). */
async function previewUsage(subscriptionId: string): Promise<Record<Meter, number>> {
  const p = await stripe().invoices.createPreview({ subscription: subscriptionId });
  const totals = emptyTotals();
  for (const l of p.lines.data) {
    const m = meterForPrice(linePriceId(l));
    if (m) totals[m] += l.quantity ?? 0;
  }
  return totals;
}

/**
 * Meter events are processed asynchronously. An event that arrives after the month's invoice is created is not on it, so
 * before moving the clock we wait until Stripe's preview counts every event our ledger sent.
 */
async function waitForStripeUsage(subscriptionId: string, expected: Record<Meter, number>, until: number) {
  const started = Date.now();
  let seen = emptyTotals();
  for (;;) {
    seen = await previewUsage(subscriptionId).catch(() => seen);
    if (METERS.every((m) => seen[m] >= expected[m])) return { matched: true, seconds: Math.round((Date.now() - started) / 1000), seen };
    if (Date.now() > until) return { matched: false, seconds: Math.round((Date.now() - started) / 1000), seen };
    await sleep(3000);
  }
}

async function findCycleInvoice(customerId: string, period: Period): Promise<Stripe.Invoice | null> {
  const list = await stripe().invoices.list({ customer: customerId, limit: 10 });
  return list.data.find((i) => i.billing_reason === "subscription_cycle" && Math.abs(i.period_end - period.end) < 300) ?? null;
}

/**
 * Moves the customer's test clock past the end of the billing period so Stripe closes the month: invoice created with the
 * month's usage, credit grants applied, finalized, card charged. Then pulls the result into our tables (invoice, trust tier,
 * spending cap, credits ledger, event feed). Stops waiting at the time budget and reports what is still running.
 */
export async function closeMonth(ws: WorkspaceRow, opts: { budgetMs: number }): Promise<CloseMonthResult> {
  const t0 = Date.now();
  const deadline = t0 + opts.budgetMs;
  const steps: CloseStep[] = [];
  const warnings: string[] = [];
  const mark = (step: string, detail?: string) => steps.push({ step, atSeconds: Math.round((Date.now() - t0) / 100) / 10, ...(detail ? { detail } : {}) });

  if (!ws.stripe_customer_id) throw new RouteError(409, "Billing is not set up for this workspace yet.", { code: "no_customer" });
  if (!ws.stripe_test_clock_id) throw new RouteError(409, "This workspace has no Stripe test clock, so the month cannot be closed here.", { code: "no_clock" });
  // A double click must never close two months: one close at a time per workspace on this server, and the clock is checked
  // again right before it moves (another server instance may have moved it meanwhile).
  if (closing.has(ws.id)) {
    throw new RouteError(409, "This month is already being closed. Wait for that to finish, then refresh.", { code: "close_in_progress" });
  }
  closing.add(ws.id);
  try {
    return await closeMonthLocked(ws, ws.stripe_customer_id, ws.stripe_test_clock_id, { t0, deadline, steps, warnings, mark });
  } finally {
    closing.delete(ws.id);
  }
}

const closing = new Set<string>();

async function closeMonthLocked(
  ws: WorkspaceRow,
  customerId: string,
  clockId: string,
  ctx: { t0: number; deadline: number; steps: CloseStep[]; warnings: string[]; mark: (step: string, detail?: string) => void },
): Promise<CloseMonthResult> {
  const { t0, deadline, steps, warnings, mark } = ctx;
  let clock = await retrieveClock(clockId);
  if (!clock) throw new RouteError(409, "This workspace's test clock no longer exists. Reset the sandbox to start a new one.", { code: "clock_missing" });
  if (clock.status === "advancing") {
    throw new RouteError(409, "The test clock is already moving (an earlier Close the month). Wait about a minute, then refresh.", { code: "clock_busy" });
  }
  if (clock.status !== "ready") throw new RouteError(502, `Stripe reports the test clock as "${clock.status}". Reset the sandbox.`, { code: "clock_failed" });
  const startedAt = clock.frozen_time;
  const sub = await retrieveSubscription(ws.stripe_subscription_id);
  if (!sub || !LIVE_SUBSCRIPTION.has(sub.status)) {
    throw new RouteError(409, "There is no subscription to bill yet. Accept the rate card first.", { code: "no_subscription" });
  }
  const period = subscriptionPeriod(sub)!;
  mark("Billing period found", `${fmtDateTime(period.start)} to ${fmtDateTime(period.end)}`);

  // 1. Usage rows that never reached Stripe go first.
  const retried = await retryPendingUsage(ws);
  if (retried.sent || retried.failed) mark("Resent usage Stripe had not received", `${retried.sent} sent, ${retried.failed} failed`);
  if (retried.failed) warnings.push(`${retried.failed} usage event(s) could not be sent to Stripe, so they are not on this invoice.`);

  // 2. Wait until Stripe counts every sheet our ledger sent this month.
  const expected = await sentUsage(ws.id, period);
  if (METERS.some((m) => expected[m] > 0)) {
    const waited = await waitForStripeUsage(sub.id, expected, Math.min(deadline - 150_000, Date.now() + 100_000));
    const counts = METERS.map((m) => `${m} ${waited.seen[m]}/${expected[m]}`).join(", ");
    mark(waited.matched ? "Stripe counted every delivered sheet" : "Stripe was still counting sheets", `${counts} after ${waited.seconds} s`);
    if (!waited.matched) warnings.push(`Stripe had not finished counting this month's sheets (${counts}). Sheets it counts late are not on this invoice.`);
  }

  // 3. Move the clock past the period end and the one-hour draft window (unless someone else moved it while we waited).
  const before = await retrieveClock(clock.id);
  if (!before || before.status !== "ready" || before.frozen_time !== startedAt) {
    throw new RouteError(409, "Another Close the month request moved the test clock meanwhile. Refresh to see the new month.", { code: "clock_moved" });
  }
  const target = Math.max(period.end + FINALIZE_DELAY_SEC, clock.frozen_time + 60);
  await stripe().testHelpers.testClocks.advance(clock.id, { frozen_time: target });
  invalidateBilling(ws.id); // pages polling meanwhile see the clock moving
  mark("Test clock moving", `to ${fmtDateTime(target)}`);
  clock = await waitForClockReady(clock.id, deadline - 25_000);
  if (clock.status !== "ready") {
    warnings.push("The test clock is still moving. The invoice appears on the billing page when Stripe finishes, usually within a minute.");
    mark("Stopped waiting for the clock", `status ${clock.status}`);
    invalidateBilling(ws.id);
    const status = await clockStatus(ws);
    return finish(status, null, ws, false);
  }
  mark("Test clock ready", fmtDateTime(clock.frozen_time));

  // 4. The month's invoice: wait for Stripe to finish it; finalize or charge it ourselves only if Stripe did not.
  let inv: Stripe.Invoice | null = null;
  for (let i = 0; i < 10; i++) {
    inv = await findCycleInvoice(customerId, period);
    if (inv && inv.status !== "draft" && (inv.status !== "open" || i >= 3)) break;
    if (Date.now() > deadline - 15_000) break;
    await sleep(2000);
  }
  if (inv?.status === "draft") {
    if (inv.automatically_finalizes_at && inv.automatically_finalizes_at > clock.frozen_time && Date.now() < deadline - 40_000) {
      await stripe().testHelpers.testClocks.advance(clock.id, { frozen_time: inv.automatically_finalizes_at + 120 });
      clock = await waitForClockReady(clock.id, deadline - 20_000);
      mark("Moved the clock past the invoice's finalization time");
    } else {
      await stripe()
        .invoices.finalizeInvoice(inv.id!, { auto_advance: true })
        .catch((err) => warnings.push(`Stripe did not finalize the invoice: ${stripeErrorMessage(err)}`));
      mark("Finalized the invoice");
    }
    inv = (await findCycleInvoice(customerId, period)) ?? inv;
  }
  if (inv?.status === "open" && inv.amount_remaining > 0) {
    try {
      inv = await stripe().invoices.pay(inv.id!, { off_session: true });
      mark("Charged the saved card");
    } catch (err) {
      const msg = stripeErrorMessage(err).replace(/^\[req_[A-Za-z0-9]+\]\s*/, "");
      warnings.push(`The card was not charged: ${msg} The invoice stays open; the customer can pay it from the hosted invoice page.`);
      mark("Card charge failed", msg);
    }
  }
  if (inv) mark(`Invoice ${inv.number ?? inv.id} is ${inv.status}`, `total ${(inv.total / 100).toFixed(2)} USD, paid ${(inv.amount_paid / 100).toFixed(2)} USD`);
  else warnings.push("Stripe has not created the month's invoice yet. It appears on the billing page when it does.");

  // 5. Our tables: the month's invoice, trust tier and spending cap, budget alert, event feed (full sync if no invoice).
  const synced = inv ? await syncAfterMonthClose(ws.id, inv) : await syncWorkspaceFromStripe(ws.id);
  for (const e of synced.errors) warnings.push(`Sync: ${e}`);
  invalidateBilling(ws.id);
  mark("App updated from Stripe", "invoice, credits and trust tier saved; the event feed fills in within a minute");
  const fresh = synced.workspace ?? ws;
  const status = await clockStatus(fresh);
  return finish(status, inv, fresh, true);

  function finish(status: ClockStatus, invoice: Stripe.Invoice | null, w: WorkspaceRow, finished: boolean): CloseMonthResult {
    return {
      ...status,
      closedPeriod: { start: iso(period.start), end: iso(period.end) },
      invoice: invoice ? invoiceSummary(invoice) : null,
      trust: { tier: w.tier, paidInvoices: w.paid_invoices, thresholdCapCents: w.threshold_cap_cents },
      steps,
      warnings,
      seconds: Math.round((Date.now() - t0) / 1000),
      finished,
    };
  }
}

// ---------- reset ----------

function fullAddress(a: Partial<Address> | null | undefined): Address | null {
  if (!a?.line1 || !a.city || !a.country || a.country.toUpperCase() === "IN" || (!a.postal_code && !postalOptional(a.country))) return null;
  return { line1: a.line1, ...(a.line2 ? { line2: a.line2 } : {}), city: a.city, state: a.state ?? "", postal_code: a.postal_code ?? "", country: a.country };
}

export type ResetResult = { workspace: WorkspaceRow; oldClockDeleted: boolean; clock: ClockView | null };

/**
 * Starts the visitor's workspace over: new test clock (frozen at now), new Stripe customer and rate card quote. Then the old
 * clock is deleted (that deletes the old customer and subscription), and the workspace's jobs, usage, credits, invoices and
 * event feed are removed. Company name, contact and address stay. The new customer is created first, so a Stripe failure
 * leaves the old workspace untouched.
 */
export async function resetWorkspace(ws: WorkspaceRow, fallbackAddress: Address): Promise<ResetResult> {
  const address = fullAddress(ws.address) ?? fallbackAddress;
  const created = await stripeCreateCustomerWithClockAndQuote({
    workspaceId: ws.id,
    companyName: ws.company_name,
    contactName: ws.contact_name,
    email: ws.email,
    address,
    currency: ws.currency,
  });
  await archiveAlert(ws.stripe_alert_id);
  let oldClockDeleted = false;
  if (ws.stripe_test_clock_id && ws.stripe_test_clock_id !== created.testClockId) {
    oldClockDeleted = await deleteClockQuietly(ws.stripe_test_clock_id);
  } else if (ws.stripe_customer_id && ws.stripe_customer_id !== created.customerId) {
    await stripe()
      .customers.del(ws.stripe_customer_id)
      .catch((err) => console.warn("[stripe] old customer delete failed", stripeErrorMessage(err)));
  }
  await clearWorkspaceActivity(ws.id);
  if (ws.stripe_quote_id) {
    await db()
      .storage.from("plans")
      .remove([`quotes/${ws.id}/${ws.stripe_quote_id}.pdf`])
      .catch(() => null);
  }
  await updateWorkspace(ws.id, {
    address: address as WorkspaceRow["address"],
    stripe_customer_id: created.customerId,
    stripe_test_clock_id: created.testClockId,
    stripe_quote_id: created.quoteId,
    quote_status: created.quoteId ? "open" : null,
    quote_pdf_url: created.quotePdfUrl,
    stripe_subscription_id: null,
    stripe_alert_id: null,
    budget_sheets: null,
    default_payment_method: null,
    card_fingerprint: null,
    card_brand: null,
    card_last4: null,
    trial_granted: false,
    paid_invoices: 0,
    tier: "prepaid",
    threshold_cap_cents: null,
    status: created.quoteId ? "quoted" : "new",
  });
  // stripe_setup_error (migration 003) is not in our row type: clear it separately and ignore a missing column.
  await db().from("workspaces").update({ stripe_setup_error: null }).eq("id", ws.id);
  invalidateBilling(ws.id);
  const fresh = (await loadWorkspace(ws.id)) ?? ws;
  const clock = await retrieveClock(created.testClockId).catch(() => null);
  return { workspace: fresh, oldClockDeleted, clock: clock ? clockView(clock) : null };
}
