// Pricing rules from docs/SPEC.md. Must match the Stripe prices created by scripts/stripe-setup.ts.
// One rate card per billing currency. Local prices are round numbers set by hand (not a live FX conversion), so a
// customer in Manchester sees £5.00 a sheet, not £4.73. Rules that tie them together:
//   pack (50 sheets) = 50 x the second-tier price (a pack is the 101-300 rate, paid up front)
//   trial = 10 x the first-tier price (the first 10 sheets free)
//   Trusted cap starts at about 1,000 USD and rises to about 2,500 USD, rounded in each currency.
import type { Meter } from "../types";
import type { PricingContracts } from "../contracts";

export const CURRENCIES = ["usd", "gbp", "eur", "aud", "cad", "aed", "sgd", "nzd"] as const;
export type Currency = (typeof CURRENCIES)[number];

export type RateCard = {
  currency: Currency;
  /** Graduated tiers for first takeoffs, per calendar billing period. */
  takeoffTiers: { upTo: number; cents: number }[];
  revisedCents: number;
  rushCents: number;
  packCents: number;
  trialCents: number;
  capStartCents: number;
  capRaisedCents: number;
};

const card = (
  currency: Currency,
  [t1, t2, t3]: [number, number, number],
  revisedCents: number,
  rushCents: number,
  capStartCents: number,
  capRaisedCents: number,
): RateCard => ({
  currency,
  takeoffTiers: [
    { upTo: 100, cents: t1 },
    { upTo: 300, cents: t2 },
    { upTo: Infinity, cents: t3 },
  ],
  revisedCents,
  rushCents,
  packCents: 50 * t2,
  trialCents: 10 * t1,
  capStartCents,
  capRaisedCents,
});

/** The rate card in every currency we bill. Amounts are in the currency's minor unit (cents, pence, fils). */
export const RATE_CARDS: Record<Currency, RateCard> = {
  usd: card("usd", [600, 500, 400], 300, 200, 100_000, 250_000),
  gbp: card("gbp", [500, 400, 300], 250, 150, 80_000, 200_000),
  eur: card("eur", [550, 450, 350], 275, 175, 90_000, 225_000),
  aud: card("aud", [900, 750, 600], 450, 300, 150_000, 375_000),
  cad: card("cad", [800, 700, 550], 400, 275, 140_000, 350_000),
  aed: card("aed", [2_200, 1_800, 1_500], 1_100, 750, 350_000, 900_000),
  sgd: card("sgd", [800, 650, 550], 400, 275, 130_000, 330_000),
  nzd: card("nzd", [1_000, 850, 650], 500, 350, 170_000, 420_000),
};

export const CURRENCY_NAMES: Record<Currency, string> = {
  usd: "US dollars",
  gbp: "British pounds",
  eur: "euros",
  aud: "Australian dollars",
  cad: "Canadian dollars",
  aed: "UAE dirhams",
  sgd: "Singapore dollars",
  nzd: "New Zealand dollars",
};

export function toCurrency(c: string | null | undefined): Currency {
  const lc = (c ?? "").toLowerCase();
  return (CURRENCIES as readonly string[]).includes(lc) ? (lc as Currency) : "usd";
}

export function rateCard(currency?: string | null): RateCard {
  return RATE_CARDS[toCurrency(currency)];
}

// USD constants, kept for code that has no workspace at hand (the US demo persona and old call sites).
export const TAKEOFF_TIERS = RATE_CARDS.usd.takeoffTiers;
export const REVISED_SHEET_CENTS = RATE_CARDS.usd.revisedCents;
export const RUSH_SHEET_CENTS = RATE_CARDS.usd.rushCents;
export const PACK_SHEETS = 50;
export const TRIAL_SHEETS = 10;
export const PACK_PRICE_CENTS = RATE_CARDS.usd.packCents;
export const TRIAL_CREDIT_CENTS = RATE_CARDS.usd.trialCents; // first 10 sheets
export const TRUSTED_CAP_START_CENTS = RATE_CARDS.usd.capStartCents;
export const TRUSTED_CAP_RAISED_CENTS = RATE_CARDS.usd.capRaisedCents;

export const METER_LABELS: Record<Meter, string> = {
  sheets_taken_off: "Sheets taken off",
  sheets_revised: "Sheets revised (addenda)",
  rush_sheets: "Rush sheets (24-hour)",
};

/** Price of the next sheet on a meter in the given currency (default USD). */
export const unitPriceCents = (meter: Meter, alreadyUsed: number, currency?: string | null): number => {
  const rc = rateCard(currency);
  if (meter === "sheets_revised") return rc.revisedCents;
  if (meter === "rush_sheets") return rc.rushCents;
  const next = alreadyUsed + 1;
  return rc.takeoffTiers.find((t) => next <= t.upTo)!.cents;
};
// Type check against the shared contract (the extra currency argument is optional).
const _unitPriceContract: PricingContracts["unitPriceCents"] = unitPriceCents;
void _unitPriceContract;

export const estimateCents = (input: { sheets: number; rush: boolean; usedThisPeriod: number; currency?: string | null }): number => {
  const { sheets, rush, usedThisPeriod, currency } = input;
  let total = 0;
  for (let i = 0; i < sheets; i++) total += unitPriceCents("sheets_taken_off", usedThisPeriod + i, currency);
  if (rush) total += sheets * rateCard(currency).rushCents;
  return total;
};
const _estimateContract: PricingContracts["estimateCents"] = estimateCents;
void _estimateContract;

const LOCALE: Record<Currency, string> = {
  usd: "en-US",
  gbp: "en-GB",
  eur: "en-IE",
  aud: "en-AU",
  cad: "en-CA",
  aed: "en-AE",
  sgd: "en-SG",
  nzd: "en-NZ",
};

/** "$6.00", "£5.00", "€5.50", "A$9.00", "CA$8.00", "AED 22.00", "S$8.00", "NZ$10.00". */
export function formatMoney(cents: number, currency?: string | null): string {
  const cur = toCurrency(currency);
  // en-US symbols disambiguate dollars (A$, CA$, NZ$) the same way on every server and browser.
  const s = (cents / 100).toLocaleString("en-US", { style: "currency", currency: cur.toUpperCase(), minimumFractionDigits: 2 });
  return s.replace(/^AED\s?/, "AED ").replace(/^SGD\s?/, "S$");
}

/** "£5" for whole amounts, "£5.50" otherwise. */
export function formatMoneyShort(cents: number, currency?: string | null): string {
  const full = formatMoney(cents, currency);
  return cents % 100 === 0 ? full.replace(/\.00$/, "") : full;
}

/** Kept for old call sites: USD unless a currency is given. */
export const formatUsd = (cents: number, currency?: string | null) => formatMoney(cents, currency);

/** The locale we use to print numbers for a currency's customers. */
export const currencyLocale = (currency?: string | null) => LOCALE[toCurrency(currency)];
