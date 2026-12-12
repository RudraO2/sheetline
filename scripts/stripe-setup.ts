// Creates (or finds) the Sheetline catalog in the Stripe sandbox and writes the IDs to src/lib/stripe/catalog.json.
// Idempotent: safe to re-run. Prints object IDs only, never keys.
//
//   npx tsx scripts/stripe-setup.ts
//
// What it makes:
// - products: takeoff (named "Sheetline takeoff"), revised sheet, rush surcharge, 50-sheet pack
//   (one product per metered price so every invoice line names its reason: taken off / revised / rush)
// - three Billing Meters: sheets_taken_off, sheets_revised, rush_sheets (sum, mapped by stripe_customer_id, value key "value")
// - per billing currency, three monthly metered prices attached to those meters and a one-time 50-sheet pack price.
//   USD keeps the original lookup keys (sl_takeoff_sheet, sl_revised_sheet, sl_rush_sheet, sl_pack_50); every other
//   currency gets its own prices with the currency as a suffix (sl_takeoff_sheet_gbp, ..., sl_pack_50_gbp).
//   Why separate prices and not `currency_options` on one price: Stripe Quotes do not support multi-currency prices
//   ("the quote always uses the default currency for the price", docs.stripe.com/products-prices/manage-prices), and
//   the rate card is a Quote. Amounts come from RATE_CARDS in src/lib/domain/pricing.ts.
// - a payment method configuration with cards only (no Apple Pay, Google Pay or Link)
// - a customer portal configuration: invoice history + payment method update, no plan changes
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });

import Stripe from "stripe";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { CURRENCIES, RATE_CARDS, type Currency } from "../src/lib/domain/pricing";

const key = process.env.STRIPE_SECRET_KEY;
if (!key || !key.startsWith("sk_test_")) {
  console.error("STRIPE_SECRET_KEY missing or not a test-mode key. Aborting.");
  process.exit(1);
}
const stripe = new Stripe(key, { apiVersion: "2026-11-18.endive", maxNetworkRetries: 2 });

type MeterKey = "sheets_taken_off" | "sheets_revised" | "rush_sheets";

const PRODUCTS = {
  takeoff: {
    id: "sheetline_takeoff",
    name: "Sheetline takeoff",
    description: "Drywall and paint quantity takeoff of one trade-relevant drawing sheet, billed the month it is delivered.",
  },
  revised: {
    id: "sheetline_revised_sheet",
    name: "Sheetline revised sheet (addendum)",
    description: "Re-takeoff of a sheet the architect replaced in an addendum. Only replaced, trade-relevant sheets are billed.",
  },
  rush: {
    id: "sheetline_rush",
    name: "Sheetline rush surcharge (24-hour)",
    description: "Surcharge per sheet for 24-hour delivery.",
  },
  pack: {
    id: "sheetline_pack_50",
    name: "50-sheet pack of prepaid sheet credits",
    description: "Prepaid sheet credits for Sheetline takeoffs: 50 sheets of credit applied to your monthly takeoff invoices. Usable only for Sheetline takeoff work.",
  },
} as const;

const METERS: Record<MeterKey, { display: string }> = {
  sheets_taken_off: { display: "Sheets taken off" },
  sheets_revised: { display: "Sheets revised (addenda)" },
  rush_sheets: { display: "Rush sheets (24-hour)" },
};

type Tier = { up_to: number | "inf"; unit_amount: number };
const tiersFor = (cur: Currency): Tier[] =>
  RATE_CARDS[cur].takeoffTiers.map((t) => ({ up_to: Number.isFinite(t.upTo) ? t.upTo : ("inf" as const), unit_amount: t.cents }));
const suffix = (cur: Currency) => (cur === "usd" ? "" : `_${cur}`);
const money = (cents: number, cur: Currency) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: cur.toUpperCase(), minimumFractionDigits: 2 });

const PMC_NAME = "Sheetline cards only";

async function ensureProduct(p: { id: string; name: string; description: string }): Promise<string> {
  try {
    const existing = await stripe.products.retrieve(p.id);
    // No unit label: Stripe prints it raw ("60 sheet x ...", and "$250.00 per sheet" for the pack), so lines read better without.
    if (existing.name !== p.name || existing.description !== p.description || !existing.active || existing.unit_label) {
      await stripe.products.update(p.id, { name: p.name, description: p.description, active: true, unit_label: "" });
      console.log(`product ${p.id}: updated`);
    } else {
      console.log(`product ${p.id}: exists`);
    }
    return existing.id;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "resource_missing") throw err;
    const created = await stripe.products.create({
      id: p.id,
      name: p.name,
      description: p.description,
      metadata: { app: "sheetline" },
    });
    console.log(`product ${created.id}: created`);
    return created.id;
  }
}

async function ensureMeter(eventName: MeterKey): Promise<string> {
  const all = await stripe.billing.meters.list({ limit: 100 });
  const matches = all.data.filter((m) => m.event_name === eventName);
  const active = matches.find((m) => m.status === "active");
  if (active) {
    const ok =
      active.default_aggregation.formula === "sum" &&
      active.customer_mapping.event_payload_key === "stripe_customer_id" &&
      active.value_settings.event_payload_key === "value";
    if (!ok) {
      throw new Error(
        `meter ${active.id} for ${eventName} exists with different settings (aggregation/customer key/value key). Fix it in the Dashboard first: meters cannot be edited.`,
      );
    }
    if (active.display_name !== METERS[eventName].display) {
      await stripe.billing.meters.update(active.id, { display_name: METERS[eventName].display });
    }
    console.log(`meter ${eventName}: exists ${active.id}`);
    return active.id;
  }
  const inactive = matches.find((m) => m.status === "inactive");
  if (inactive) {
    await stripe.billing.meters.reactivate(inactive.id);
    console.log(`meter ${eventName}: reactivated ${inactive.id}`);
    return inactive.id;
  }
  const created = await stripe.billing.meters.create({
    display_name: METERS[eventName].display,
    event_name: eventName,
    default_aggregation: { formula: "sum" },
    customer_mapping: { type: "by_id", event_payload_key: "stripe_customer_id" },
    value_settings: { event_payload_key: "value" },
  });
  console.log(`meter ${eventName}: created ${created.id}`);
  return created.id;
}

async function findPriceByLookup(lookupKey: string): Promise<Stripe.Price | null> {
  const res = await stripe.prices.list({ lookup_keys: [lookupKey], limit: 1, expand: ["data.tiers"] });
  return res.data[0] ?? null;
}

function tiersMatch(price: Stripe.Price, tiers: Tier[]): boolean {
  if (price.billing_scheme !== "tiered" || price.tiers_mode !== "graduated" || !price.tiers) return false;
  if (price.tiers.length !== tiers.length) return false;
  return tiers.every((t, i) => {
    const got = price.tiers![i];
    const upTo = t.up_to === "inf" ? null : t.up_to;
    return got.up_to === upTo && got.unit_amount === t.unit_amount && (got.flat_amount ?? 0) === 0;
  });
}

async function ensureMeteredPrice(input: {
  lookupKey: string;
  productId: string;
  meterId: string;
  nickname: string;
  tiered: boolean;
  unitAmount?: number;
  currency: Currency;
}): Promise<string> {
  const existing = await findPriceByLookup(input.lookupKey);
  if (existing) {
    const productId = typeof existing.product === "string" ? existing.product : existing.product.id;
    const sameBase =
      existing.active &&
      existing.currency === input.currency &&
      existing.type === "recurring" &&
      existing.recurring?.interval === "month" &&
      existing.recurring?.interval_count === 1 &&
      existing.recurring?.usage_type === "metered" &&
      existing.recurring?.meter === input.meterId &&
      productId === input.productId;
    const samePricing = input.tiered
      ? tiersMatch(existing, tiersFor(input.currency))
      : existing.billing_scheme === "per_unit" && existing.unit_amount === input.unitAmount;
    if (sameBase && samePricing) {
      console.log(`price ${input.lookupKey}: exists ${existing.id}`);
      return existing.id;
    }
    console.log(`price ${input.lookupKey}: ${existing.id} differs from the spec, creating a replacement`);
  }
  const base: Stripe.PriceCreateParams = {
    currency: input.currency,
    product: input.productId,
    nickname: input.nickname,
    lookup_key: input.lookupKey,
    transfer_lookup_key: true,
    recurring: { interval: "month", interval_count: 1, usage_type: "metered", meter: input.meterId },
    metadata: { app: "sheetline", currency: input.currency },
  };
  const created = await stripe.prices.create(
    input.tiered
      ? { ...base, billing_scheme: "tiered", tiers_mode: "graduated", tiers: tiersFor(input.currency) }
      : { ...base, billing_scheme: "per_unit", unit_amount: input.unitAmount },
  );
  if (existing && existing.id !== created.id) await stripe.prices.update(existing.id, { active: false });
  console.log(`price ${input.lookupKey}: created ${created.id}`);
  return created.id;
}

async function ensurePackPrice(productId: string, cur: Currency): Promise<string> {
  const lookupKey = `sl_pack_50${suffix(cur)}`;
  const amount = RATE_CARDS[cur].packCents;
  const existing = await findPriceByLookup(lookupKey);
  if (existing) {
    const pid = typeof existing.product === "string" ? existing.product : existing.product.id;
    if (existing.active && existing.type === "one_time" && existing.currency === cur && existing.unit_amount === amount && pid === productId) {
      console.log(`price ${lookupKey}: exists ${existing.id}`);
      return existing.id;
    }
  }
  const created = await stripe.prices.create({
    currency: cur,
    product: productId,
    unit_amount: amount,
    nickname: `50-sheet pack of prepaid sheet credits (${money(amount, cur)})`,
    lookup_key: lookupKey,
    transfer_lookup_key: true,
    metadata: { app: "sheetline", sheets: "50", currency: cur },
  });
  if (existing && existing.id !== created.id) await stripe.prices.update(existing.id, { active: false });
  console.log(`price ${lookupKey}: created ${created.id}`);
  return created.id;
}

async function ensureCardsOnlyPmc(): Promise<string | null> {
  // Verified 11 Dec: create accepts link=off, but update rejects any `link` field on this account
  // ("`link` is not available to this merchant"), so updates only touch card, Apple Pay and Google Pay.
  const prefs = {
    card: { display_preference: { preference: "on" as const } },
    apple_pay: { display_preference: { preference: "off" as const } },
    google_pay: { display_preference: { preference: "off" as const } },
  };
  let list: Stripe.PaymentMethodConfiguration[] = [];
  try {
    list = (await stripe.paymentMethodConfigurations.list({ limit: 100 })).data;
  } catch (err) {
    console.log(`payment method configuration: cannot list (${(err as Error).message}). Checkout uses allowed_payment_method_types=[card].`);
    return null;
  }
  const found = list.find((c) => c.name === PMC_NAME && c.active);
  if (found) {
    try {
      await stripe.paymentMethodConfigurations.update(found.id, prefs);
      console.log(`payment method configuration: exists ${found.id}`);
    } catch (err) {
      console.log(`payment method configuration: exists ${found.id} (update skipped: ${(err as Error).message})`);
    }
    return found.id;
  }
  try {
    const created = await stripe.paymentMethodConfigurations.create({ name: PMC_NAME, ...prefs });
    console.log(`payment method configuration: created ${created.id}`);
    return created.id;
  } catch (err) {
    console.log(`payment method configuration: not available (${(err as Error).message}). Checkout uses allowed_payment_method_types=[card].`);
    return null;
  }
}

async function ensurePortalConfig(): Promise<string> {
  const features: Stripe.BillingPortal.ConfigurationCreateParams.Features = {
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    customer_update: { enabled: false },
    subscription_cancel: { enabled: false },
    subscription_update: { enabled: false },
  };
  const business_profile = { headline: "Sheetline: invoices and the card used for your takeoff bills" };
  const list = await stripe.billingPortal.configurations.list({ limit: 100, active: true });
  const found = list.data.find((c) => c.metadata?.app === "sheetline");
  if (found) {
    await stripe.billingPortal.configurations.update(found.id, { features, business_profile });
    console.log(`portal configuration: exists ${found.id}`);
    return found.id;
  }
  const created = await stripe.billingPortal.configurations.create({
    name: "Sheetline customer portal",
    features,
    business_profile,
    metadata: { app: "sheetline" },
  });
  console.log(`portal configuration: created ${created.id}`);
  return created.id;
}

async function main() {
  const account = await stripe.accounts.retrieveCurrent();
  console.log(`account ${account.id} (country ${account.country}, default currency ${account.default_currency})`);

  const productIds = {
    takeoff: await ensureProduct(PRODUCTS.takeoff),
    revised: await ensureProduct(PRODUCTS.revised),
    rush: await ensureProduct(PRODUCTS.rush),
    pack: await ensureProduct(PRODUCTS.pack),
  };

  const meters: Record<MeterKey, string> = {
    sheets_taken_off: await ensureMeter("sheets_taken_off"),
    sheets_revised: await ensureMeter("sheets_revised"),
    rush_sheets: await ensureMeter("rush_sheets"),
  };

  type CurrencyPrices = { sheets_taken_off: string; sheets_revised: string; rush_sheets: string; pack: string };
  const currencyPrices = {} as Record<Currency, CurrencyPrices>;
  for (const cur of CURRENCIES) {
    const rc = RATE_CARDS[cur];
    const [t1, t2, t3] = rc.takeoffTiers;
    currencyPrices[cur] = {
      sheets_taken_off: await ensureMeteredPrice({
        lookupKey: `sl_takeoff_sheet${suffix(cur)}`,
        productId: productIds.takeoff,
        meterId: meters.sheets_taken_off,
        nickname: `Sheet taken off (${cur.toUpperCase()}): 1-100 ${money(t1.cents, cur)}, 101-300 ${money(t2.cents, cur)}, 301+ ${money(t3.cents, cur)} per month`,
        tiered: true,
        currency: cur,
      }),
      sheets_revised: await ensureMeteredPrice({
        lookupKey: `sl_revised_sheet${suffix(cur)}`,
        productId: productIds.revised,
        meterId: meters.sheets_revised,
        nickname: `Sheet revised by addendum: ${money(rc.revisedCents, cur)}`,
        tiered: false,
        unitAmount: rc.revisedCents,
        currency: cur,
      }),
      rush_sheets: await ensureMeteredPrice({
        lookupKey: `sl_rush_sheet${suffix(cur)}`,
        productId: productIds.rush,
        meterId: meters.rush_sheets,
        nickname: `Rush surcharge: ${money(rc.rushCents, cur)} per sheet`,
        tiered: false,
        unitAmount: rc.rushCents,
        currency: cur,
      }),
      pack: await ensurePackPrice(productIds.pack, cur),
    };
  }
  const usd = currencyPrices.usd;
  const prices = { sl_takeoff_sheet: usd.sheets_taken_off, sl_revised_sheet: usd.sheets_revised, sl_rush_sheet: usd.rush_sheets, sl_pack_50: usd.pack };

  const paymentMethodConfigurationId = await ensureCardsOnlyPmc();
  const portalConfigurationId = await ensurePortalConfig();

  const catalog = {
    note: "Written by scripts/stripe-setup.ts. Sandbox object IDs only (no secrets). Re-run the script to refresh.",
    accountId: account.id,
    livemode: false,
    apiVersion: "2026-11-18.endive",
    products: productIds,
    meters,
    meterEventNames: { sheets_taken_off: "sheets_taken_off", sheets_revised: "sheets_revised", rush_sheets: "rush_sheets" },
    prices,
    meterPrices: {
      sheets_taken_off: prices.sl_takeoff_sheet,
      sheets_revised: prices.sl_revised_sheet,
      rush_sheets: prices.sl_rush_sheet,
    },
    currencyPrices,
    paymentMethodConfigurationId,
    portalConfigurationId,
    updatedAt: new Date().toISOString(),
  };
  const out = resolve(process.cwd(), "src/lib/stripe/catalog.json");
  writeFileSync(out, JSON.stringify(catalog, null, 2) + "\n");
  console.log(`wrote ${out}`);
  console.log(JSON.stringify({ products: productIds, meters, currencyPrices, paymentMethodConfigurationId, portalConfigurationId }, null, 2));
}

main().catch((err) => {
  console.error("stripe-setup failed:", (err as Error).message);
  process.exit(1);
});
