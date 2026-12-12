// Rate card quote: PDF (cached, Stripe takes 11-15 s to render it) and acceptance. Owner: Stripe.
import "server-only";
import { after } from "next/server";
import type Stripe from "stripe";
import { db } from "../db/client";
import { stripe, stripeErrorMessage } from "./client";
import { meteredPriceIds } from "./catalog";
import { CURRENCY_NAMES, formatMoney, rateCard, toCurrency } from "../domain/pricing";
import { clockNowSec, retrieveSubscription } from "./core";
import { updateWorkspace, type WorkspaceRow } from "./store";

const BUCKET = "plans";
const pdfPath = (workspaceId: string, quoteId: string) => `quotes/${workspaceId}/${quoteId}.pdf`;
const idOf = (x: string | { id: string } | null | undefined) => (x ? (typeof x === "string" ? x : x.id) : null);

async function fetchQuotePdf(quoteId: string): Promise<Uint8Array> {
  const stream = await stripe().quotes.pdf(quoteId);
  const chunks: Buffer[] = [];
  for await (const c of stream as AsyncIterable<Buffer | string>) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
  return new Uint8Array(Buffer.concat(chunks));
}

async function cacheQuotePdf(workspaceId: string, quoteId: string): Promise<Uint8Array> {
  const bytes = await fetchQuotePdf(quoteId);
  const { error } = await db()
    .storage.from(BUCKET)
    .upload(pdfPath(workspaceId, quoteId), bytes, { contentType: "application/pdf", upsert: true });
  if (error) console.warn("[stripe] quote PDF cache write failed", error.message);
  return bytes;
}

/** Quote PDF bytes: from our storage cache, else from Stripe (and cached for next time). */
export async function quotePdfBytes(workspaceId: string, quoteId: string): Promise<Uint8Array> {
  const cached = await db().storage.from(BUCKET).download(pdfPath(workspaceId, quoteId));
  if (cached.data && !cached.error) return new Uint8Array(await cached.data.arrayBuffer());
  return cacheQuotePdf(workspaceId, quoteId);
}

/** Renders the PDF in the background after the current response, so the first click on the PDF link is fast. */
export function warmQuotePdf(workspaceId: string, quoteId: string): void {
  try {
    after(async () => {
      await cacheQuotePdf(workspaceId, quoteId).catch((err) => console.warn("[stripe] quote PDF warm-up failed", stripeErrorMessage(err)));
    });
  } catch {
    // Outside a request (scripts): nothing to warm.
  }
}

/** Quote text in the customer's currency, from the same rate card as the Stripe prices. */
function quoteText(currencyIn?: string | null) {
  const cur = toCurrency(currencyIn);
  const rc = rateCard(cur);
  const m = (c: number) => formatMoney(c, cur);
  const [t1, t2, t3] = rc.takeoffTiers;
  return {
    header: "Sheetline rate card",
    description:
      "Drywall, plasterboard and paint takeoffs, billed per drawing sheet at the end of each month. " +
      `New sheet taken off: ${m(t1.cents)} each for sheets 1-100 in a month, ${m(t2.cents)} for 101-300, ${m(t3.cents)} from 301. ` +
      `Sheet the architect replaced in an addendum: ${m(rc.revisedCents)}. Rush (24-hour) delivery: ${m(rc.rushCents)} extra per sheet. ` +
      "Sheets that do not matter for the board or paint trades, and addenda that only change specs, are free. " +
      "A sheet delivered after the promised time is credited back automatically.",
    footer:
      `Prices in ${CURRENCY_NAMES[cur]} (${cur.toUpperCase()}). Usage is invoiced monthly and charged to the card you save. ` +
      "Prepaid sheet credits (the trial or 50-sheet packs) are used before your card is charged.",
  };
}

/**
 * Rate card quote with the three metered prices, finalized so the customer can download and accept it.
 * Verified 11 Dec: Quotes accept meter-backed metered prices (no quantity); the quote total shows $0.00.
 */
export async function createRateCardQuote(customerId: string, workspaceId: string, keySuffix = "", currency?: string | null): Promise<Stripe.Quote> {
  const s = stripe();
  const cur = toCurrency(currency);
  const text = quoteText(cur);
  const quote = await s.quotes.create(
    {
      customer: customerId,
      // One price set per currency: Quotes do not support multi-currency prices (docs.stripe.com/products-prices/manage-prices).
      line_items: meteredPriceIds(cur).map((price) => ({ price })),
      collection_method: "charge_automatically",
      header: text.header,
      description: text.description,
      footer: text.footer,
      metadata: { workspace_id: workspaceId, app: "sheetline", currency: cur },
    },
    { idempotencyKey: `sl-quote-${customerId}${cur === "usd" ? "" : `-${cur}`}${keySuffix}` },
  );
  return quote.status === "draft" ? s.quotes.finalizeQuote(quote.id) : quote;
}

export type AcceptResult = { subscriptionId: string; quoteId: string | null; quoteStatus: string | null; alreadyAccepted: boolean; via: "quote" | "direct" };

/**
 * Accepts the workspace's rate card quote; Stripe then creates the subscription with the three metered prices
 * (verified 11 Dec: accepting a quote with meter-backed prices works and the subscription starts at the clock's time).
 * Expired or canceled quotes are replaced. If quotes fail altogether, the subscription is created directly.
 */
export async function acceptRateCard(ws: WorkspaceRow): Promise<AcceptResult> {
  if (!ws.stripe_customer_id) throw new Error("Billing is not set up for this workspace yet.");
  const s = stripe();
  const existing = await retrieveSubscription(ws.stripe_subscription_id);
  if (existing && existing.status !== "canceled" && existing.status !== "incomplete_expired") {
    return { subscriptionId: existing.id, quoteId: ws.stripe_quote_id, quoteStatus: ws.quote_status, alreadyAccepted: true, via: "quote" };
  }

  let quote: Stripe.Quote | null = null;
  try {
    quote = ws.stripe_quote_id ? await s.quotes.retrieve(ws.stripe_quote_id) : null;
    if (quote?.status === "accepted" && quote.subscription) {
      const subId = idOf(quote.subscription)!;
      await updateWorkspace(ws.id, { quote_status: "accepted", stripe_subscription_id: subId, status: "active" });
      return { subscriptionId: subId, quoteId: quote.id, quoteStatus: "accepted", alreadyAccepted: true, via: "quote" };
    }
    const now = await clockNowSec(ws.stripe_test_clock_id);
    const wrongCurrency = !!quote && quote.currency !== toCurrency(ws.currency) && quote.status !== "accepted";
    if (!quote || wrongCurrency || quote.status === "canceled" || (quote.status === "open" && quote.expires_at <= now)) {
      if (quote && wrongCurrency && quote.status === "open") await s.quotes.cancel(quote.id).catch(() => null);
      quote = await createRateCardQuote(ws.stripe_customer_id, ws.id, quote ? `-${Date.now()}` : "", ws.currency);
      await updateWorkspace(ws.id, { stripe_quote_id: quote.id, quote_status: quote.status, quote_pdf_url: "/api/quote/pdf" });
    }
    if (quote.status === "draft") quote = await s.quotes.finalizeQuote(quote.id);
    const accepted = await s.quotes.accept(quote.id);
    const subId = idOf(accepted.subscription);
    if (!subId) throw new Error("Stripe accepted the quote but returned no subscription.");
    await updateWorkspace(ws.id, { stripe_quote_id: accepted.id, quote_status: accepted.status, stripe_subscription_id: subId, status: "active" });
    return { subscriptionId: subId, quoteId: accepted.id, quoteStatus: accepted.status, alreadyAccepted: false, via: "quote" };
  } catch (err) {
    console.error("[stripe] quote acceptance failed, creating the subscription directly", stripeErrorMessage(err));
  }

  const sub = await s.subscriptions.create(
    {
      customer: ws.stripe_customer_id,
      items: meteredPriceIds(ws.currency).map((price) => ({ price })),
      collection_method: "charge_automatically",
      metadata: { workspace_id: ws.id, app: "sheetline", created_without_quote: "true" },
    },
    { idempotencyKey: `sl-sub-${ws.stripe_customer_id}${toCurrency(ws.currency) === "usd" ? "" : `-${toCurrency(ws.currency)}`}` },
  );
  await updateWorkspace(ws.id, { stripe_subscription_id: sub.id, status: "active", quote_status: quote?.status ?? ws.quote_status });
  return { subscriptionId: sub.id, quoteId: quote?.id ?? null, quoteStatus: quote?.status ?? null, alreadyAccepted: false, via: "direct" };
}
