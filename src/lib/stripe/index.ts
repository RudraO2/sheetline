// Stripe functions other owners call (signatures in src/lib/contracts.ts). Owner: Stripe. Server only.
// Verified behaviour of this sandbox is written up in docs/stripe.md.
import "server-only";
import type Stripe from "stripe";
import type { StripeContracts } from "../contracts";
import type { Address } from "../types";
import { stripe, stripeErrorMessage } from "./client";
import { meterPrice } from "./catalog";
import { postalOptional } from "../domain/locale";
import { toCurrency } from "../domain/pricing";
import {
  availableAfterUsage,
  clockNowSec,
  createCreditGrant,
  creditBalanceCents,
  isDuplicateMeterEvent,
  nowSec,
  retrieveClock,
  retrieveSubscription,
  subscriptionPeriod,
} from "./core";
import { linePriceId } from "./format";
import { cleanupStaleClocks } from "./housekeeping";
import { createRateCardQuote, warmQuotePdf } from "./quote";
import { loadWorkspace, updateWorkspace, usageForSheet, workspaceByCustomer } from "./store";

export { createRateCardQuote };

export const QUOTE_PDF_ROUTE = "/api/quote/pdf";

function assertExportAddress(address: Address) {
  if (!address.line1 || !address.city || !address.country || (!address.postal_code && !postalOptional(address.country))) {
    throw new Error("A full billing address (street, city, postal code, country) is needed before billing can be set up.");
  }
  if (address.country.toUpperCase() === "IN") {
    throw new Error("Sheetline bills customers outside India only. Use a billing address outside India.");
  }
}

function stripeAddress(a: Address): Stripe.AddressParam {
  return {
    line1: a.line1,
    line2: a.line2 || undefined,
    city: a.city,
    state: a.state || undefined,
    postal_code: a.postal_code || undefined,
    country: a.country.toUpperCase(),
  };
}

async function createClock(name: string): Promise<Stripe.TestHelpers.TestClock> {
  const s = stripe();
  try {
    return await s.testHelpers.testClocks.create({ frozen_time: nowSec(), name });
  } catch (err) {
    // Most likely the sandbox's test clock limit: delete clocks no workspace uses, then try once more.
    const removed = await cleanupStaleClocks().catch(() => 0);
    if (removed === 0) throw err;
    return s.testHelpers.testClocks.create({ frozen_time: nowSec(), name });
  }
}

export const stripeCreateCustomerWithClockAndQuote: StripeContracts["stripeCreateCustomerWithClockAndQuote"] = async (input) => {
  assertExportAddress(input.address);
  const s = stripe();
  const clock = await createClock(`Sheetline: ${input.companyName} (${input.workspaceId.slice(0, 8)})`.slice(0, 300));
  const customer = await s.customers.create(
    {
      name: input.companyName,
      business_name: input.companyName,
      ...(input.contactName ? { individual_name: input.contactName } : {}),
      ...(input.email ? { email: input.email } : {}),
      address: stripeAddress(input.address),
      preferred_locales: [input.address.country.toUpperCase() === "US" ? "en-US" : input.address.country.toUpperCase() === "GB" ? "en-GB" : "en"],
      description: "Sheetline takeoff customer (sandbox demo)",
      test_clock: clock.id,
      metadata: { workspace_id: input.workspaceId, app: "sheetline", ...(input.contactName ? { contact_name: input.contactName } : {}) },
    },
    { idempotencyKey: `sl-customer-${input.workspaceId}-${clock.id}` },
  );
  let quoteId: string | null = null;
  let quotePdfUrl: string | null = null;
  try {
    const quote = await createRateCardQuote(customer.id, input.workspaceId, "", toCurrency(input.currency));
    quoteId = quote.id;
    quotePdfUrl = QUOTE_PDF_ROUTE;
    warmQuotePdf(input.workspaceId, quote.id);
  } catch (err) {
    // Without a quote the customer can still accept the rate card: /api/quote/accept then creates the subscription directly.
    console.error("[stripe] rate card quote failed", input.workspaceId, stripeErrorMessage(err));
  }
  return { customerId: customer.id, testClockId: clock.id, quoteId, quotePdfUrl };
};

export const stripeUpdateCustomer: StripeContracts["stripeUpdateCustomer"] = async (customerId, input) => {
  const params: Stripe.CustomerUpdateParams = {};
  if (input.companyName) {
    params.name = input.companyName;
    params.business_name = input.companyName;
  }
  if (input.email !== undefined) params.email = input.email ?? "";
  if (input.address) {
    assertExportAddress(input.address);
    params.address = stripeAddress(input.address);
  }
  if (Object.keys(params).length === 0) return;
  await stripe().customers.update(customerId, params);
};

export const stripeClockNow: StripeContracts["stripeClockNow"] = async (testClockId) => {
  if (!testClockId) return new Date();
  const clock = await retrieveClock(testClockId);
  return clock ? new Date(clock.frozen_time * 1000) : new Date();
};

/**
 * Sends one meter event. The timestamp is left to Stripe: verified on 11 Dec that Stripe stamps a test-clock customer's
 * event with the clock's frozen time (and real time for customers without a clock), so usage always lands in the
 * subscription's current period, even after the clock has moved a month ahead of real time.
 * A repeated identifier is a 400 from Stripe ("An event already exists with identifier ..."); we report it as ok.
 */
export const stripeRecordUsage: StripeContracts["stripeRecordUsage"] = async (input) => {
  const fallbackTs = async () => (input.testClockId ? await clockNowSec(input.testClockId).catch(() => nowSec()) : nowSec());
  if (!input.customerId) return { ok: false, error: "No Stripe customer for this workspace yet.", timestamp: nowSec() };
  if (!(input.value > 0)) return { ok: false, error: "Usage value must be greater than 0.", timestamp: nowSec() };
  try {
    const ev = await stripe().billing.meterEvents.create({
      event_name: input.meter,
      payload: { stripe_customer_id: input.customerId, value: String(input.value) },
      identifier: input.identifier.slice(0, 100),
    });
    return { ok: true, timestamp: ev.timestamp };
  } catch (err) {
    if (isDuplicateMeterEvent(err)) return { ok: true, timestamp: await fallbackTs() };
    return { ok: false, error: stripeErrorMessage(err), timestamp: await fallbackTs() };
  }
};

/**
 * Prepaid sheet credits the customer can still spend this month, in cents: Stripe's available credit balance (summed per
 * scope, see core.creditBalanceCents) minus this period's usage so far from our ledger. Stripe only draws grants down when
 * the month's invoice finalizes, so its own available balance does not move during the month.
 */
export const stripeAvailableCreditCents: StripeContracts["stripeAvailableCreditCents"] = async (customerId) => {
  const ws = await workspaceByCustomer(customerId);
  if (!ws) return (await creditBalanceCents(customerId)).available;
  return (await availableAfterUsage(ws)).availableCents;
};

/**
 * Credits back a late sheet.
 * - Month still open (the usual case): promotional credit grant scoped to that meter's price, applied at month end.
 * - Month already invoiced: line-level credit note on that invoice. Verified 11 Dec: Stripe prorates a line credit by the
 *   share of the line that prepaid credits covered, and the refund must equal the preview's post_payment_amount. So the
 *   card-paid share is refunded through the credit note and the credit-paid share comes back as a promotional grant.
 * Does not insert a `credits` row: the deliver flow (owner: Data) owns that row and stores the id returned here.
 */
export const stripeGrantLateCredit: StripeContracts["stripeGrantLateCredit"] = async (input) => {
  const ws = await loadWorkspace(input.workspaceId);
  const currency = toCurrency(ws?.currency);
  const priceId = meterPrice(input.meter, currency);
  const subId = ws?.stripe_subscription_id ?? null;
  const period = subscriptionPeriod(await retrieveSubscription(subId).catch(() => null));
  const usage = ws ? await usageForSheet(ws.id, input.sheetId, input.meter).catch(() => null) : null;
  const billedAt = usage ? Math.floor(Date.parse(usage.occurred_at) / 1000) : null;
  const meta = { workspace_id: input.workspaceId, kind: "late", sheet_id: input.sheetId, meter: input.meter };

  if (period && billedAt !== null && billedAt < period.start) {
    const viaNote = await creditInvoicedSheet({ ...input, priceId, currency, billedAt, meta }).catch((err) => {
      console.error("[stripe] late credit note failed, using a credit grant", stripeErrorMessage(err));
      return null;
    });
    if (viaNote) return viaNote;
  }

  const grant = await createCreditGrant({
    customerId: input.customerId,
    name: input.label,
    category: "promotional",
    amountCents: input.amountCents,
    currency,
    prices: [priceId],
    metadata: meta,
    idempotencyKey: `sl-late-${input.sheetId}-${input.meter}`,
  });
  return { type: "credit_grant", id: grant.id };
};

async function creditInvoicedSheet(input: {
  workspaceId: string;
  customerId: string;
  amountCents: number;
  label: string;
  sheetId: string;
  priceId: string;
  currency: string;
  billedAt: number;
  meta: Record<string, string>;
}): Promise<{ type: "credit_note" | "credit_grant"; id: string } | null> {
  const s = stripe();
  const invoices = await s.invoices.list({ customer: input.customerId, limit: 24 });
  const inv = invoices.data.find(
    (i) =>
      (i.status === "paid" || i.status === "open") &&
      i.billing_reason?.startsWith("subscription") &&
      i.period_start <= input.billedAt &&
      input.billedAt < i.period_end,
  );
  if (!inv?.id) return null;
  const lines = await s.invoices.listLineItems(inv.id, { limit: 100 });
  const line = lines.data.find((l) => linePriceId(l) === input.priceId && l.amount > 0);
  if (!line) return null;
  const amount = Math.min(input.amountCents, line.amount);
  const memo = `${input.label}. Credited because the sheet was delivered after the promised time.`.slice(0, 500);
  const preview = await s.creditNotes.preview({
    invoice: inv.id,
    lines: [{ type: "invoice_line_item", invoice_line_item: line.id, amount }],
  });
  const cardShare = inv.status === "paid" ? preview.post_payment_amount : preview.pre_payment_amount;
  let note: Stripe.CreditNote | null = null;
  if (preview.total > 0) {
    note = await s.creditNotes.create(
      {
        invoice: inv.id,
        lines: [{ type: "invoice_line_item", invoice_line_item: line.id, amount }],
        ...(inv.status === "paid" && preview.post_payment_amount > 0 ? { refund_amount: preview.post_payment_amount } : {}),
        memo,
        metadata: input.meta,
      },
      { idempotencyKey: `sl-late-cn-${input.sheetId}-${input.priceId}` },
    );
  }
  // The part of the line that prepaid credits paid for comes back as credits (Stripe does not restore used grants).
  const creditShare = input.amountCents - (note ? cardShare : 0);
  let grant: Stripe.Billing.CreditGrant | null = null;
  if (creditShare > 0) {
    grant = await createCreditGrant({
      customerId: input.customerId,
      name: `${input.label} (prepaid credits returned)`,
      category: "promotional",
      amountCents: creditShare,
      currency: input.currency,
      prices: [input.priceId],
      metadata: { ...input.meta, credit_note: note?.id ?? "" },
      idempotencyKey: `sl-late-rest-${input.sheetId}-${input.priceId}`,
    });
  }
  if (note) {
    return { type: "credit_note", id: note.id };
  }
  return grant ? { type: "credit_grant", id: grant.id } : null;
}

/**
 * Puts the rate card quote in the workspace's billing currency (`workspaces.currency`), after the customer changed the
 * billing country at onboarding. Cancels the open quote and finalizes a new one with that currency's metered prices.
 * Refused once the rate card is accepted: Stripe fixes a customer's currency with the first subscription.
 */
export async function stripeRateCardForCurrency(workspaceId: string): Promise<{ quoteId: string; currency: string; replaced: boolean }> {
  const ws = await loadWorkspace(workspaceId);
  if (!ws?.stripe_customer_id) throw new Error("Billing is not set up for this workspace yet.");
  const currency = toCurrency(ws.currency);
  if (ws.stripe_subscription_id) {
    const sub = await retrieveSubscription(ws.stripe_subscription_id).catch(() => null);
    if (sub && sub.status !== "canceled" && sub.status !== "incomplete_expired") {
      if (sub.currency === currency) return { quoteId: ws.stripe_quote_id ?? "", currency, replaced: false };
      throw new Error(`The rate card is already accepted in ${sub.currency.toUpperCase()}. The billing currency cannot change after that.`);
    }
  }
  const s = stripe();
  const old = ws.stripe_quote_id ? await s.quotes.retrieve(ws.stripe_quote_id).catch(() => null) : null;
  if (old && old.currency === currency && (old.status === "open" || old.status === "draft")) {
    return { quoteId: old.id, currency, replaced: false };
  }
  if (old && (old.status === "open" || old.status === "draft")) await s.quotes.cancel(old.id).catch(() => null);
  const quote = await createRateCardQuote(ws.stripe_customer_id, ws.id, `-${currency}-${Date.now()}`, currency);
  await updateWorkspace(ws.id, { stripe_quote_id: quote.id, quote_status: quote.status, quote_pdf_url: QUOTE_PDF_ROUTE });
  warmQuotePdf(ws.id, quote.id);
  return { quoteId: quote.id, currency, replaced: true };
}
