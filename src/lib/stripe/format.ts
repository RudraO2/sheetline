// Plain-English one-line summaries of Stripe events for the event feed. Owner: Stripe.
import type Stripe from "stripe";
import { formatUsd, METER_LABELS } from "../domain/pricing";
import { meterForPrice } from "./catalog";

const dateFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const dateTimeFmt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "UTC",
});

export const fmtDate = (sec: number | null | undefined) => (sec ? dateFmt.format(new Date(sec * 1000)) : "unknown date");
export const fmtDateTime = (sec: number | null | undefined) => (sec ? `${dateTimeFmt.format(new Date(sec * 1000))} UTC` : "unknown time");
/** Money in the object's own currency (default USD). */
export const usd = (cents: number | null | undefined, currency?: string | null) => formatUsd(cents ?? 0, currency);

export function invoiceLabel(inv: Pick<Stripe.Invoice, "number" | "id">): string {
  return inv.number ? `Invoice ${inv.number}` : "Draft invoice";
}

export function creditsApplied(inv: Pick<Stripe.Invoice, "total_pretax_credit_amounts">): number {
  return (inv.total_pretax_credit_amounts ?? [])
    .filter((c) => c.type === "credit_balance_transaction")
    .reduce((s, c) => s + c.amount, 0);
}

function cardLabel(pm: Stripe.PaymentMethod | null | undefined): string | null {
  if (!pm?.card) return null;
  const brand = pm.card.brand ? pm.card.brand.charAt(0).toUpperCase() + pm.card.brand.slice(1) : "Card";
  return `${brand} ending ${pm.card.last4}`;
}

/** One plain sentence per event. Returns null for events we do not describe. */
export function summarizeEvent(event: Stripe.Event): string | null {
  const obj = event.data.object as unknown as Record<string, unknown>;
  switch (event.type) {
    case "quote.created":
      return "Rate card quote created";
    case "quote.finalized": {
      const q = obj as unknown as Stripe.Quote;
      return `Rate card quote ${q.number ?? q.id} ready to accept`;
    }
    case "quote.accepted": {
      const q = obj as unknown as Stripe.Quote;
      return `Rate card quote ${q.number ?? q.id} accepted: monthly billing per sheet has started`;
    }
    case "quote.canceled": {
      const q = obj as unknown as Stripe.Quote;
      return `Rate card quote ${q.number ?? q.id} canceled`;
    }
    case "customer.subscription.created":
      return "Subscription started: sheets are billed at the end of each month";
    case "customer.subscription.updated": {
      const sub = obj as unknown as Stripe.Subscription;
      const prev = (event.data.previous_attributes ?? {}) as Partial<Stripe.Subscription>;
      if ("billing_thresholds" in prev) {
        const cap = sub.billing_thresholds?.amount_gte;
        return cap ? `Spending cap set: Stripe invoices early once the month reaches ${usd(cap, sub.currency)}` : "Spending cap removed";
      }
      if ("items" in prev || "current_period_end" in prev) return "Subscription moved into a new billing month";
      return `Subscription updated (status ${sub.status})`;
    }
    case "customer.subscription.deleted":
      return "Subscription ended";
    case "checkout.session.completed": {
      const s = obj as unknown as Stripe.Checkout.Session;
      if (s.mode === "setup") return "Card saved through Stripe Checkout";
      if (s.metadata?.kind === "pack") {
        const packs = Number(s.metadata?.packs ?? "1") || 1;
        return `Pack bought through Stripe Checkout: ${packs} x 50-sheet pack, ${usd(s.amount_total, s.currency)}`;
      }
      return `Checkout completed: ${usd(s.amount_total, s.currency)}`;
    }
    case "checkout.session.expired":
      return "Checkout page expired without payment";
    case "invoice.created": {
      const inv = obj as unknown as Stripe.Invoice;
      return `Invoice draft for ${fmtDate(inv.period_start)} to ${fmtDate(inv.period_end)}: ${usd(inv.total, inv.currency)} after ${usd(creditsApplied(inv), inv.currency)} of credits`;
    }
    case "invoice.finalized": {
      const inv = obj as unknown as Stripe.Invoice;
      return `${invoiceLabel(inv)} finalized: ${usd(inv.amount_due, inv.currency)} due after ${usd(creditsApplied(inv), inv.currency)} of prepaid sheet credits`;
    }
    case "invoice.paid": {
      const inv = obj as unknown as Stripe.Invoice;
      return `${invoiceLabel(inv)} paid: ${usd(inv.amount_paid, inv.currency)}`;
    }
    case "invoice.payment_succeeded": {
      const inv = obj as unknown as Stripe.Invoice;
      return `${invoiceLabel(inv)} charged to the card on file: ${usd(inv.amount_paid, inv.currency)}`;
    }
    case "invoice.payment_failed": {
      const inv = obj as unknown as Stripe.Invoice;
      return `Payment failed for ${invoiceLabel(inv).toLowerCase()} (${usd(inv.amount_due, inv.currency)})`;
    }
    case "invoice.payment_action_required": {
      const inv = obj as unknown as Stripe.Invoice;
      return `${invoiceLabel(inv)} needs the customer to confirm the payment with their bank`;
    }
    case "invoice.voided": {
      const inv = obj as unknown as Stripe.Invoice;
      return `${invoiceLabel(inv)} voided`;
    }
    case "invoice.upcoming": {
      const inv = obj as unknown as Stripe.Invoice;
      return `Upcoming invoice: ${usd(inv.amount_due, inv.currency)} so far this month`;
    }
    case "invoice.updated":
      return null;
    case "billing.credit_grant.created": {
      const g = obj as unknown as Stripe.Billing.CreditGrant;
      return `Credit added: ${g.name ?? "credit grant"} (${usd(g.amount.monetary?.value, g.amount.monetary?.currency)})`;
    }
    case "billing.credit_grant.updated": {
      const g = obj as unknown as Stripe.Billing.CreditGrant;
      return `Credit updated: ${g.name ?? "credit grant"}`;
    }
    case "credit_note.created": {
      const cn = obj as unknown as Stripe.CreditNote;
      const refund = (cn.refunds ?? []).reduce((s, r) => s + (r.amount_refunded ?? 0), 0);
      const where = refund > 0 ? "back to the card" : "off the invoice";
      return `Credit note ${cn.number}: ${usd(cn.amount, cn.currency)} ${where}${cn.memo ? ` (${cn.memo})` : ""}`;
    }
    case "billing.alert.triggered": {
      const t = obj as unknown as Stripe.Billing.AlertTriggered;
      return `Budget alert: ${t.value} sheets reached this month`;
    }
    case "payment_method.attached": {
      const pm = obj as unknown as Stripe.PaymentMethod;
      return `${cardLabel(pm) ?? "Payment method"} attached`;
    }
    case "customer.updated": {
      const prev = (event.data.previous_attributes ?? {}) as Record<string, unknown>;
      if ("invoice_settings" in prev) return "Default card for invoices changed";
      if ("address" in prev) return "Billing address updated";
      return null;
    }
    case "test_helpers.test_clock.ready": {
      const c = obj as unknown as Stripe.TestHelpers.TestClock;
      return `Test clock now at ${fmtDateTime(c.frozen_time)}`;
    }
    case "test_helpers.test_clock.advancing": {
      const c = obj as unknown as Stripe.TestHelpers.TestClock;
      return `Test clock moving to ${fmtDateTime(c.frozen_time)}`;
    }
    case "charge.refunded": {
      const ch = obj as unknown as Stripe.Charge;
      return `Refund to the card: ${usd(ch.amount_refunded, ch.currency)}`;
    }
    case "payment_intent.succeeded": {
      const pi = obj as unknown as Stripe.PaymentIntent;
      return `Card charged: ${usd(pi.amount_received, pi.currency)}`;
    }
    case "payment_intent.payment_failed": {
      const pi = obj as unknown as Stripe.PaymentIntent;
      return `Card payment failed: ${pi.last_payment_error?.message ?? "declined"}`;
    }
    default:
      return null;
  }
}

/** Price ID of an invoice line (the field can be an expanded Price). */
export function linePriceId(line: Pick<Stripe.InvoiceLineItem, "pricing">): string | null {
  const p = line.pricing?.price_details?.price;
  if (!p) return null;
  return typeof p === "string" ? p : p.id;
}

/** Short label for an invoice line: "Sheets taken off: 60" when the price is ours, else Stripe's description. */
export function lineLabel(line: Stripe.InvoiceLineItem): string {
  const meter = meterForPrice(linePriceId(line));
  if (meter && line.quantity !== null) return `${METER_LABELS[meter]}: ${line.quantity}`;
  return line.description ?? "Line";
}
