// Keeps our database in step with Stripe. Owner: Stripe.
// - applyStripeEvent(event): one idempotent handler used by the webhook (and by the pull feed, without side effects).
// - syncWorkspaceFromStripe(workspaceId): pull-based reconciliation so the app is correct with no webhooks at all
//   (local dev has no public URL) and when webhooks are slow. Called after user actions.
// Business rules (docs/SPEC.md "Trust sets credit"):
// - card saved -> $60 promotional "Trial: first 10 sheets", once per card fingerprint. In the sandbox every visitor types the
//   same Stripe test cards, so the check counts accounts opened in the same browser (TRIAL_CARD_SCOPE=global counts all).
// - pack bought (Checkout payment, metadata.kind=pack) -> paid credit grant of $250 per pack, card becomes the invoice default
// - subscription invoice paid with real money (card charge, or paid credits from a pack) -> paid_invoices + 1; the first one
//   -> tier trusted with a $1,000 billing threshold (billing_thresholds.amount_gte), $2,500 after 3 such invoices
// - a new monthly invoice -> the budget usage alert is renewed for the new month
import "server-only";
import type Stripe from "stripe";
import type { Meter } from "../types";
import { formatMoney, rateCard, toCurrency } from "../domain/pricing";
import { stripe, stripeErrorMessage } from "./client";
import {
  clockNowSec,
  createCreditGrant,
  isDuplicateMeterEvent,
  listGrants,
  retrieveSubscription,
  subscriptionPeriod,
} from "./core";
import { creditsApplied, linePriceId, summarizeEvent } from "./format";
import { meterForPrice } from "./catalog";
import { renewBudgetAlertForNewMonth } from "./alerts";
import { background, invalidateBilling } from "./cache";
import {
  TRIAL_GRANTED_TYPE,
  TRIAL_REFUSED_TYPE,
  eventIdsRecorded,
  loadWorkspace,
  markUsage,
  otherTrialWithFingerprint,
  paidSubscriptionInvoiceRows,
  patchInvoiceLines,
  recordCredit,
  recordEventRow,
  recordEventRows,
  trialLedgerHit,
  unsentUsage,
  updateWorkspace,
  upsertInvoiceRow,
  workspaceByClock,
  workspaceByCustomer,
  type CreditKind,
  type InvoiceRow,
  type WorkspacePatch,
  type WorkspaceRow,
} from "./store";

/**
 * Events to enable on the production webhook endpoint (docs/stripe.md lists them for the Dashboard).
 * Every type here is handled or summarized below; anything else Stripe sends is recorded only if it maps to a workspace.
 */
export const WEBHOOK_EVENT_TYPES = [
  "checkout.session.completed",
  "checkout.session.expired",
  "quote.finalized",
  "quote.accepted",
  "quote.canceled",
  "customer.updated",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.created",
  "invoice.finalized",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
  "invoice.voided",
  "invoice.upcoming",
  "billing.credit_grant.created",
  "billing.credit_grant.updated",
  "credit_note.created",
  "billing.alert.triggered",
  "test_helpers.test_clock.ready",
] as const;

/** Types the pull feed copies from the Events API when webhooks are not set up (the list call allows 20 types). */
export const FEED_EVENT_TYPES = WEBHOOK_EVENT_TYPES.filter((t) => t !== "billing.credit_grant.updated");

/** "browser" (default): one trial per card among accounts opened in the same browser. "global": one trial per card, full stop. */
export function trialCardScope(): "browser" | "global" {
  return process.env.TRIAL_CARD_SCOPE === "global" ? "global" : "browser";
}

const iso = (sec: number | null | undefined) => (sec ? new Date(sec * 1000).toISOString() : null);
const idOf = (x: string | { id: string } | null | undefined) => (x ? (typeof x === "string" ? x : x.id) : null);

// ---------- workspace resolution ----------

function customerOf(obj: Record<string, unknown>): string | null {
  const c = obj.customer as string | { id: string } | null | undefined;
  return idOf(c ?? null);
}

/**
 * The workspace an event belongs to, or null. An object that names a customer must name the workspace's current customer:
 * after a demo reset the old customer's events (subscription deleted, old invoices) still carry the workspace id in their
 * metadata, and they must not land in the new month's data.
 */
export async function resolveWorkspaceForEvent(event: Stripe.Event): Promise<WorkspaceRow | null> {
  const obj = event.data.object as unknown as Record<string, unknown>;
  const meta = (obj.metadata ?? {}) as Record<string, string>;
  const objectType = obj.object as string | undefined;
  const customerId = objectType === "customer" ? (obj.id as string) : customerOf(obj);
  const belongs = (ws: WorkspaceRow | null) => (ws && (!customerId || ws.stripe_customer_id === customerId) ? ws : null);
  if (meta.workspace_id) {
    const ws = await loadWorkspace(meta.workspace_id).catch(() => null);
    if (ws) return belongs(ws);
  }
  if (customerId) {
    const ws = await workspaceByCustomer(customerId);
    if (ws) return ws;
    // Fall back to the customer's own metadata (set when we created it).
    try {
      const c = await stripe().customers.retrieve(customerId);
      const wid = !("deleted" in c && c.deleted) ? (c as Stripe.Customer).metadata?.workspace_id : undefined;
      if (wid) return belongs(await loadWorkspace(wid));
    } catch {
      /* deleted or unknown customer */
    }
    return null;
  }
  if (objectType === "test_helpers.test_clock") return workspaceByClock(obj.id as string);
  return null;
}

// ---------- event handling ----------

function compactPayload(event: Stripe.Event): unknown {
  const obj = { ...(event.data.object as unknown as Record<string, unknown>) };
  if (obj.lines && typeof obj.lines === "object") {
    const lines = (obj.lines as { data?: unknown[] }).data ?? [];
    obj.lines = { count: lines.length };
  }
  return { object: obj, previous_attributes: event.data.previous_attributes ?? null, api_version: event.api_version, created: event.created };
}

/**
 * Records the event in stripe_events with a one-line summary and applies its business effects. Idempotent: replaying the
 * same event changes nothing. With source "pull" only the feed row is written (state comes from syncWorkspaceFromStripe).
 */
export async function applyStripeEvent(
  event: Stripe.Event,
  opts: { source?: "webhook" | "pull" } = {},
): Promise<{ workspaceId: string | null; summary: string | null; inserted: boolean }> {
  const ws = await resolveWorkspaceForEvent(event);
  if (!ws) return { workspaceId: null, summary: null, inserted: false };
  const summary = summarizeEvent(event);
  const { inserted } = await recordEventRow({
    id: event.id,
    type: event.type,
    workspaceId: ws.id,
    summary,
    payload: compactPayload(event),
    receivedAt: opts.source === "pull" ? (iso(event.created) ?? undefined) : undefined,
  });
  if (opts.source !== "pull") {
    await applySideEffects(event, ws);
    invalidateBilling(ws.id);
  }
  return { workspaceId: ws.id, summary, inserted };
}

async function applySideEffects(event: Stripe.Event, ws: WorkspaceRow): Promise<void> {
  const obj = event.data.object as unknown;
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      await processCheckoutSession((obj as Stripe.Checkout.Session).id, ws);
      return;
    }
    case "quote.finalized":
    case "quote.accepted":
    case "quote.canceled": {
      await reconcileQuote(ws, obj as Stripe.Quote);
      return;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      await reconcileSubscription(ws, obj as Stripe.Subscription);
      return;
    }
    case "invoice.created":
    case "invoice.updated":
    case "invoice.finalized":
    case "invoice.paid":
    case "invoice.payment_succeeded":
    case "invoice.payment_failed":
    case "invoice.payment_action_required":
    case "invoice.voided":
    case "invoice.marked_uncollectible": {
      await upsertInvoice(ws, obj as Stripe.Invoice);
      return;
    }
    case "billing.credit_grant.created":
    case "billing.credit_grant.updated": {
      await recordGrantCredit(ws, obj as Stripe.Billing.CreditGrant);
      return;
    }
    case "credit_note.created": {
      await recordCreditNoteCredit(ws, obj as Stripe.CreditNote);
      return;
    }
    case "customer.updated": {
      const prev = (event.data.previous_attributes ?? {}) as Record<string, unknown>;
      if ("invoice_settings" in prev) await refreshCard(ws);
      return;
    }
    default:
      return;
  }
}

// ---------- quote and subscription ----------

function statusForSubscription(sub: Stripe.Subscription): WorkspaceRow["status"] {
  if (["active", "trialing", "past_due"].includes(sub.status)) return "active";
  return "paused";
}

async function reconcileQuote(ws: WorkspaceRow, quote: Stripe.Quote): Promise<void> {
  if (ws.stripe_quote_id && quote.id !== ws.stripe_quote_id) return; // an older quote from before a reset
  const patch: WorkspacePatch = { quote_status: quote.status };
  if (quote.status === "accepted") {
    const subId = idOf(quote.subscription);
    if (subId) patch.stripe_subscription_id = subId;
    patch.status = "active";
  } else if (quote.status === "open" && ws.status === "new") {
    patch.status = "quoted";
  }
  await updateWorkspace(ws.id, patch);
  Object.assign(ws, patch);
}

async function reconcileSubscription(ws: WorkspaceRow, sub: Stripe.Subscription): Promise<void> {
  if (idOf(sub.customer) !== ws.stripe_customer_id) return;
  if (ws.stripe_subscription_id && ws.stripe_subscription_id !== sub.id) {
    // Keep the workspace on its own subscription; adopt another only if ours ended.
    const ours = await retrieveSubscription(ws.stripe_subscription_id);
    if (ours && ours.status !== "canceled" && ours.status !== "incomplete_expired") return;
  }
  const patch: WorkspacePatch = { stripe_subscription_id: sub.id, status: statusForSubscription(sub) };
  await updateWorkspace(ws.id, patch);
  Object.assign(ws, patch);
}

// ---------- cards, trial, packs ----------

function cardPatch(pm: Stripe.PaymentMethod | null): WorkspacePatch {
  if (!pm?.card) return {};
  return {
    default_payment_method: pm.id,
    card_brand: pm.card.brand ?? null,
    card_last4: pm.card.last4 ?? null,
    card_fingerprint: pm.card.fingerprint ?? null,
  };
}

function cardName(pm: Stripe.PaymentMethod | null): string {
  if (!pm?.card) return "this card";
  const brand = pm.card.brand ? pm.card.brand.charAt(0).toUpperCase() + pm.card.brand.slice(1) : "Card";
  return `${brand} ending ${pm.card.last4}`;
}

/** Makes this card the default for invoices and copies brand/last4/fingerprint to the workspace. */
async function adoptCard(ws: WorkspaceRow, pm: Stripe.PaymentMethod): Promise<void> {
  if (!ws.stripe_customer_id) return;
  const customer = await stripe().customers.retrieve(ws.stripe_customer_id);
  if ("deleted" in customer && customer.deleted) return;
  const current = idOf((customer as Stripe.Customer).invoice_settings?.default_payment_method ?? null);
  if (current !== pm.id) {
    await stripe().customers.update(ws.stripe_customer_id, { invoice_settings: { default_payment_method: pm.id } });
  }
  const patch = cardPatch(pm);
  await updateWorkspace(ws.id, patch);
  Object.assign(ws, patch);
}

async function refreshCard(ws: WorkspaceRow): Promise<Stripe.PaymentMethod | null> {
  if (!ws.stripe_customer_id) return null;
  const s = stripe();
  const customer = await s.customers.retrieve(ws.stripe_customer_id, { expand: ["invoice_settings.default_payment_method"] });
  if ("deleted" in customer && customer.deleted) return null;
  let pm = (customer as Stripe.Customer).invoice_settings?.default_payment_method as Stripe.PaymentMethod | string | null;
  if (typeof pm === "string") pm = await s.paymentMethods.retrieve(pm);
  if (!pm) {
    // A card saved through Checkout but not yet made the default (no webhook ran): adopt the newest card.
    const cards = await s.paymentMethods.list({ customer: ws.stripe_customer_id, type: "card", limit: 5 });
    const newest = cards.data.sort((a, b) => b.created - a.created)[0];
    if (newest) {
      await adoptCard(ws, newest);
      return newest;
    }
    return null;
  }
  const patch = cardPatch(pm);
  if (patch.default_payment_method !== ws.default_payment_method || patch.card_fingerprint !== ws.card_fingerprint) {
    await updateWorkspace(ws.id, patch);
    Object.assign(ws, patch);
  }
  return pm;
}

export type TrialOutcome = { granted: boolean; already: boolean; reason: string | null; grantId?: string };

/**
 * The $60 trial, once per card fingerprint. Idempotent.
 * Scope: with a visitor id (the browser that opened Checkout) and the default "browser" scope, only accounts opened in the
 * same browser count, because every sandbox visitor types the same Stripe test card numbers. Without a visitor id, or with
 * TRIAL_CARD_SCOPE=global, every account counts.
 */
export async function ensureTrial(ws: WorkspaceRow, pm: Stripe.PaymentMethod | null, opts: { visitorId?: string | null } = {}): Promise<TrialOutcome> {
  if (ws.trial_granted) return { granted: true, already: true, reason: null };
  if (!ws.stripe_customer_id) return { granted: false, already: false, reason: "No Stripe customer yet." };
  const fp = pm?.card?.fingerprint ?? null;
  if (!fp) return { granted: false, already: false, reason: "Stripe did not return a card fingerprint, so the free trial could not be checked." };

  const visitorId = opts.visitorId ?? null;
  const sameBrowserOnly = trialCardScope() === "browser" && !!visitorId;
  const other = sameBrowserOnly
    ? await trialLedgerHit(ws.id, fp, visitorId)
    : ((await trialLedgerHit(ws.id, fp, null)) ?? (await otherTrialWithFingerprint(ws.id, fp).then((o) => (o ? { workspaceId: o.id } : null))));
  if (other) {
    const where = sameBrowserOnly ? "another Sheetline account opened in this browser" : "another Sheetline account";
    const reason = `The free trial was not added: ${cardName(pm)} already received it on ${where}. One trial per card. Buy a 50-sheet pack to queue work.`;
    await recordEventRow({
      id: `sl_trial_refused_${ws.id}_${fp.slice(-10)}`,
      type: TRIAL_REFUSED_TYPE,
      workspaceId: ws.id,
      summary: `Free trial refused: ${cardName(pm)} already got the trial on ${where}`,
      payload: { reason: "card_fingerprint_already_used", other_workspace: other.workspaceId, card: cardName(pm), scope: sameBrowserOnly ? "browser" : "global" },
    });
    return { granted: false, already: false, reason };
  }

  const grants = await listGrants(ws.stripe_customer_id);
  const existing = grants.find((g) => g.metadata?.kind === "trial" && !g.voided_at);
  const grant =
    existing ??
    (await createCreditGrant({
      customerId: ws.stripe_customer_id,
      name: "Trial: first 10 sheets",
      category: "promotional",
      amountCents: rateCard(ws.currency).trialCents,
      currency: ws.currency,
      metadata: { workspace_id: ws.id, kind: "trial" },
      idempotencyKey: `sl-trial-${ws.id}-${ws.stripe_customer_id}`,
    }));
  await updateWorkspace(ws.id, { trial_granted: true });
  ws.trial_granted = true;
  await recordCredit({
    workspaceId: ws.id,
    kind: "trial",
    amountCents: grant.amount.monetary?.value ?? rateCard(ws.currency).trialCents,
    stripeObjectId: grant.id,
    stripeObjectType: "credit_grant",
    note: `Trial: first 10 sheets (${cardName(pm)})`,
  });
  // Trial ledger row (hidden from the feed): which card, from which browser, got the trial on this workspace.
  await recordEventRow({
    id: `sl_trial_${ws.id}`,
    type: TRIAL_GRANTED_TYPE,
    workspaceId: ws.id,
    summary: `Free trial added: ${formatMoney(grant.amount.monetary?.value ?? rateCard(ws.currency).trialCents, grant.amount.monetary?.currency ?? ws.currency)} of promotional sheet credits for ${cardName(pm)}`,
    payload: { fingerprint: fp, visitor_id: visitorId, card: cardName(pm), grant: grant.id },
  });
  return { granted: true, already: !!existing, reason: null, grantId: grant.id };
}

export type PackOutcome = { grantId: string; amountCents: number; packs: number };

/** Paid credit grant for a completed pack Checkout. Idempotent per Checkout Session. */
export async function ensurePackGrant(ws: WorkspaceRow, session: Stripe.Checkout.Session, grants?: Stripe.Billing.CreditGrant[]): Promise<PackOutcome | null> {
  if (!ws.stripe_customer_id) return null;
  if (session.mode !== "payment" || session.metadata?.kind !== "pack" || session.payment_status !== "paid") return null;
  const packs = Math.max(1, parseInt(session.metadata?.packs ?? "1", 10) || 1);
  const amountCents = session.amount_total ?? packs * rateCard(ws.currency).packCents;
  const all = grants ?? (await listGrants(ws.stripe_customer_id));
  const grant =
    all.find((g) => g.metadata?.checkout_session === session.id) ??
    (await createCreditGrant({
      customerId: ws.stripe_customer_id,
      name: packs > 1 ? `Prepaid sheet credits: ${packs} x 50-sheet pack` : "Prepaid sheet credits: 50-sheet pack",
      category: "paid",
      amountCents,
      // The pack was paid in the session's currency; the grant must be in the customer's billing currency to apply.
      currency: session.currency ?? ws.currency,
      metadata: { workspace_id: ws.id, kind: "pack", checkout_session: session.id, packs: String(packs) },
      idempotencyKey: `sl-pack-${session.id}`,
    }));
  await recordCredit({
    workspaceId: ws.id,
    kind: "pack",
    amountCents,
    stripeObjectId: grant.id,
    stripeObjectType: "credit_grant",
    note: `${packs} x 50-sheet pack of prepaid sheet credits, paid through Checkout`,
  });
  return { grantId: grant.id, amountCents, packs };
}

export type CheckoutOutcome = {
  sessionId: string;
  mode: string | null; // "setup" | "payment" | "subscription"
  kind: "setup" | "pack" | "other";
  status: string | null;
  paymentStatus: string | null;
  /** True when the session belongs to the workspace's current Stripe customer. */
  owned: boolean;
  card: { brand: string | null; last4: string | null } | null;
  trial: TrialOutcome | null;
  pack: PackOutcome | null;
};

/** Applies a Checkout Session's results: default card, trial, pack grant. Safe to call from the webhook and the return page. */
export async function processCheckoutSession(sessionId: string, wsIn?: WorkspaceRow | null): Promise<CheckoutOutcome> {
  const s = stripe();
  const session = await s.checkout.sessions.retrieve(sessionId, {
    expand: ["setup_intent.payment_method", "payment_intent.payment_method"],
  });
  const kind: CheckoutOutcome["kind"] = session.mode === "setup" ? "setup" : session.metadata?.kind === "pack" ? "pack" : "other";
  const outcome: CheckoutOutcome = {
    sessionId: session.id,
    mode: session.mode ?? null,
    kind,
    status: session.status ?? null,
    paymentStatus: session.payment_status ?? null,
    owned: false,
    card: null,
    trial: null,
    pack: null,
  };
  let ws = wsIn ?? null;
  if (!ws && session.metadata?.workspace_id) ws = await loadWorkspace(session.metadata.workspace_id);
  if (!ws && idOf(session.customer)) ws = await workspaceByCustomer(idOf(session.customer)!);
  if (!ws) return outcome;
  if (idOf(session.customer) !== ws.stripe_customer_id) return outcome; // session from a previous customer (before a reset)
  outcome.owned = true;
  if (session.status !== "complete") return outcome;

  let pm: Stripe.PaymentMethod | null = null;
  if (session.mode === "setup") {
    const si = session.setup_intent as Stripe.SetupIntent | null;
    pm = (si?.payment_method as Stripe.PaymentMethod | null) ?? null;
  } else if (session.mode === "payment") {
    const pi = session.payment_intent as Stripe.PaymentIntent | null;
    pm = (pi?.payment_method as Stripe.PaymentMethod | null) ?? null;
  }
  if (typeof pm === "string") pm = await s.paymentMethods.retrieve(pm);
  if (pm?.card) {
    // The card is attached to the customer for setup mode and for payment mode with setup_future_usage.
    if (idOf(pm.customer) === ws.stripe_customer_id) await adoptCard(ws, pm);
    outcome.card = { brand: pm.card.brand ?? null, last4: pm.card.last4 ?? null };
    outcome.trial = await ensureTrial(ws, pm, { visitorId: session.metadata?.visitor_id ?? null });
  }
  if (kind === "pack") outcome.pack = await ensurePackGrant(ws, session);
  return outcome;
}

// ---------- invoices and trust ----------

function invoiceLines(inv: Stripe.Invoice) {
  return (inv.lines?.data ?? []).map((l) => ({
    id: l.id,
    description: l.description,
    quantity: l.quantity,
    amount: l.amount,
    price: linePriceId(l),
    meter: meterForPrice(linePriceId(l)),
    credits: (l.pretax_credit_amounts ?? []).reduce((s, c) => s + c.amount, 0),
  }));
}

/**
 * invoices.lines (jsonb) holds { number, subtotal, credits_applied, finalized_at, paid_at, items: [...] } so the billing page
 * can show the invoice number and credits without another Stripe call. Trust bookkeeping adds paid_credits_cents and
 * promo_credits_cents later (see trustInvoiceCount).
 */
export async function upsertInvoice(ws: WorkspaceRow, inv: Stripe.Invoice, opts: { trust?: boolean } = {}): Promise<void> {
  if (!inv.id) return;
  const changed = await upsertInvoiceRow({
    id: inv.id,
    workspace_id: ws.id,
    status: inv.status ?? null,
    billing_reason: inv.billing_reason ?? null,
    amount_due: inv.amount_due,
    amount_paid: inv.amount_paid,
    total: inv.total,
    currency: inv.currency,
    hosted_invoice_url: inv.hosted_invoice_url ?? null,
    invoice_pdf: inv.invoice_pdf ?? null,
    period_start: iso(inv.period_start),
    period_end: iso(inv.period_end),
    lines: {
      number: inv.number,
      subtotal: inv.subtotal,
      credits_applied: creditsApplied(inv),
      finalized_at: iso(inv.status_transitions?.finalized_at),
      paid_at: iso(inv.status_transitions?.paid_at),
      test_clock: idOf(inv.test_clock as string | { id: string } | null),
      kind: inv.metadata?.kind ?? null,
      packs: inv.metadata?.packs ?? null,
      items: invoiceLines(inv),
    },
  });
  // A new monthly invoice means a new month started: the one-time budget alert is renewed for it (once per invoice).
  if (changed && inv.billing_reason === "subscription_cycle") {
    await renewBudgetAlertForNewMonth(ws, inv.id).catch((err) => console.warn("[stripe] budget alert renewal failed", stripeErrorMessage(err)));
  }
  if (changed && inv.status === "paid" && opts.trust !== false) await reconcileTrust(ws);
}

type LinesJson = { credits_applied?: number; paid_credits_cents?: number; promo_credits_cents?: number } & Record<string, unknown>;

const linesOf = (r: InvoiceRow): LinesJson => (r.lines && typeof r.lines === "object" ? (r.lines as LinesJson) : {});

/** Which credit grants paid how much of each invoice, split into paid (bought in a pack) and promotional (trial, late). */
async function creditSplitByInvoice(customerId: string): Promise<Map<string, { paid: number; promotional: number }>> {
  const out = new Map<string, { paid: number; promotional: number }>();
  let n = 0;
  for await (const t of stripe().billing.creditBalanceTransactions.list({ customer: customerId, limit: 100, expand: ["data.credit_grant"] })) {
    if (++n > 500) break;
    const applied = t.type === "debit" ? t.debit?.credits_applied : null;
    if (!applied) continue;
    const invId = idOf(applied.invoice as string | { id: string });
    if (!invId) continue;
    const grant = t.credit_grant as Stripe.Billing.CreditGrant | string;
    const category = typeof grant === "string" ? null : grant.category;
    const amount = t.debit?.amount?.monetary?.value ?? 0;
    const cur = out.get(invId) ?? { paid: 0, promotional: 0 };
    if (category === "paid") cur.paid += amount;
    else cur.promotional += amount;
    out.set(invId, cur);
  }
  return out;
}

/**
 * Paid subscription invoices that were paid with real money: a card charge (amount_paid > 0) or prepaid credits the customer
 * bought (a paid credit grant). An invoice covered only by the free trial or late-delivery credits does not count.
 * For $0 invoices the paid/promotional split comes from Stripe's credit balance transactions and is stored on the row.
 */
export async function trustInvoiceCount(ws: WorkspaceRow): Promise<number> {
  const rows = await paidSubscriptionInvoiceRows(ws.id);
  const unknown = rows.filter((r) => (r.amount_paid ?? 0) === 0 && (linesOf(r).credits_applied ?? 0) > 0 && linesOf(r).paid_credits_cents === undefined);
  if (unknown.length && ws.stripe_customer_id) {
    const split = await creditSplitByInvoice(ws.stripe_customer_id);
    for (const r of unknown) {
      const s = split.get(r.id);
      const lines = linesOf(r);
      // Only store a complete split; if Stripe has not written every transaction yet, count it on the next sync.
      if (!s || s.paid + s.promotional < (lines.credits_applied ?? 0)) continue;
      await patchInvoiceLines(r.id, lines, { paid_credits_cents: s.paid, promo_credits_cents: s.promotional });
      r.lines = { ...lines, paid_credits_cents: s.paid, promo_credits_cents: s.promotional };
    }
  }
  return rows.filter((r) => (r.amount_paid ?? 0) > 0 || (linesOf(r).paid_credits_cents ?? 0) > 0).length;
}

/** Recounts invoices paid with real money and sets tier, cap and the subscription's billing threshold. Idempotent. */
export async function reconcileTrust(ws: WorkspaceRow, sub?: Stripe.Subscription | null): Promise<void> {
  const paid = await trustInvoiceCount(ws);
  const patch: WorkspacePatch = {};
  if (paid !== ws.paid_invoices) patch.paid_invoices = paid;
  let cap: number | null = ws.threshold_cap_cents;
  if (paid >= 1) {
    if (ws.tier !== "trusted") patch.tier = "trusted";
    const rc = rateCard(toCurrency(ws.currency));
    cap = paid >= 3 ? rc.capRaisedCents : rc.capStartCents;
    if (cap !== ws.threshold_cap_cents) patch.threshold_cap_cents = cap;
  }
  if (Object.keys(patch).length) {
    await updateWorkspace(ws.id, patch);
    Object.assign(ws, patch);
  }
  if (paid >= 1 && cap && ws.stripe_subscription_id) {
    const current = sub !== undefined ? sub : await retrieveSubscription(ws.stripe_subscription_id);
    if (current && ["active", "past_due", "trialing"].includes(current.status) && current.billing_thresholds?.amount_gte !== cap) {
      await stripe().subscriptions.update(current.id, { billing_thresholds: { amount_gte: cap, reset_billing_cycle_anchor: false } });
    }
  }
}

// ---------- credits ledger rows ----------

function creditKind(meta: Record<string, string> | null | undefined, fallback: CreditKind): CreditKind {
  const k = meta?.kind;
  return k === "trial" || k === "pack" || k === "late" || k === "goodwill" ? k : fallback;
}

function metaMeter(meta: Record<string, string> | null | undefined): Meter | null {
  const m = meta?.meter;
  return m === "sheets_taken_off" || m === "sheets_revised" || m === "rush_sheets" ? m : null;
}

export async function recordGrantCredit(ws: WorkspaceRow, grant: Stripe.Billing.CreditGrant): Promise<void> {
  if (idOf(grant.customer as string | { id: string } | null) !== ws.stripe_customer_id) return;
  await recordCredit({
    workspaceId: ws.id,
    kind: creditKind(grant.metadata, "goodwill"),
    amountCents: grant.amount.monetary?.value ?? 0,
    stripeObjectId: grant.id,
    stripeObjectType: "credit_grant",
    sheetId: grant.metadata?.sheet_id ?? null,
    meter: metaMeter(grant.metadata),
    note: grant.name ?? null,
  });
  if (grant.metadata?.kind === "trial" && !ws.trial_granted && !grant.voided_at) {
    await updateWorkspace(ws.id, { trial_granted: true });
    ws.trial_granted = true;
  }
}

export async function recordCreditNoteCredit(ws: WorkspaceRow, cn: Stripe.CreditNote): Promise<void> {
  if (idOf(cn.customer as string | { id: string }) !== ws.stripe_customer_id) return;
  await recordCredit({
    workspaceId: ws.id,
    kind: creditKind(cn.metadata, "late"),
    amountCents: cn.total,
    stripeObjectId: cn.id,
    stripeObjectType: "credit_note",
    sheetId: cn.metadata?.sheet_id ?? null,
    meter: metaMeter(cn.metadata),
    note: cn.memo ?? `Credit note ${cn.number}`,
  });
}

// ---------- usage retry ----------

/**
 * Re-sends usage rows that never reached Stripe (stripe_status pending/failed). Stripe dedupes on the identifier, so a row that
 * did arrive is simply marked sent. Rows from a month that is already invoiced are reported at the current clock time.
 */
export async function retryPendingUsage(ws: WorkspaceRow): Promise<{ sent: number; failed: number }> {
  if (!ws.stripe_customer_id) return { sent: 0, failed: 0 };
  const rows = await unsentUsage(ws.id);
  if (rows.length === 0) return { sent: 0, failed: 0 };
  const [sub, clockNow] = await Promise.all([retrieveSubscription(ws.stripe_subscription_id), clockNowSec(ws.stripe_test_clock_id)]);
  const period = subscriptionPeriod(sub);
  let sent = 0;
  let failed = 0;
  for (const r of rows) {
    let ts = Math.floor(Date.parse(r.occurred_at) / 1000);
    if (period && ts < period.start) ts = clockNow;
    try {
      await stripe().billing.meterEvents.create({
        event_name: r.meter,
        payload: { stripe_customer_id: ws.stripe_customer_id, value: String(r.value) },
        identifier: r.identifier,
        timestamp: ts,
      });
      await markUsage(r.id, { stripe_status: "sent", error: null, occurred_at: new Date(ts * 1000).toISOString() });
      sent++;
    } catch (err) {
      if (isDuplicateMeterEvent(err)) {
        await markUsage(r.id, { stripe_status: "sent", error: null });
        sent++;
      } else {
        await markUsage(r.id, { stripe_status: "failed", error: stripeErrorMessage(err).slice(0, 500) });
        failed++;
      }
    }
  }
  return { sent, failed };
}

// ---------- pull sync ----------

/** Newest event time already copied per workspace (minus an overlap), so later pulls read only the newest page. */
const pullCursor = new Map<string, number>();

/**
 * Copies recent Stripe events for this workspace into stripe_events so the feed works without webhooks. Slow in this sandbox
 * (an events.list page takes 4-16 s), so callers run it in the background; `deadlineMs` stops paging and keeps what it has.
 */
export async function pullEventsForWorkspace(ws: WorkspaceRow, opts: { deadlineMs?: number } = {}): Promise<number> {
  if (!ws.stripe_customer_id) return 0;
  const started = Math.floor(Date.now() / 1000);
  const since = Math.max(Math.floor(Date.parse(ws.created_at) / 1000) - 3600, started - 29 * 86400, pullCursor.get(ws.id) ?? 0);
  // Events are account-wide (every demo visitor shares the sandbox): read up to 300 recent ones and keep this workspace's.
  const recent: Stripe.Event[] = [];
  let cut = false;
  for await (const e of stripe().events.list({ created: { gte: since }, types: [...FEED_EVENT_TYPES], limit: 100 })) {
    recent.push(e);
    if (recent.length >= 300) break;
    if (opts.deadlineMs && Date.now() > opts.deadlineMs) {
      cut = true;
      break;
    }
  }
  if (!cut) pullCursor.set(ws.id, started - 300);
  const mine = recent.filter((e) => {
    const obj = e.data.object as unknown as Record<string, unknown>;
    if (obj.object === "customer") return obj.id === ws.stripe_customer_id;
    if (obj.object === "test_helpers.test_clock") return obj.id === ws.stripe_test_clock_id;
    const customer = customerOf(obj);
    // Objects of a previous customer (before a demo reset) still carry this workspace id in metadata: skip them.
    if (customer) return customer === ws.stripe_customer_id;
    return ((obj.metadata ?? {}) as Record<string, string>).workspace_id === ws.id;
  });
  if (mine.length === 0) return 0;
  const known = await eventIdsRecorded(mine.map((e) => e.id));
  const fresh = mine.filter((e) => !known.has(e.id)).reverse();
  return recordEventRows(
    fresh.map((e) => ({
      id: e.id,
      type: e.type,
      workspaceId: ws.id,
      summary: summarizeEvent(e),
      payload: compactPayload(e),
      receivedAt: iso(e.created) ?? undefined,
    })),
  );
}

/** Starts a bounded event pull after the response (or right away outside a request). */
export function pullEventsInBackground(ws: WorkspaceRow): void {
  background("event feed pull", pullEventsForWorkspace(ws, { deadlineMs: Date.now() + 20_000 }));
}

export type SyncResult = {
  ok: boolean;
  reason?: string;
  workspace: WorkspaceRow | null;
  subscription: Stripe.Subscription | null;
  invoices: Stripe.Invoice[];
  grants: Stripe.Billing.CreditGrant[];
  creditNotes: Stripe.CreditNote[];
  /** The free trial check made by this sync (null when the workspace already had it or has no card). */
  trial: TrialOutcome | null;
  eventsAdded: number;
  errors: string[];
};

/**
 * Pull-based reconciliation of one workspace with Stripe: quote, subscription, default card (+ fingerprint and trial), pack
 * purchases, invoices (+ trust tier and billing threshold), credit grants and credit notes, and the event feed.
 */
export async function syncWorkspaceFromStripe(workspaceId: string, opts: { events?: boolean } = {}): Promise<SyncResult> {
  const errors: string[] = [];
  const ws = await loadWorkspace(workspaceId);
  const empty: SyncResult = { ok: false, workspace: ws, subscription: null, invoices: [], grants: [], creditNotes: [], trial: null, eventsAdded: 0, errors };
  if (!ws) return { ...empty, reason: "Workspace not found" };
  if (!ws.stripe_customer_id) return { ...empty, reason: "Workspace has no Stripe customer yet" };
  const s = stripe();
  const cust = ws.stripe_customer_id;
  const soft = <T>(label: string, p: Promise<T>): Promise<T | null> =>
    p.catch((err) => {
      errors.push(`${label}: ${stripeErrorMessage(err)}`);
      return null;
    });

  const [quote, subById, invoicesRes, grants, notesRes, sessionsRes] = await Promise.all([
    ws.stripe_quote_id ? soft("quote", s.quotes.retrieve(ws.stripe_quote_id)) : Promise.resolve(null),
    soft("subscription", retrieveSubscription(ws.stripe_subscription_id)),
    soft("invoices", s.invoices.list({ customer: cust, limit: 24 })),
    soft("grants", listGrants(cust)),
    soft("credit notes", s.creditNotes.list({ customer: cust, limit: 50 })),
    soft("checkout sessions", s.checkout.sessions.list({ customer: cust, limit: 20 })),
  ]);

  // Quote
  if (quote) await reconcileQuote(ws, quote);

  // Subscription: from the workspace, else the accepted quote, else the customer's newest live subscription.
  let sub = subById;
  if (!sub && quote?.status === "accepted" && quote.subscription) sub = await soft("quote subscription", retrieveSubscription(idOf(quote.subscription)));
  if (!sub) {
    const list = await soft("subscriptions", s.subscriptions.list({ customer: cust, status: "all", limit: 5 }));
    sub = list?.data.find((x) => x.status !== "canceled" && x.status !== "incomplete_expired") ?? null;
  }
  if (sub) await reconcileSubscription(ws, sub);

  // Card + trial. The browser that opened the newest finished Checkout decides the trial scope (see ensureTrial); without a
  // finished one, the newest Checkout this customer opened (the card most likely came from that browser).
  const pm = await soft("card", refreshCard(ws));
  const byNewest = [...(sessionsRes?.data ?? [])].filter((cs) => cs.metadata?.visitor_id).sort((a, b) => b.created - a.created);
  const visitorId = (byNewest.find((cs) => cs.status === "complete") ?? byNewest[0])?.metadata?.visitor_id ?? null;
  let trial: TrialOutcome | null = null;
  if (pm && !ws.trial_granted) trial = await soft("trial", ensureTrial(ws, pm, { visitorId }));

  // Packs bought through Checkout
  for (const cs of sessionsRes?.data ?? []) {
    if (cs.mode === "payment" && cs.metadata?.kind === "pack" && cs.status === "complete" && cs.payment_status === "paid") {
      await soft(`pack ${cs.id}`, ensurePackGrant(ws, cs, grants ?? undefined));
    }
  }

  // Invoices (oldest first, a few at a time), then trust once; the credits ledger and the feed run alongside.
  const invoices = invoicesRes?.data ?? [];
  const freshGrants = grants ?? [];
  const creditNotes = notesRes?.data ?? [];
  await Promise.all([
    (async () => {
      await eachLimit([...invoices].reverse(), 4, (inv) => soft(`invoice ${inv.id}`, upsertInvoice(ws, inv, { trust: false })));
      await soft("trust", reconcileTrust(ws, sub));
    })(),
    (async () => {
      await eachLimit(freshGrants, 4, (g) => soft(`grant ${g.id}`, recordGrantCredit(ws, g)));
      await eachLimit(creditNotes, 4, (cn) => soft(`credit note ${cn.id}`, recordCreditNoteCredit(ws, cn)));
    })(),
  ]);
  // The event feed (4-30 s of Events API paging here) never holds the answer back.
  if (opts.events !== false) pullEventsInBackground(ws);
  invalidateBilling(ws.id);

  const fresh = await loadWorkspace(workspaceId);
  return { ok: true, workspace: fresh, subscription: sub, invoices, grants: freshGrants, creditNotes, trial, eventsAdded: 0, errors };
}

async function eachLimit<T>(items: T[], limit: number, fn: (t: T) => Promise<unknown>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

/**
 * After the demo console closes a month: store the month's invoice, recount trust (tier, cap, billing threshold), renew the
 * budget alert and copy the new events into the feed. Much faster than a full sync; the billing page fills in the rest.
 */
export async function syncAfterMonthClose(workspaceId: string, inv: Stripe.Invoice): Promise<{ workspace: WorkspaceRow | null; eventsAdded: number; errors: string[] }> {
  const errors: string[] = [];
  const ws = await loadWorkspace(workspaceId);
  if (!ws) return { workspace: null, eventsAdded: 0, errors: ["Workspace not found"] };
  const soft = <T>(label: string, p: Promise<T>): Promise<T | null> =>
    p.catch((err) => {
      errors.push(`${label}: ${stripeErrorMessage(err)}`);
      return null;
    });
  await soft(`invoice ${inv.id}`, upsertInvoice(ws, inv, { trust: false }));
  await soft("trust", reconcileTrust(ws));
  // The month's invoice events reach the feed by webhook, or by this pull after the answer is sent (it takes 4-30 s here).
  pullEventsInBackground(ws);
  return { workspace: await loadWorkspace(workspaceId), eventsAdded: 0, errors };
}
