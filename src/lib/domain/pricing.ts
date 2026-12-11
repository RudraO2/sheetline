// Pricing rules from docs/SPEC.md. Must match the Stripe prices created by scripts/stripe-setup.ts.
import type { Meter } from "../types";
import type { PricingContracts } from "../contracts";

/** Graduated tiers for first takeoffs, per calendar billing period. */
export const TAKEOFF_TIERS = [
  { upTo: 100, cents: 600 },
  { upTo: 300, cents: 500 },
  { upTo: Infinity, cents: 400 },
] as const;
export const REVISED_SHEET_CENTS = 300;
export const RUSH_SHEET_CENTS = 200;
export const PACK_SHEETS = 50;
export const PACK_PRICE_CENTS = 25_000;
export const TRIAL_CREDIT_CENTS = 6_000; // first 10 sheets
export const TRUSTED_CAP_START_CENTS = 100_000;
export const TRUSTED_CAP_RAISED_CENTS = 250_000;

export const METER_LABELS: Record<Meter, string> = {
  sheets_taken_off: "Sheets taken off",
  sheets_revised: "Sheets revised (addenda)",
  rush_sheets: "Rush sheets (24-hour)",
};

export const unitPriceCents: PricingContracts["unitPriceCents"] = (meter, alreadyUsed) => {
  if (meter === "sheets_revised") return REVISED_SHEET_CENTS;
  if (meter === "rush_sheets") return RUSH_SHEET_CENTS;
  const next = alreadyUsed + 1;
  return TAKEOFF_TIERS.find((t) => next <= t.upTo)!.cents;
};

export const estimateCents: PricingContracts["estimateCents"] = ({ sheets, rush, usedThisPeriod }) => {
  let total = 0;
  for (let i = 0; i < sheets; i++) total += unitPriceCents("sheets_taken_off", usedThisPeriod + i);
  if (rush) total += sheets * RUSH_SHEET_CENTS;
  return total;
};

export const formatUsd = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
