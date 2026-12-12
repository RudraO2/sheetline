// Sandbox catalog IDs written by scripts/stripe-setup.ts. Owner: Stripe.
// One set of prices per billing currency (Quotes do not support multi-currency prices, so each currency has its own
// metered prices and pack price; lookup keys sl_takeoff_sheet[_gbp], ...). Meters and products are shared.
import type { Meter } from "../types";
import { CURRENCIES, toCurrency, type Currency } from "../domain/pricing";
import catalogJson from "./catalog.json";

type CurrencyPrices = Record<Meter, string> & { pack: string };

type Catalog = {
  accountId: string;
  livemode: boolean;
  apiVersion: string;
  products: { takeoff: string; revised: string; rush: string; pack: string };
  meters: Record<Meter, string>;
  prices: { sl_takeoff_sheet: string; sl_revised_sheet: string; sl_rush_sheet: string; sl_pack_50: string };
  meterPrices: Record<Meter, string>;
  currencyPrices: Record<Currency, CurrencyPrices>;
  paymentMethodConfigurationId: string | null;
  portalConfigurationId: string | null;
};

export const catalog = catalogJson as unknown as Catalog;

export const METERS: Meter[] = ["sheets_taken_off", "sheets_revised", "rush_sheets"];

function pricesFor(currency?: string | null): CurrencyPrices {
  const cur = toCurrency(currency);
  return catalog.currencyPrices?.[cur] ?? { ...catalog.meterPrices, pack: catalog.prices.sl_pack_50 };
}

/** Metered price per meter in a currency (one subscription item each). Default USD. */
export function meterPrice(meter: Meter, currency?: string | null): string {
  return pricesFor(currency)[meter];
}

/** The three metered prices of a currency, in rate-card order. Default USD. */
export function meteredPriceIds(currency?: string | null): string[] {
  const p = pricesFor(currency);
  return METERS.map((m) => p[m]);
}

/** The 50-sheet pack price in a currency. Default USD. */
export function packPriceId(currency?: string | null): string {
  return pricesFor(currency).pack;
}

/** USD (kept for old call sites). */
export const METER_PRICE: Record<Meter, string> = catalog.meterPrices;
export const METERED_PRICE_IDS: string[] = METERS.map((m) => catalog.meterPrices[m]);
export const PACK_PRICE_ID = catalog.prices.sl_pack_50;

/** Every metered price id we ever bill, in any currency. */
const ALL_METERED = new Map<string, { meter: Meter; currency: Currency }>();
for (const cur of CURRENCIES) {
  const p = pricesFor(cur);
  for (const m of METERS) ALL_METERED.set(p[m], { meter: m, currency: cur });
}

export function meterForPrice(priceId: string | null | undefined): Meter | null {
  if (!priceId) return null;
  return ALL_METERED.get(priceId)?.meter ?? null;
}

export function currencyForPrice(priceId: string | null | undefined): Currency | null {
  if (!priceId) return null;
  return ALL_METERED.get(priceId)?.currency ?? null;
}

export function isPackPrice(priceId: string | null | undefined): boolean {
  return !!priceId && CURRENCIES.some((c) => pricesFor(c).pack === priceId);
}
