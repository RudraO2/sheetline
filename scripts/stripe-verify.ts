// Walks the whole Sheetline billing lifecycle in the Stripe sandbox and records what actually happens.
// Results feed docs/stripe.md. Prints object IDs, statuses, amounts and error messages only, never keys.
//
//   npx tsx scripts/stripe-verify.ts [findings.json] [--keep]               main lifecycle (flows A-D, about 5 min)
//   npx tsx scripts/stripe-verify.ts [findings.json] --followup [--keep]    follow-up checks (F1-F5, about 4 min)
//   npx tsx scripts/stripe-verify.ts [findings.json] --more [--keep]        ingestion lag, credit mapping, Checkout params (G1-G5, about 6 min)
//
// Flows:
//   A  main lifecycle on a test clock: customer -> quote (3 metered prices) -> accept -> card -> credit grants ->
//      meter events (timestamps, dedupe) -> invoice preview -> late credit grant -> clock to period end ->
//      draft -> finalized -> paid off-session -> events -> line-level credit note -> usage after the clock moved
//   B  billing_thresholds.amount_gte on a test-clock subscription (direct subscription, no quote)
//   C  usage alert on a customer without a test clock (and one on the clock customer from A)
//   D  Checkout Session params for setup mode and the pack payment
// Cleanup deletes the test clocks and the no-clock customer unless --keep is passed.
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });

import Stripe from "stripe";
import { writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const key = process.env.STRIPE_SECRET_KEY;
if (!key || !key.startsWith("sk_test_")) {
  console.error("STRIPE_SECRET_KEY missing or not a test-mode key. Aborting.");
  process.exit(1);
}
const stripe = new Stripe(key, { apiVersion: "2026-11-18.endive", maxNetworkRetries: 1 });
const catalog = JSON.parse(readFileSync(resolve(process.cwd(), "src/lib/stripe/catalog.json"), "utf8")) as {
  meters: Record<string, string>;
  prices: Record<string, string>;
  paymentMethodConfigurationId: string | null;
};
const P = catalog.prices;
const M = catalog.meters;
const METERED = [P.sl_takeoff_sheet, P.sl_revised_sheet, P.sl_rush_sheet];

const args = process.argv.slice(2);
const KEEP = args.includes("--keep");
const OUT = args.find((a) => !a.startsWith("--")) ?? resolve(process.cwd(), "stripe-verify-findings.json");

const findings: Record<string, unknown> = {};
const t0 = Date.now();
const nowSec = () => Math.floor(Date.now() / 1000);
const iso = (s: number | null | undefined) => (s ? new Date(s * 1000).toISOString() : null);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const elapsed = () => `${Math.round((Date.now() - t0) / 1000)}s`;

function note(k: string, v: unknown) {
  findings[k] = v;
  console.log(`[${elapsed()}] ${k}: ${JSON.stringify(v)}`);
}
function errInfo(e: unknown) {
  const x = e as { message?: string; code?: string; type?: string; statusCode?: number; param?: string; raw?: { code?: string } };
  return { message: x.message, code: x.code ?? x.raw?.code ?? null, type: x.type ?? null, status: x.statusCode ?? null, param: x.param ?? null };
}
async function attempt<T>(k: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    note(`${k}.error`, errInfo(e));
    return null;
  }
}
async function waitClock(id: string, label: string, timeoutMs = 300_000): Promise<Stripe.TestHelpers.TestClock> {
  const start = Date.now();
  for (;;) {
    const c = await stripe.testHelpers.testClocks.retrieve(id);
    if (c.status === "ready" || c.status === "internal_failure" || Date.now() - start > timeoutMs) {
      note(`${label}.clock_wait`, { status: c.status, seconds: Math.round((Date.now() - start) / 1000), frozen_time: iso(c.frozen_time) });
      return c;
    }
    await sleep(2000);
  }
}
const floorMin = (s: number) => s - (s % 60);
const ceilMin = (s: number) => (s % 60 === 0 ? s : s - (s % 60) + 60);

function lineSummary(l: Stripe.InvoiceLineItem) {
  return {
    id: l.id,
    description: l.description,
    quantity: l.quantity,
    amount: l.amount,
    price: l.pricing?.price_details?.price ?? null,
    pretax_credits: (l.pretax_credit_amounts ?? []).map((c) => ({ type: c.type, amount: c.amount })),
    period: { start: iso(l.period.start), end: iso(l.period.end) },
  };
}
function invoiceSummary(inv: Stripe.Invoice) {
  return {
    id: inv.id,
    number: inv.number,
    status: inv.status,
    billing_reason: inv.billing_reason,
    subtotal: inv.subtotal,
    total: inv.total,
    amount_due: inv.amount_due,
    amount_paid: inv.amount_paid,
    total_pretax_credit_amounts: (inv.total_pretax_credit_amounts ?? []).map((c) => ({ type: c.type, amount: c.amount })),
    created: iso(inv.created),
    period_start: iso(inv.period_start),
    period_end: iso(inv.period_end),
    automatically_finalizes_at: iso(inv.automatically_finalizes_at),
    status_transitions: {
      finalized_at: iso(inv.status_transitions?.finalized_at),
      paid_at: iso(inv.status_transitions?.paid_at),
    },
    attempt_count: inv.attempt_count,
    hosted_invoice_url: inv.hosted_invoice_url ? "present" : null,
    lines: inv.lines?.data?.map(lineSummary),
  };
}
async function creditSummary(customer: string, label: string) {
  const byPrices = await attempt(`${label}.summary_prices`, () =>
    stripe.billing.creditBalanceSummaries.retrieve({
      customer,
      filter: { type: "applicability_scope", applicability_scope: { prices: METERED.map((id) => ({ id })) } },
    }),
  );
  const byType = await attempt(`${label}.summary_price_type`, () =>
    stripe.billing.creditBalanceSummaries.retrieve({
      customer,
      filter: { type: "applicability_scope", applicability_scope: { price_type: "metered" } },
    }),
  );
  const fmt = (s: Stripe.Billing.CreditBalanceSummary | null) =>
    s?.balances.map((b) => ({ available: b.available_balance.monetary?.value, ledger: b.ledger_balance.monetary?.value, currency: b.available_balance.monetary?.currency })) ?? null;
  note(`${label}.credit_balance_summary`, { filter_prices: fmt(byPrices), filter_price_type_metered: fmt(byType) });
}
async function meterTotals(customer: string, start: number, end: number) {
  const out: Record<string, number | string> = {};
  for (const [name, id] of Object.entries(M)) {
    try {
      const res = await stripe.billing.meters.listEventSummaries(id, { customer, start_time: floorMin(start), end_time: ceilMin(end) });
      out[name] = res.data.reduce((s, r) => s + r.aggregated_value, 0);
    } catch (e) {
      out[name] = `error: ${errInfo(e).message}`;
    }
  }
  return out;
}
async function eventsFor(customer: string, since: number, types?: string[]) {
  const res = await stripe.events.list({ created: { gte: since - 60 }, limit: 100, ...(types ? { types } : {}) });
  return res.data
    .filter((e) => {
      const o = e.data.object as { customer?: string | { id: string } | null; id?: string };
      const c = typeof o.customer === "string" ? o.customer : o.customer?.id;
      return c === customer || o.id === customer;
    })
    .map((e) => ({ id: e.id, type: e.type, created: iso(e.created) }))
    .reverse();
}
const usAddress = { line1: "1100 Congress Ave", city: "Austin", state: "TX", postal_code: "78701", country: "US" };

async function main() {
  note("meta", { startedAt: new Date().toISOString(), apiVersion: "2026-11-18.endive", prices: P, meters: M });
  const startedSec = nowSec();
  const created: { clocks: string[]; customers: string[]; alerts: string[]; sessions: string[] } = { clocks: [], customers: [], alerts: [], sessions: [] };

  try {
    // ---------------- Flow A ----------------
    const clockA = await stripe.testHelpers.testClocks.create({ frozen_time: nowSec(), name: "sheetline-verify A" });
    created.clocks.push(clockA.id);
    note("A.clock", { id: clockA.id, status: clockA.status, frozen_time: iso(clockA.frozen_time), deletes_after: iso(clockA.deletes_after) });

    let custA = await attempt("A.customer_with_business_name", () =>
      stripe.customers.create({
        name: "Verify Lone Star Drywall",
        business_name: "Verify Lone Star Drywall",
        individual_name: "Dana Ortiz",
        email: "verify-a@example.com",
        address: usAddress,
        preferred_locales: ["en-US"],
        test_clock: clockA.id,
        metadata: { workspace_id: "verify-a", app: "sheetline-verify" },
      }),
    );
    note("A.business_name_accepted", !!custA);
    if (!custA) {
      custA = await stripe.customers.create({
        name: "Verify Lone Star Drywall",
        email: "verify-a@example.com",
        address: usAddress,
        test_clock: clockA.id,
        metadata: { workspace_id: "verify-a", app: "sheetline-verify" },
      });
    }
    note("A.customer", { id: custA.id, test_clock: custA.test_clock, name: custA.name, business_name: custA.business_name ?? null, individual_name: custA.individual_name ?? null });

    // Quote with the three metered prices
    let subA: Stripe.Subscription | null = null;
    const quote = await attempt("A.quote_create", () =>
      stripe.quotes.create({
        customer: custA!.id,
        line_items: METERED.map((price) => ({ price })),
        collection_method: "charge_automatically",
        header: "Sheetline rate card",
        description: "Takeoffs billed per drawing sheet at the end of each month. Sheets not relevant to drywall or paint are free.",
        footer: "Prices in USD. Usage is invoiced monthly and charged to the card on file.",
        metadata: { workspace_id: "verify-a" },
      }),
    );
    if (quote) {
      note("A.quote", { id: quote.id, status: quote.status, amount_total: quote.amount_total, expires_at: iso(quote.expires_at), test_clock: quote.test_clock, billing_mode: quote.subscription_data?.billing_mode ?? null });
      const fin = await attempt("A.quote_finalize", () => stripe.quotes.finalizeQuote(quote.id));
      if (fin) note("A.quote_finalized", { status: fin.status, number: fin.number });
      const pdf = await attempt("A.quote_pdf", async () => {
        const stream = await stripe.quotes.pdf(quote.id);
        const chunks: Buffer[] = [];
        for await (const c of stream as AsyncIterable<Buffer | string>) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
        return Buffer.concat(chunks);
      });
      if (pdf) note("A.quote_pdf", { bytes: pdf.length, starts_with_pdf: pdf.subarray(0, 4).toString() === "%PDF" });
      const acc = await attempt("A.quote_accept", () => stripe.quotes.accept(quote.id));
      if (acc) {
        note("A.quote_accepted", { status: acc.status, subscription: acc.subscription, invoice: acc.invoice });
        if (acc.subscription) subA = await stripe.subscriptions.retrieve(typeof acc.subscription === "string" ? acc.subscription : acc.subscription.id);
      }
    }
    if (!subA) {
      note("A.fallback", "quote path failed, creating the subscription directly");
      subA = await stripe.subscriptions.create({ customer: custA.id, items: METERED.map((price) => ({ price })), metadata: { workspace_id: "verify-a" } });
    }
    const itemA = subA.items.data[0];
    note("A.subscription", {
      id: subA.id,
      status: subA.status,
      billing_mode: subA.billing_mode,
      collection_method: subA.collection_method,
      items: subA.items.data.map((i) => ({ id: i.id, price: i.price.id, start: iso(i.current_period_start), end: iso(i.current_period_end) })),
      latest_invoice: subA.latest_invoice,
    });
    if (subA.latest_invoice) {
      const li = await stripe.invoices.retrieve(typeof subA.latest_invoice === "string" ? subA.latest_invoice : subA.latest_invoice.id);
      note("A.first_invoice", invoiceSummary(li));
    }
    const periodStartA = itemA.current_period_start;
    const periodEndA = itemA.current_period_end;

    // Card: attach a test card and make it the invoice default
    const pmA = await stripe.paymentMethods.attach("pm_card_us", { customer: custA.id });
    await stripe.customers.update(custA.id, { invoice_settings: { default_payment_method: pmA.id } });
    note("A.card", { pm: pmA.id, brand: pmA.card?.brand, last4: pmA.card?.last4, country: pmA.card?.country, fingerprint_present: !!pmA.card?.fingerprint });
    // Fingerprints of common test cards (decides whether the trial-per-card rule works with demo cards)
    const fps: Record<string, string | null> = {};
    for (const tok of ["pm_card_us", "pm_card_visa", "pm_card_mastercard", "pm_card_amex", "pm_card_discover", "pm_card_visa_debit"]) {
      const pm = await attempt(`A.fp_${tok}`, () => stripe.paymentMethods.attach(tok, { customer: custA!.id }));
      fps[tok] = pm?.card?.fingerprint ? `${pm.card.brand}/${pm.card.last4}/fp:${pm.card.fingerprint.slice(0, 6)}...` : null;
    }
    note("A.test_card_fingerprints", fps);
    note("A.same_fingerprint_us_vs_visa", fps.pm_card_us?.split("fp:")[1] === fps.pm_card_visa?.split("fp:")[1]);

    // Usage alert on the clock customer, created before usage
    const alertA = await attempt("A.alert_on_clock_customer", () =>
      stripe.billing.alerts.create({
        alert_type: "usage_threshold",
        title: "Verify: clock customer budget 5 sheets",
        usage_threshold: { gte: 5, meter: M.sheets_taken_off, recurrence: "one_time", filters: [{ type: "customer", customer: custA!.id }] },
      }),
    );
    if (alertA) {
      created.alerts.push(alertA.id);
      note("A.alert_created", { id: alertA.id, status: alertA.status });
    }

    // Credit grants
    const clockNowA = (await stripe.testHelpers.testClocks.retrieve(clockA.id)).frozen_time;
    const promo = await attempt("A.grant_promo", () =>
      stripe.billing.creditGrants.create({
        customer: custA!.id,
        name: "Trial: first 10 sheets",
        category: "promotional",
        amount: { type: "monetary", monetary: { currency: "usd", value: 6000 } },
        applicability_config: { scope: { prices: METERED.map((id) => ({ id })) } },
        metadata: { workspace_id: "verify-a", kind: "trial" },
      }),
    );
    const paid = await attempt("A.grant_paid", () =>
      stripe.billing.creditGrants.create({
        customer: custA!.id,
        name: "Prepaid sheet credits: 50-sheet pack",
        category: "paid",
        amount: { type: "monetary", monetary: { currency: "usd", value: 25000 } },
        applicability_config: { scope: { prices: METERED.map((id) => ({ id })) } },
        metadata: { workspace_id: "verify-a", kind: "pack" },
      }),
    );
    note("A.grants", {
      promo: promo ? { id: promo.id, effective_at: iso(promo.effective_at), created: iso(promo.created), test_clock: promo.test_clock ?? null } : null,
      paid: paid ? { id: paid.id, effective_at: iso(paid.effective_at), created: iso(paid.created) } : null,
      clock_now: iso(clockNowA),
      real_now: iso(nowSec()),
    });
    await creditSummary(custA.id, "A.after_grants");

    // Meter events: clock time timestamps, dedupe, missing timestamp
    const sendEvent = async (label: string, meter: string, value: number, identifier: string, timestamp?: number) => {
      try {
        const ev = await stripe.billing.meterEvents.create({
          event_name: meter,
          payload: { stripe_customer_id: custA!.id, value: String(value) },
          identifier,
          ...(timestamp ? { timestamp } : {}),
        });
        return { ok: true, identifier: ev.identifier, timestamp: iso(ev.timestamp) };
      } catch (e) {
        return { ok: false, ...errInfo(e), label };
      }
    };
    const evResults: unknown[] = [];
    evResults.push(await sendEvent("bulk", "sheets_taken_off", 50, `verify:${custA.id}:bulk`, clockNowA));
    for (let i = 1; i <= 10; i++) evResults.push(await sendEvent(`sheet${i}`, "sheets_taken_off", 1, `verify:${custA.id}:sheet:${i}`, clockNowA));
    for (let i = 1; i <= 4; i++) evResults.push(await sendEvent(`rev${i}`, "sheets_revised", 1, `verify:${custA.id}:rev:${i}`, clockNowA));
    for (let i = 1; i <= 3; i++) evResults.push(await sendEvent(`rush${i}`, "rush_sheets", 1, `verify:${custA.id}:rush:${i}`, clockNowA));
    note("A.meter_events_sent", { results: evResults.filter((r) => !(r as { ok: boolean }).ok), ok: evResults.filter((r) => (r as { ok: boolean }).ok).length });
    note("A.meter_event_duplicate", await sendEvent("dup", "sheets_taken_off", 1, `verify:${custA.id}:sheet:1`, clockNowA));
    note("A.meter_event_no_timestamp", await sendEvent("nots", "sheets_revised", 1, `verify:${custA.id}:nots`));
    note("A.meter_event_timestamp_before_subscription", await sendEvent("pre", "rush_sheets", 1, `verify:${custA.id}:pre`, clockNowA - 3 * 86400));
    // expected totals: taken off 60, revised 5, rush 3 (+1 pre-subscription rush if accepted, outside the period)

    // Wait for meter summaries to catch up
    const aggStart = Date.now();
    let totals: Record<string, number | string> = {};
    for (;;) {
      totals = await meterTotals(custA.id, periodStartA, periodEndA);
      if (totals.sheets_taken_off === 60 && totals.sheets_revised === 5 && totals.rush_sheets === 3) break;
      if (Date.now() - aggStart > 240_000) break;
      await sleep(5000);
    }
    note("A.meter_summaries", { totals, seconds_to_match: Math.round((Date.now() - aggStart) / 1000) });

    const prev1 = await attempt("A.preview", () => stripe.invoices.createPreview({ subscription: subA!.id }));
    if (prev1) note("A.preview", invoiceSummary(prev1));

    // Late-delivery credit: promotional grant scoped to the takeoff price only
    const late = await attempt("A.grant_late", () =>
      stripe.billing.creditGrants.create({
        customer: custA!.id,
        name: "Late: verify job, sheet A101 rev 0",
        category: "promotional",
        amount: { type: "monetary", monetary: { currency: "usd", value: 600 } },
        applicability_config: { scope: { prices: [{ id: P.sl_takeoff_sheet }] } },
        metadata: { workspace_id: "verify-a", kind: "late", sheet_id: "verify-sheet" },
      }),
    );
    if (late) note("A.grant_late", { id: late.id, effective_at: iso(late.effective_at) });
    await creditSummary(custA.id, "A.after_late");
    const prev2 = await attempt("A.preview2", () => stripe.invoices.createPreview({ subscription: subA!.id }));
    if (prev2) note("A.preview_after_late", { subtotal: prev2.subtotal, total: prev2.total, credits: prev2.total_pretax_credit_amounts?.map((c) => c.amount) });

    // ---------------- Flow B (thresholds) and C (alerts) set up before the long clock waits ----------------
    const clockB = await stripe.testHelpers.testClocks.create({ frozen_time: nowSec(), name: "sheetline-verify B" });
    created.clocks.push(clockB.id);
    const custB = await stripe.customers.create({
      name: "Verify Threshold Drywall",
      email: "verify-b@example.com",
      address: usAddress,
      test_clock: clockB.id,
      metadata: { workspace_id: "verify-b", app: "sheetline-verify" },
    });
    const pmB = await stripe.paymentMethods.attach("pm_card_mastercard", { customer: custB.id });
    await stripe.customers.update(custB.id, { invoice_settings: { default_payment_method: pmB.id } });
    const subB = await attempt("B.subscription_direct", () =>
      stripe.subscriptions.create({ customer: custB.id, items: METERED.map((price) => ({ price })), metadata: { workspace_id: "verify-b" } }),
    );
    if (subB) note("B.subscription", { id: subB.id, status: subB.status, billing_mode: subB.billing_mode });
    let subBUpd: Stripe.Subscription | null = null;
    if (subB) {
      subBUpd = await attempt("B.threshold_set", () =>
        stripe.subscriptions.update(subB.id, { billing_thresholds: { amount_gte: 1000, reset_billing_cycle_anchor: false } }),
      );
      if (subBUpd) note("B.threshold_set", { billing_thresholds: subBUpd.billing_thresholds });
      const big = await attempt("B.threshold_100000", () => stripe.subscriptions.update(subB.id, { billing_thresholds: { amount_gte: 100000 } }));
      if (big) note("B.threshold_100000", { billing_thresholds: big.billing_thresholds });
      await attempt("B.threshold_back_to_1000", () => stripe.subscriptions.update(subB.id, { billing_thresholds: { amount_gte: 1000, reset_billing_cycle_anchor: false } }));
      const clockNowB = (await stripe.testHelpers.testClocks.retrieve(clockB.id)).frozen_time;
      const evB = await attempt("B.meter_event", () =>
        stripe.billing.meterEvents.create({
          event_name: "sheets_taken_off",
          payload: { stripe_customer_id: custB.id, value: "3" },
          identifier: `verify:${custB.id}:3`,
          timestamp: clockNowB,
        }),
      );
      note("B.meter_event", { ok: !!evB });
    }

    const custC = await stripe.customers.create({
      name: "Verify No-Clock Drywall",
      email: "verify-c@example.com",
      address: usAddress,
      metadata: { workspace_id: "verify-c", app: "sheetline-verify" },
    });
    created.customers.push(custC.id);
    const subC = await attempt("C.subscription", () =>
      stripe.subscriptions.create({ customer: custC.id, items: METERED.map((price) => ({ price })), metadata: { workspace_id: "verify-c" } }),
    );
    if (subC) note("C.subscription", { id: subC.id, status: subC.status });
    const alertC = await attempt("C.alert", () =>
      stripe.billing.alerts.create({
        alert_type: "usage_threshold",
        title: "Verify: budget 3 sheets",
        usage_threshold: { gte: 3, meter: M.sheets_taken_off, recurrence: "one_time", filters: [{ type: "customer", customer: custC.id }] },
      }),
    );
    if (alertC) {
      created.alerts.push(alertC.id);
      note("C.alert", { id: alertC.id, status: alertC.status });
    }
    const alertCSentAt = Date.now();
    for (let i = 1; i <= 4; i++) {
      await attempt(`C.meter_event_${i}`, () =>
        stripe.billing.meterEvents.create({
          event_name: "sheets_taken_off",
          payload: { stripe_customer_id: custC.id, value: "1" },
          identifier: `verify:${custC.id}:${i}`,
        }),
      );
    }

    // ---------------- Flow D (Checkout params) ----------------
    const base = "http://localhost:3000";
    const pmc = catalog.paymentMethodConfigurationId;
    const setupVariants: Record<string, Stripe.Checkout.SessionCreateParams> = {
      setup_pmc: {
        mode: "setup",
        customer: custB.id,
        currency: "usd",
        success_url: `${base}/app/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/app/billing`,
        billing_address_collection: "required",
        customer_update: { address: "auto", name: "auto" },
        metadata: { workspace_id: "verify-b", kind: "setup" },
        setup_intent_data: { metadata: { workspace_id: "verify-b", kind: "setup" }, description: "Card for Sheetline takeoff invoices" },
        ...(pmc ? { payment_method_configuration: pmc } : {}),
      },
      setup_allowed_card: {
        mode: "setup",
        customer: custB.id,
        currency: "usd",
        success_url: `${base}/app/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/app/billing`,
        billing_address_collection: "required",
        customer_update: { address: "auto", name: "auto" },
        allowed_payment_method_types: ["card"],
        metadata: { workspace_id: "verify-b", kind: "setup" },
      },
      pack_pmc: {
        mode: "payment",
        customer: custB.id,
        line_items: [{ price: P.sl_pack_50, quantity: 2 }],
        success_url: `${base}/app/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/app/billing`,
        billing_address_collection: "required",
        customer_update: { address: "auto", name: "auto" },
        payment_intent_data: {
          setup_future_usage: "off_session",
          description: "Sheetline: 2 x 50-sheet pack of prepaid sheet credits",
          metadata: { workspace_id: "verify-b", kind: "pack", packs: "2" },
        },
        metadata: { workspace_id: "verify-b", kind: "pack", packs: "2" },
        ...(pmc ? { payment_method_configuration: pmc } : {}),
      },
      pack_allowed_card: {
        mode: "payment",
        customer: custB.id,
        line_items: [{ price: P.sl_pack_50, quantity: 1 }],
        success_url: `${base}/app/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/app/billing`,
        billing_address_collection: "required",
        customer_update: { address: "auto", name: "auto" },
        allowed_payment_method_types: ["card"],
        payment_intent_data: { setup_future_usage: "off_session", description: "Sheetline: 50-sheet pack of prepaid sheet credits" },
        metadata: { workspace_id: "verify-b", kind: "pack", packs: "1" },
      },
      pack_no_customer_clock_check: {
        mode: "payment",
        customer: custC.id,
        line_items: [{ price: P.sl_pack_50, quantity: 1 }],
        success_url: `${base}/app/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/app/billing`,
        billing_address_collection: "required",
        customer_update: { address: "auto", name: "auto" },
        payment_intent_data: { setup_future_usage: "off_session", description: "Sheetline: 50-sheet pack of prepaid sheet credits" },
        metadata: { workspace_id: "verify-c", kind: "pack", packs: "1" },
        ...(pmc ? { payment_method_configuration: pmc } : {}),
      },
    };
    for (const [label, params] of Object.entries(setupVariants)) {
      const s = await attempt(`D.${label}`, () => stripe.checkout.sessions.create(params));
      if (s) {
        created.sessions.push(s.id);
        note(`D.${label}`, {
          id: s.id,
          url_host: s.url ? new URL(s.url).host : null,
          status: s.status,
          amount_total: s.amount_total,
          payment_method_types: s.payment_method_types,
          payment_method_configuration: s.payment_method_configuration_details?.id ?? null,
        });
      }
    }

    // ---------------- Flow A: close the month ----------------
    note("A.period", { start: iso(periodStartA), end: iso(periodEndA) });
    const adv1Target = periodEndA + 60;
    const adv1Start = Date.now();
    await stripe.testHelpers.testClocks.advance(clockA.id, { frozen_time: adv1Target });
    note("A.advance1_requested", { to: iso(adv1Target), request_ms: Date.now() - adv1Start });
    // Advance B by 2 hours in parallel (threshold invoices)
    if (subB) {
      const nowB = (await stripe.testHelpers.testClocks.retrieve(clockB.id)).frozen_time;
      await attempt("B.advance", () => stripe.testHelpers.testClocks.advance(clockB.id, { frozen_time: nowB + 2 * 3600 }));
    }
    await waitClock(clockA.id, "A.advance1");
    let invoicesA = await stripe.invoices.list({ customer: custA.id, limit: 10 });
    note("A.invoices_after_advance1", invoicesA.data.map(invoiceSummary));
    const cycle = invoicesA.data.find((i) => i.billing_reason === "subscription_cycle");
    if (cycle) {
      // Advance past automatic finalization
      const target2 = Math.max((cycle.automatically_finalizes_at ?? cycle.created + 3600) + 120, adv1Target + 3720);
      await stripe.testHelpers.testClocks.advance(clockA.id, { frozen_time: target2 });
      note("A.advance2_requested", { to: iso(target2) });
      await waitClock(clockA.id, "A.advance2");
      for (let i = 0; i < 10; i++) {
        const inv = await stripe.invoices.retrieve(cycle.id);
        if (inv.status === "paid" || i === 9) {
          note("A.cycle_invoice_after_advance2", { ...invoiceSummary(inv), polls: i });
          break;
        }
        await sleep(3000);
      }
    }
    await creditSummary(custA.id, "A.after_invoice");
    const cbt = await attempt("A.credit_balance_transactions", () => stripe.billing.creditBalanceTransactions.list({ customer: custA!.id, limit: 20 }));
    if (cbt) note("A.credit_balance_transactions", cbt.data.map((t) => ({ type: t.type, amount: t.credit?.amount?.monetary?.value ?? t.debit?.amount?.monetary?.value ?? null, credit_grant: typeof t.credit_grant === "string" ? t.credit_grant : t.credit_grant?.id, effective_at: iso(t.effective_at) })));

    // Usage after the clock moved past real time
    const clockNowA2 = (await stripe.testHelpers.testClocks.retrieve(clockA.id)).frozen_time;
    note("A.clock_vs_real_after_close", { clock: iso(clockNowA2), real: iso(nowSec()), clock_ahead_days: Math.round((clockNowA2 - nowSec()) / 86400) });
    note("A.post_close_event_clock_time", await sendEvent("post_clock", "sheets_taken_off", 2, `verify:${custA.id}:post:clock`, clockNowA2));
    note("A.post_close_event_real_now", await sendEvent("post_real", "sheets_taken_off", 1, `verify:${custA.id}:post:real`, nowSec()));
    note("A.post_close_event_no_timestamp", await sendEvent("post_nots", "rush_sheets", 1, `verify:${custA.id}:post:nots`));
    const subA2 = await stripe.subscriptions.retrieve(subA.id);
    const p2s = subA2.items.data[0].current_period_start;
    const p2e = subA2.items.data[0].current_period_end;
    note("A.period2", { start: iso(p2s), end: iso(p2e) });
    const aggStart2 = Date.now();
    let totals2: Record<string, number | string> = {};
    for (;;) {
      totals2 = await meterTotals(custA.id, p2s, p2e);
      if ((typeof totals2.sheets_taken_off === "number" && totals2.sheets_taken_off >= 2) || Date.now() - aggStart2 > 150_000) break;
      await sleep(5000);
    }
    note("A.period2_meter_summaries", { totals: totals2, seconds: Math.round((Date.now() - aggStart2) / 1000) });
    const prev3 = await attempt("A.preview_period2", () => stripe.invoices.createPreview({ subscription: subA!.id }));
    if (prev3) note("A.preview_period2", invoiceSummary(prev3));

    // Line-level credit note on the paid cycle invoice
    if (cycle) {
      const inv = await stripe.invoices.retrieve(cycle.id);
      const takeoffLine = inv.lines.data.find((l) => l.pricing?.price_details?.price === P.sl_takeoff_sheet && l.amount > 0);
      const rushLine = inv.lines.data.find((l) => l.pricing?.price_details?.price === P.sl_rush_sheet && l.amount > 0);
      note("A.credit_note_target", { invoice: inv.id, status: inv.status, amount_paid: inv.amount_paid, takeoffLine: takeoffLine ? lineSummary(takeoffLine) : null, rushLine: rushLine ? lineSummary(rushLine) : null });
      if (takeoffLine && inv.status === "paid") {
        const cnPreview = await attempt("A.credit_note_preview", () =>
          stripe.creditNotes.preview({ invoice: inv.id, lines: [{ type: "invoice_line_item", invoice_line_item: takeoffLine.id, amount: 600 }], refund_amount: 600 }),
        );
        if (cnPreview) note("A.credit_note_preview", { amount: cnPreview.amount, refund_amount: (cnPreview as unknown as { refund_amount?: number }).refund_amount ?? null });
        let cn = await attempt("A.credit_note_refund", () =>
          stripe.creditNotes.create({
            invoice: inv.id,
            lines: [{ type: "invoice_line_item", invoice_line_item: takeoffLine.id, amount: 600 }],
            refund_amount: 600,
            memo: "Late delivery: verify job, sheet A101 rev 0. The $6.00 charge goes back to your card.",
            metadata: { kind: "late", sheet_id: "verify-sheet" },
          }),
        );
        if (!cn) {
          cn = await attempt("A.credit_note_credit_amount", () =>
            stripe.creditNotes.create({
              invoice: inv.id,
              lines: [{ type: "invoice_line_item", invoice_line_item: takeoffLine.id, amount: 600 }],
              credit_amount: 600,
              memo: "Late delivery: verify job, sheet A101 rev 0",
            }),
          );
        }
        if (cn) {
          note("A.credit_note", {
            id: cn.id,
            number: cn.number,
            status: cn.status,
            amount: cn.amount,
            type: cn.type,
            refunds: cn.refunds?.map((r) => ({ amount: r.amount_refunded })) ?? null,
            credit_amount: (cn as unknown as { credit_amount?: number }).credit_amount ?? null,
            out_of_band_amount: cn.out_of_band_amount,
            lines: cn.lines.data.map((l) => ({ amount: l.amount, invoice_line_item: l.invoice_line_item, type: l.type })),
          });
        }
      }
    }
    note("A.events", await eventsFor(custA.id, startedSec));

    // ---------------- Flow B results ----------------
    if (subB) {
      await waitClock(clockB.id, "B.advance");
      const invB = await stripe.invoices.list({ customer: custB.id, limit: 10 });
      note("B.invoices", invB.data.map((i) => ({ id: i.id, billing_reason: i.billing_reason, status: i.status, total: i.total, amount_paid: i.amount_paid, created: iso(i.created) })));
      if (!invB.data.some((i) => i.billing_reason === "subscription_threshold")) {
        await sleep(30_000);
        const nowB = (await stripe.testHelpers.testClocks.retrieve(clockB.id)).frozen_time;
        await attempt("B.advance_more", () => stripe.testHelpers.testClocks.advance(clockB.id, { frozen_time: nowB + 2 * 3600 }));
        await waitClock(clockB.id, "B.advance_more");
        const invB2 = await stripe.invoices.list({ customer: custB.id, limit: 10 });
        note("B.invoices_after_more", invB2.data.map((i) => ({ id: i.id, billing_reason: i.billing_reason, status: i.status, total: i.total, amount_paid: i.amount_paid, created: iso(i.created) })));
      }
      const subBNow = await stripe.subscriptions.retrieve(subB.id);
      note("B.subscription_after", { status: subBNow.status, billing_thresholds: subBNow.billing_thresholds, period: { start: iso(subBNow.items.data[0].current_period_start), end: iso(subBNow.items.data[0].current_period_end) } });
      note("B.events", await eventsFor(custB.id, startedSec));
    }

    // ---------------- Flow C results (alerts) ----------------
    let triggered: { id: string; created: string | null; customer: unknown; value: unknown; alert: unknown }[] = [];
    const alertWait = Date.now();
    for (;;) {
      const ev = await stripe.events.list({ type: "billing.alert.triggered", created: { gte: startedSec - 60 }, limit: 20 });
      triggered = ev.data.map((e) => {
        const o = e.data.object as unknown as { customer?: string; value?: number; alert?: { id?: string } };
        return { id: e.id, created: iso(e.created), customer: o.customer, value: o.value, alert: o.alert?.id };
      });
      const gotC = triggered.some((t) => t.customer === custC.id);
      if (gotC || Date.now() - alertWait > 300_000) break;
      await sleep(10_000);
    }
    note("C.alert_triggered_events", {
      events: triggered,
      no_clock_customer_triggered: triggered.some((t) => t.customer === custC.id),
      clock_customer_triggered: triggered.some((t) => t.customer === custA!.id),
      seconds_since_usage: Math.round((Date.now() - alertCSentAt) / 1000),
    });
  } catch (e) {
    note("fatal", errInfo(e));
  } finally {
    // Cleanup
    for (const id of created.sessions) await attempt(`cleanup.session_${id}`, () => stripe.checkout.sessions.expire(id));
    for (const id of created.alerts) await attempt(`cleanup.alert_${id}`, () => stripe.billing.alerts.archive(id));
    if (!KEEP) {
      for (const id of created.clocks) {
        const d = await attempt(`cleanup.clock_${id}`, () => stripe.testHelpers.testClocks.del(id));
        if (d) note(`cleanup.clock_${id}`, { deleted: d.deleted });
      }
      for (const id of created.customers) {
        const d = await attempt(`cleanup.customer_${id}`, () => stripe.customers.del(id));
        if (d) note(`cleanup.customer_${id}`, { deleted: d.deleted });
      }
    } else {
      note("cleanup.kept", created);
    }
    note("meta.finished", { at: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000) });
    writeFileSync(OUT, JSON.stringify(findings, null, 2));
    console.log(`findings written to ${OUT}`);
  }
}

// ---------------- Follow-up round (--followup) ----------------
// F1 one advance from mid-period straight past finalization (timing for the demo "Close the month" button)
// F2 usage alert on a test-clock customer after the clock moved a month ahead of real time
// F3 line-level credit notes on a paid invoice: preview first, then refund exactly post_payment_amount
// F4 credit_balance_summary filter semantics for single-price grants
// F5 quote PDF download time, first vs second download
async function followup() {
  note("F.meta", { startedAt: new Date().toISOString() });
  const startedSec = nowSec();
  const clocks: string[] = [];
  const alerts: string[] = [];
  try {
    const clock = await stripe.testHelpers.testClocks.create({ frozen_time: nowSec(), name: "sheetline-verify F" });
    clocks.push(clock.id);
    const cust = await stripe.customers.create({
      name: "Verify Followup Drywall",
      email: "verify-f@example.com",
      address: usAddress,
      test_clock: clock.id,
      metadata: { workspace_id: "verify-f", app: "sheetline-verify" },
    });
    const q = await stripe.quotes.create({ customer: cust.id, line_items: METERED.map((price) => ({ price })), collection_method: "charge_automatically", metadata: { workspace_id: "verify-f" } });
    await stripe.quotes.finalizeQuote(q.id);
    for (const label of ["first", "second", "third"]) {
      const t = Date.now();
      const stream = await stripe.quotes.pdf(q.id);
      let bytes = 0;
      for await (const c of stream as AsyncIterable<Buffer | string>) bytes += typeof c === "string" ? Buffer.byteLength(c) : c.length;
      note(`F5.quote_pdf_${label}`, { ms: Date.now() - t, bytes });
    }
    const acc = await stripe.quotes.accept(q.id);
    const sub = await stripe.subscriptions.retrieve(acc.subscription as string);
    const pend = sub.items.data[0].current_period_end;
    const pm = await stripe.paymentMethods.attach("pm_card_us", { customer: cust.id });
    await stripe.customers.update(cust.id, { invoice_settings: { default_payment_method: pm.id } });
    const all3 = await stripe.billing.creditGrants.create({
      customer: cust.id,
      name: "Trial: first 10 sheets",
      category: "promotional",
      amount: { type: "monetary", monetary: { currency: "usd", value: 6000 } },
      applicability_config: { scope: { prices: METERED.map((id) => ({ id })) } },
    });
    const single = await stripe.billing.creditGrants.create({
      customer: cust.id,
      name: "Late: verify sheet",
      category: "promotional",
      amount: { type: "monetary", monetary: { currency: "usd", value: 600 } },
      applicability_config: { scope: { prices: [{ id: P.sl_takeoff_sheet }] } },
    });
    const summ = async (prices: string[]) => {
      const s = await stripe.billing.creditBalanceSummaries.retrieve({ customer: cust.id, filter: { type: "applicability_scope", applicability_scope: { prices: prices.map((id) => ({ id })) } } });
      return s.balances.map((b) => b.available_balance.monetary?.value);
    };
    note("F4.summary_semantics", {
      grants: { all3: all3.id, single_takeoff: single.id },
      all3_prices: await summ(METERED),
      takeoff_only: await summ([P.sl_takeoff_sheet]),
      rush_only: await summ([P.sl_rush_sheet]),
      by_grant_single: (await stripe.billing.creditBalanceSummaries.retrieve({ customer: cust.id, filter: { type: "credit_grant", credit_grant: single.id } })).balances.map((b) => b.available_balance.monetary?.value),
    });
    // usage: 12 takeoff ($72) + 1 rush ($2); credits $66 -> card pays $8
    for (let i = 1; i <= 12; i++) {
      await stripe.billing.meterEvents.create({ event_name: "sheets_taken_off", payload: { stripe_customer_id: cust.id, value: "1" }, identifier: `verify:${cust.id}:t:${i}` });
    }
    await stripe.billing.meterEvents.create({ event_name: "rush_sheets", payload: { stripe_customer_id: cust.id, value: "1" }, identifier: `verify:${cust.id}:r:1` });
    const aggStart = Date.now();
    for (;;) {
      const t = await meterTotals(cust.id, sub.items.data[0].current_period_start, pend);
      if ((t.sheets_taken_off === 12 && t.rush_sheets === 1) || Date.now() - aggStart > 180_000) {
        note("F1.meter_summaries", { totals: t, seconds: Math.round((Date.now() - aggStart) / 1000) });
        break;
      }
      await sleep(4000);
    }
    // F1: one advance to period end + 1h 2m
    const target = pend + 3600 + 120;
    const advStart = Date.now();
    await stripe.testHelpers.testClocks.advance(clock.id, { frozen_time: target });
    await waitClock(clock.id, "F1.single_advance");
    note("F1.single_advance_seconds", Math.round((Date.now() - advStart) / 1000));
    let inv: Stripe.Invoice | null = null;
    for (let i = 0; i < 20; i++) {
      const list = await stripe.invoices.list({ customer: cust.id, limit: 5 });
      inv = list.data.find((x) => x.billing_reason === "subscription_cycle") ?? null;
      if (inv && inv.status === "paid") break;
      await sleep(3000);
    }
    note("F1.invoice", inv ? { ...invoiceSummary(inv), seconds_after_advance_start: Math.round((Date.now() - advStart) / 1000) } : null);

    // F3: credit notes
    if (inv && inv.status === "paid") {
      const takeoffLine = inv.lines.data.find((l) => l.pricing?.price_details?.price === P.sl_takeoff_sheet && l.amount > 0);
      const rushLine = inv.lines.data.find((l) => l.pricing?.price_details?.price === P.sl_rush_sheet && l.amount > 0);
      for (const [label, line, amt] of [["takeoff", takeoffLine, 600], ["rush", rushLine, 200]] as const) {
        if (!line) continue;
        const pv = await attempt(`F3.${label}.preview_no_split`, () =>
          stripe.creditNotes.preview({ invoice: inv!.id, lines: [{ type: "invoice_line_item", invoice_line_item: line.id, amount: amt }] }),
        );
        if (pv) note(`F3.${label}.preview_no_split`, { amount: pv.amount, total: pv.total, subtotal: pv.subtotal, pre: pv.pre_payment_amount, post: pv.post_payment_amount, pretax_credits: pv.pretax_credit_amounts?.map((c) => c.amount) ?? null });
        if (pv && pv.post_payment_amount > 0) {
          const cn = await attempt(`F3.${label}.create_refund_post`, () =>
            stripe.creditNotes.create({
              invoice: inv!.id,
              lines: [{ type: "invoice_line_item", invoice_line_item: line.id, amount: amt }],
              refund_amount: pv.post_payment_amount,
              memo: `Late delivery credit (${label})`,
              metadata: { kind: "late" },
            }),
          );
          if (cn) note(`F3.${label}.credit_note`, { id: cn.id, number: cn.number, amount: cn.amount, total: cn.total, post: cn.post_payment_amount, refunds: cn.refunds.map((r) => r.amount_refunded), status: cn.status });
        }
      }
      const invAfter = await stripe.invoices.retrieve(inv.id);
      note("F3.invoice_after_credit_notes", { post_payment_credit_notes_amount: invAfter.post_payment_credit_notes_amount, amount_paid: invAfter.amount_paid, status: invAfter.status });
      const cns = await stripe.creditNotes.list({ invoice: inv.id, limit: 10 });
      note("F3.credit_notes_listed", cns.data.map((c) => ({ id: c.id, amount: c.amount, memo: c.memo })));
    }

    // F2: alert after the clock moved ahead of real time
    const clockNow = (await stripe.testHelpers.testClocks.retrieve(clock.id)).frozen_time;
    note("F2.clock_vs_real", { clock: iso(clockNow), real: iso(nowSec()) });
    const alert = await attempt("F2.alert", () =>
      stripe.billing.alerts.create({
        alert_type: "usage_threshold",
        title: "Verify: after advance, 2 sheets",
        usage_threshold: { gte: 2, meter: M.sheets_revised, recurrence: "one_time", filters: [{ type: "customer", customer: cust.id }] },
      }),
    );
    if (alert) alerts.push(alert.id);
    for (let i = 1; i <= 3; i++) {
      await stripe.billing.meterEvents.create({ event_name: "sheets_revised", payload: { stripe_customer_id: cust.id, value: "1" }, identifier: `verify:${cust.id}:rev2:${i}` });
    }
    const aStart = Date.now();
    let fired: unknown = null;
    while (Date.now() - aStart < 240_000) {
      const ev = await stripe.events.list({ type: "billing.alert.triggered", created: { gte: startedSec - 60 }, limit: 20 });
      const hit = ev.data.find((e) => (e.data.object as unknown as { customer?: string }).customer === cust.id);
      if (hit) {
        fired = { id: hit.id, created: iso(hit.created), value: (hit.data.object as unknown as { value?: number }).value, seconds: Math.round((Date.now() - aStart) / 1000) };
        break;
      }
      await sleep(10_000);
    }
    note("F2.alert_after_advance", { fired, waited_seconds: Math.round((Date.now() - aStart) / 1000) });
  } catch (e) {
    note("F.fatal", errInfo(e));
  } finally {
    for (const id of alerts) await attempt(`F.cleanup.alert_${id}`, () => stripe.billing.alerts.archive(id));
    if (!KEEP) for (const id of clocks) await attempt(`F.cleanup.clock_${id}`, () => stripe.testHelpers.testClocks.del(id));
    note("F.finished", { seconds: Math.round((Date.now() - t0) / 1000) });
    writeFileSync(OUT, JSON.stringify(findings, null, 2));
    console.log(`findings written to ${OUT}`);
  }
}

// ---------------- Third round (--more) ----------------
// G1 how fast new meter events show up: invoice preview vs meter event summaries (decides the "Close the month" wait)
// G2 close the month with one advance, then map credit balance transactions to the invoice (paid vs promotional share)
// G3 a second month close: clock about two months ahead of real time, meter event without timestamp still lands
// G4 Checkout params the app uses: pack with invoice_creation + custom_text + adaptive_pricing off, setup with custom_text
// G5 customer portal session with our configuration
async function more() {
  note("G.meta", { startedAt: new Date().toISOString() });
  const clocks: string[] = [];
  const sessions: string[] = [];
  const meterSum = async (customer: string, start: number, end: number) => {
    const t = await meterTotals(customer, start, end);
    return typeof t.sheets_taken_off === "number" ? t.sheets_taken_off : -1;
  };
  const previewQty = async (subId: string) => {
    const p = await stripe.invoices.createPreview({ subscription: subId });
    const line = p.lines.data.find((l) => l.pricing?.price_details?.price === P.sl_takeoff_sheet);
    return { qty: line?.quantity ?? 0, subtotal: p.subtotal, total: p.total, credits: (p.total_pretax_credit_amounts ?? []).reduce((s, c) => s + c.amount, 0) };
  };
  try {
    const clock = await stripe.testHelpers.testClocks.create({ frozen_time: nowSec(), name: "sheetline-verify G" });
    clocks.push(clock.id);
    const cust = await stripe.customers.create({
      name: "Verify G Drywall",
      email: "verify-g@example.com",
      address: usAddress,
      test_clock: clock.id,
      metadata: { workspace_id: "verify-g", app: "sheetline-verify" },
    });
    const q = await stripe.quotes.create({ customer: cust.id, line_items: METERED.map((price) => ({ price })), collection_method: "charge_automatically" });
    await stripe.quotes.finalizeQuote(q.id);
    const acc = await stripe.quotes.accept(q.id);
    const sub = await stripe.subscriptions.retrieve(acc.subscription as string);
    const p1 = { start: sub.items.data[0].current_period_start, end: sub.items.data[0].current_period_end };
    const pm = await stripe.paymentMethods.attach("pm_card_us", { customer: cust.id });
    await stripe.customers.update(cust.id, { invoice_settings: { default_payment_method: pm.id } });
    const promo = await stripe.billing.creditGrants.create({
      customer: cust.id,
      name: "Trial: first 10 sheets",
      category: "promotional",
      amount: { type: "monetary", monetary: { currency: "usd", value: 6000 } },
      applicability_config: { scope: { prices: METERED.map((id) => ({ id })) } },
    });
    const paid = await stripe.billing.creditGrants.create({
      customer: cust.id,
      name: "Prepaid sheet credits: 50-sheet pack",
      category: "paid",
      amount: { type: "monetary", monetary: { currency: "usd", value: 25000 } },
      applicability_config: { scope: { prices: METERED.map((id) => ({ id })) } },
    });
    note("G.setup", { clock: clock.id, customer: cust.id, subscription: sub.id, period: { start: iso(p1.start), end: iso(p1.end) }, grants: { promo: promo.id, paid: paid.id } });

    // G1: 12 sheets ($72): trial $60 is used first, then $12 of the pack
    const sentAt = Date.now();
    for (let i = 1; i <= 12; i++) {
      await stripe.billing.meterEvents.create({ event_name: "sheets_taken_off", payload: { stripe_customer_id: cust.id, value: "1" }, identifier: `verify:${cust.id}:g:${i}` });
    }
    const sendMs = Date.now() - sentAt;
    let previewAt: number | null = null;
    let summaryAt: number | null = null;
    let lastPreview: unknown = null;
    while (Date.now() - sentAt < 150_000 && (previewAt === null || summaryAt === null)) {
      if (previewAt === null) {
        const pv = await previewQty(sub.id);
        lastPreview = pv;
        if (pv.qty >= 12) previewAt = Date.now();
      }
      if (summaryAt === null && (await meterSum(cust.id, p1.start, p1.end)) >= 12) summaryAt = Date.now();
      await sleep(2000);
    }
    note("G1.ingest_lag", {
      send_ms_for_12_events: sendMs,
      preview_seconds: previewAt ? Math.round((previewAt - sentAt) / 1000) : null,
      summary_seconds: summaryAt ? Math.round((summaryAt - sentAt) / 1000) : null,
      last_preview: lastPreview,
    });

    // G2: one advance past finalization, then credit balance transactions per invoice
    const target = p1.end + 3600 + 120;
    const advStart = Date.now();
    await stripe.testHelpers.testClocks.advance(clock.id, { frozen_time: target });
    await waitClock(clock.id, "G2.advance");
    let inv: Stripe.Invoice | null = null;
    for (let i = 0; i < 20; i++) {
      const list = await stripe.invoices.list({ customer: cust.id, limit: 5 });
      inv = list.data.find((x) => x.billing_reason === "subscription_cycle") ?? null;
      if (inv && inv.status === "paid") break;
      await sleep(3000);
    }
    note("G2.invoice", inv ? { ...invoiceSummary(inv), seconds_after_advance_start: Math.round((Date.now() - advStart) / 1000) } : null);
    const cbt = await stripe.billing.creditBalanceTransactions.list({ customer: cust.id, limit: 100 });
    note(
      "G2.credit_balance_transactions",
      cbt.data.map((t) => ({
        id: t.id,
        type: t.type,
        grant: typeof t.credit_grant === "string" ? t.credit_grant : t.credit_grant.id,
        amount: t.debit?.amount?.monetary?.value ?? t.credit?.amount?.monetary?.value ?? null,
        debit_type: t.debit?.type ?? null,
        invoice: t.debit?.credits_applied ? (typeof t.debit.credits_applied.invoice === "string" ? t.debit.credits_applied.invoice : t.debit.credits_applied.invoice.id) : null,
        line: t.debit?.credits_applied?.invoice_line_item ?? null,
      })),
    );

    // G3: second close, then a meter event with no timestamp while the clock is ~2 months ahead
    const sub2 = await stripe.subscriptions.retrieve(sub.id);
    const p2 = { start: sub2.items.data[0].current_period_start, end: sub2.items.data[0].current_period_end };
    await stripe.billing.meterEvents.create({ event_name: "sheets_revised", payload: { stripe_customer_id: cust.id, value: "1" }, identifier: `verify:${cust.id}:g:p2` });
    await sleep(65_000);
    await stripe.testHelpers.testClocks.advance(clock.id, { frozen_time: p2.end + 3600 + 120 });
    await waitClock(clock.id, "G3.advance");
    const list2 = await stripe.invoices.list({ customer: cust.id, limit: 5 });
    note("G3.invoices", list2.data.map((x) => ({ id: x.id, reason: x.billing_reason, status: x.status, total: x.total, period_end: iso(x.period_end) })));
    const clockNow3 = (await stripe.testHelpers.testClocks.retrieve(clock.id)).frozen_time;
    const ev3 = await attempt("G3.event_two_months_ahead", () =>
      stripe.billing.meterEvents.create({ event_name: "sheets_taken_off", payload: { stripe_customer_id: cust.id, value: "1" }, identifier: `verify:${cust.id}:g:p3` }),
    );
    note("G3.event_two_months_ahead", { clock: iso(clockNow3), real: iso(nowSec()), ahead_days: Math.round((clockNow3 - nowSec()) / 86400), accepted: !!ev3, timestamp: iso(ev3?.timestamp) });
    const sub3 = await stripe.subscriptions.retrieve(sub.id);
    const p3 = { start: sub3.items.data[0].current_period_start, end: sub3.items.data[0].current_period_end };
    const s3Start = Date.now();
    let s3 = -1;
    while (Date.now() - s3Start < 120_000) {
      s3 = await meterSum(cust.id, p3.start, p3.end);
      if (s3 >= 1) break;
      await sleep(4000);
    }
    note("G3.period3_summary", { period: { start: iso(p3.start), end: iso(p3.end) }, sheets_taken_off: s3, seconds: Math.round((Date.now() - s3Start) / 1000) });

    // G4: Checkout params used by the app
    const base = "http://localhost:3000";
    const pmc = catalog.paymentMethodConfigurationId;
    const pack = await attempt("G4.pack_session", () =>
      stripe.checkout.sessions.create({
        mode: "payment",
        customer: cust.id,
        line_items: [{ price: P.sl_pack_50, quantity: 1 }],
        success_url: `${base}/app/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/app/billing?checkout=cancel`,
        billing_address_collection: "required",
        adaptive_pricing: { enabled: false },
        invoice_creation: { enabled: true, invoice_data: { description: "Prepaid sheet credits for Sheetline takeoffs", metadata: { workspace_id: "verify-g", kind: "pack" } } },
        custom_text: { submit: { message: "The $250 becomes prepaid sheet credits for Sheetline takeoff work." } },
        payment_intent_data: { setup_future_usage: "off_session", description: "Sheetline: 50-sheet pack of prepaid sheet credits", metadata: { workspace_id: "verify-g", kind: "pack", packs: "1" } },
        metadata: { workspace_id: "verify-g", kind: "pack", packs: "1" },
        locale: "en",
        ...(pmc ? { payment_method_configuration: pmc } : {}),
      }),
    );
    if (pack) {
      sessions.push(pack.id);
      note("G4.pack_session", { id: pack.id, amount_total: pack.amount_total, currency: pack.currency, payment_method_types: pack.payment_method_types, invoice_creation: pack.invoice_creation?.enabled ?? null, url_host: pack.url ? new URL(pack.url).host : null });
    }
    const setup = await attempt("G4.setup_session", () =>
      stripe.checkout.sessions.create({
        mode: "setup",
        customer: cust.id,
        currency: "usd",
        success_url: `${base}/app/onboarding?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/app/onboarding?checkout=cancel`,
        billing_address_collection: "required",
        custom_text: { submit: { message: "Your card is saved for monthly takeoff invoices. Nothing is charged today." } },
        setup_intent_data: { description: "Card for Sheetline takeoff invoices", metadata: { workspace_id: "verify-g", kind: "setup" } },
        metadata: { workspace_id: "verify-g", kind: "setup" },
        locale: "en",
        ...(pmc ? { payment_method_configuration: pmc } : {}),
      }),
    );
    if (setup) {
      sessions.push(setup.id);
      note("G4.setup_session", { id: setup.id, payment_method_types: setup.payment_method_types, url_host: setup.url ? new URL(setup.url).host : null });
    }

    // G5: customer portal
    const cat = JSON.parse(readFileSync(resolve(process.cwd(), "src/lib/stripe/catalog.json"), "utf8")) as { portalConfigurationId: string | null };
    const portal = await attempt("G5.portal", () =>
      stripe.billingPortal.sessions.create({ customer: cust.id, return_url: `${base}/app/billing`, ...(cat.portalConfigurationId ? { configuration: cat.portalConfigurationId } : {}) }),
    );
    if (portal) note("G5.portal", { url_host: new URL(portal.url).host, configuration: typeof portal.configuration === "string" ? portal.configuration : portal.configuration?.id });
  } catch (e) {
    note("G.fatal", errInfo(e));
  } finally {
    for (const id of sessions) await attempt(`G.cleanup.session_${id}`, () => stripe.checkout.sessions.expire(id));
    if (!KEEP) for (const id of clocks) {
      const d = await attempt(`G.cleanup.clock_${id}`, () => stripe.testHelpers.testClocks.del(id));
      if (d) note(`G.cleanup.clock_${id}`, { deleted: d.deleted });
    }
    note("G.finished", { seconds: Math.round((Date.now() - t0) / 1000) });
    writeFileSync(OUT, JSON.stringify(findings, null, 2));
    console.log(`findings written to ${OUT}`);
  }
}

if (args.includes("--followup")) followup();
else if (args.includes("--more")) more();
else main();
