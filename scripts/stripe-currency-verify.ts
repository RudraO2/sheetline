// Verifies multi-currency usage billing end to end in the sandbox, per currency (default gbp):
// quote with that currency's metered prices -> accept -> subscription in that currency -> credit grants in that
// currency -> credit balance summary -> meter events -> invoice preview -> billing threshold -> Checkout setup and
// pack sessions -> card saved -> month closed with the test clock -> invoice paid in that currency.
// Creates its own test clock and deletes it at the end. Prints object ids and amounts only, never keys.
//
//   npx tsx scripts/stripe-currency-verify.ts [gbp|eur|aud|cad|aed|sgd|nzd|usd] [--no-close]
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });

import Stripe from "stripe";
import catalog from "../src/lib/stripe/catalog.json";
import { RATE_CARDS, type Currency } from "../src/lib/domain/pricing";

const key = process.env.STRIPE_SECRET_KEY;
if (!key || !key.startsWith("sk_test_")) {
  console.error("STRIPE_SECRET_KEY missing or not a test-mode key.");
  process.exit(1);
}
const stripe = new Stripe(key, { apiVersion: "2026-11-18.endive", maxNetworkRetries: 2 });
const cur = (process.argv[2] ?? "gbp") as Currency;
const close = !process.argv.includes("--no-close");
const prices = (catalog as unknown as { currencyPrices: Record<string, Record<string, string>> }).currencyPrices[cur];
if (!prices) throw new Error(`no prices for ${cur} in catalog.json`);
const metered = [prices.sheets_taken_off, prices.sheets_revised, prices.rush_sheets];
const rc = RATE_CARDS[cur];
const t0 = Date.now();
const log = (step: string, detail: unknown) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${step}:`, typeof detail === "string" ? detail : JSON.stringify(detail));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ADDR: Record<string, Stripe.AddressParam> = {
  gbp: { line1: "14 Ancoats Street", city: "Manchester", postal_code: "M4 6BF", country: "GB" },
  eur: { line1: "12 Harbour Road", city: "Dublin", state: "Dublin", postal_code: "D02 X285", country: "IE" },
  aud: { line1: "8 George Street", city: "Sydney", state: "NSW", postal_code: "2000", country: "AU" },
  cad: { line1: "100 King Street W", city: "Toronto", state: "ON", postal_code: "M5X 1A9", country: "CA" },
  aed: { line1: "Office 1203, Bay Square", city: "Dubai", state: "Dubai", country: "AE" },
  sgd: { line1: "1 Raffles Place", city: "Singapore", postal_code: "048616", country: "SG" },
  nzd: { line1: "20 Queen Street", city: "Auckland", postal_code: "1010", country: "NZ" },
  usd: { line1: "2417 Cedar Mill Loop", city: "Austin", state: "TX", postal_code: "78745", country: "US" },
};

async function main() {
  const now = Math.floor(Date.now() / 1000);
  const clock = await stripe.testHelpers.testClocks.create({ frozen_time: now, name: `sheetline currency verify ${cur}` });
  log("clock", clock.id);
  try {
    const customer = await stripe.customers.create({
      name: `Currency verify ${cur.toUpperCase()}`,
      email: `verify+${cur}@sheetline.example`,
      address: ADDR[cur],
      test_clock: clock.id,
      metadata: { app: "sheetline", verify: "currency" },
    });
    log("customer", { id: customer.id, country: ADDR[cur].country });

    // 1. Quote with this currency's metered prices
    let quote = await stripe.quotes.create({ customer: customer.id, line_items: metered.map((price) => ({ price })), collection_method: "charge_automatically", header: "Sheetline rate card" });
    quote = await stripe.quotes.finalizeQuote(quote.id);
    log("quote finalized", { id: quote.id, status: quote.status, currency: quote.currency, number: quote.number, amount_total: quote.amount_total });
    const pdfStart = Date.now();
    const pdf = await stripe.quotes.pdf(quote.id);
    let bytes = 0;
    for await (const c of pdf as AsyncIterable<Buffer>) bytes += c.length;
    log("quote pdf", { bytes, seconds: (Date.now() - pdfStart) / 1000 });
    const accepted = await stripe.quotes.accept(quote.id);
    const subId = typeof accepted.subscription === "string" ? accepted.subscription : accepted.subscription!.id;
    let sub = await stripe.subscriptions.retrieve(subId);
    log("subscription", { id: sub.id, status: sub.status, currency: sub.currency, items: sub.items.data.map((i) => `${i.price.id}:${i.price.currency}`) });
    if (sub.currency !== cur) throw new Error(`subscription currency ${sub.currency}, expected ${cur}`);
    const cust = await stripe.customers.retrieve(customer.id);
    log("customer currency", (cust as Stripe.Customer).currency);

    // 2. Credit grants in this currency, scoped to this currency's prices
    const trial = await stripe.billing.creditGrants.create({
      customer: customer.id,
      name: "Trial: first 10 sheets (verify)",
      category: "promotional",
      amount: { type: "monetary", monetary: { currency: cur, value: rc.takeoffTiers[0].cents * 2 } },
      applicability_config: { scope: { prices: metered.map((id) => ({ id })) } },
    });
    log("promotional grant", { id: trial.id, value: trial.amount.monetary?.value, currency: trial.amount.monetary?.currency });
    const late = await stripe.billing.creditGrants.create({
      customer: customer.id,
      name: "Late sheet credit (verify)",
      category: "promotional",
      amount: { type: "monetary", monetary: { currency: cur, value: rc.takeoffTiers[0].cents } },
      applicability_config: { scope: { prices: [{ id: prices.sheets_taken_off }] } },
    });
    log("price-scoped grant", { id: late.id, currency: late.amount.monetary?.currency });
    // A grant in another currency must be refused or not apply: record what Stripe does.
    try {
      const other = cur === "usd" ? "gbp" : "usd";
      const wrong = await stripe.billing.creditGrants.create({
        customer: customer.id,
        name: "Wrong currency (verify)",
        category: "promotional",
        amount: { type: "monetary", monetary: { currency: other, value: 100 } },
        applicability_config: { scope: { price_type: "metered" } },
      });
      log("grant in other currency", `accepted ${wrong.id} (expect it not to apply)`);
      await stripe.billing.creditGrants.voidGrant(wrong.id);
    } catch (err) {
      log("grant in other currency", `refused: ${(err as Error).message}`);
    }
    const summary = await stripe.billing.creditBalanceSummaries.retrieve({ customer: customer.id, filter: { type: "applicability_scope", applicability_scope: { prices: metered.map((id) => ({ id })) } } });
    log("credit balance summary (scope)", summary.balances.map((b) => ({ available: b.available_balance.monetary?.value, currency: b.available_balance.monetary?.currency })));

    // 3. Billing threshold in this currency
    sub = await stripe.subscriptions.update(sub.id, { billing_thresholds: { amount_gte: rc.capStartCents, reset_billing_cycle_anchor: false } });
    log("billing threshold", sub.billing_thresholds);
    sub = await stripe.subscriptions.update(sub.id, { billing_thresholds: "" });

    // 4. Meter events: 3 taken off, 1 revised, 1 rush
    const events: [string, number][] = [["sheets_taken_off", 3], ["sheets_revised", 1], ["rush_sheets", 1]];
    for (const [name, value] of events) {
      await stripe.billing.meterEvents.create({ event_name: name, identifier: `verify-${cur}-${clock.id}-${name}`, payload: { stripe_customer_id: customer.id, value: String(value) } });
    }
    log("meter events sent", events);
    const expectedSubtotal = 3 * rc.takeoffTiers[0].cents + rc.revisedCents + rc.rushCents;

    // 5. Checkout: setup mode in this currency, pack in this currency
    const setup = await stripe.checkout.sessions.create({
      mode: "setup",
      customer: customer.id,
      currency: cur,
      success_url: "https://example.com/ok?session_id={CHECKOUT_SESSION_ID}",
      cancel_url: "https://example.com/cancel",
      payment_method_configuration: catalog.paymentMethodConfigurationId ?? undefined,
    });
    log("checkout setup", { id: setup.id, currency: setup.currency, url: !!setup.url });
    const pack = await stripe.checkout.sessions.create({
      mode: "payment",
      customer: customer.id,
      line_items: [{ price: prices.pack, quantity: 1 }],
      adaptive_pricing: { enabled: false },
      invoice_creation: { enabled: true },
      payment_intent_data: { setup_future_usage: "off_session" },
      success_url: "https://example.com/ok?session_id={CHECKOUT_SESSION_ID}",
      cancel_url: "https://example.com/cancel",
      payment_method_configuration: catalog.paymentMethodConfigurationId ?? undefined,
    });
    log("checkout pack", { id: pack.id, currency: pack.currency, amount_total: pack.amount_total, expected: rc.packCents });
    console.log(`PACK_CHECKOUT_URL=${pack.url}`);

    // 6. Invoice preview once Stripe has counted the events
    let preview: Stripe.Invoice | null = null;
    for (let i = 0; i < 12; i++) {
      await sleep(10_000);
      preview = await stripe.invoices.createPreview({ subscription: sub.id });
      if (preview.subtotal >= expectedSubtotal) break;
    }
    log("invoice preview", {
      currency: preview?.currency,
      subtotal: preview?.subtotal,
      expectedSubtotal,
      credits: preview?.total_pretax_credit_amounts?.reduce((s, c) => s + c.amount, 0),
      total: preview?.total,
      lines: preview?.lines.data.map((l) => `${l.description} = ${l.amount}`),
    });

    if (!close) return;
    // 7. Save a card and close the month
    const pm = await stripe.paymentMethods.attach("pm_card_visa", { customer: customer.id });
    await stripe.customers.update(customer.id, { invoice_settings: { default_payment_method: pm.id } });
    const end = Math.max(...sub.items.data.map((i) => i.current_period_end));
    await stripe.testHelpers.testClocks.advance(clock.id, { frozen_time: end + 3720 });
    for (let i = 0; i < 60; i++) {
      await sleep(5000);
      const c = await stripe.testHelpers.testClocks.retrieve(clock.id);
      if (c.status !== "advancing") break;
    }
    const invs = await stripe.invoices.list({ customer: customer.id, limit: 5 });
    for (const inv of invs.data) {
      log("invoice", { number: inv.number, reason: inv.billing_reason, status: inv.status, currency: inv.currency, subtotal: inv.subtotal, credits: inv.total_pretax_credit_amounts?.reduce((s, c) => s + c.amount, 0), total: inv.total, amount_paid: inv.amount_paid });
    }
  } finally {
    await stripe.testHelpers.testClocks.del(clock.id).catch(() => {});
    log("clock deleted", clock.id);
  }
}

main().catch((err) => {
  console.error("verify failed:", (err as Error).message);
  process.exit(1);
});
