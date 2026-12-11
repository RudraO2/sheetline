// Sandbox catalog IDs written by scripts/stripe-setup.ts. Owner: Stripe.
import type { Meter } from "../types";
import catalogJson from "./catalog.json";

type Catalog = {
  accountId: string;
  livemode: boolean;
  apiVersion: string;
  products: { takeoff: string; revised: string; rush: string; pack: string };
  meters: Record<Meter, string>;
  prices: { sl_takeoff_sheet: string; sl_revised_sheet: string; sl_rush_sheet: string; sl_pack_50: string };
  meterPrices: Record<Meter, string>;
  paymentMethodConfigurationId: string | null;
  portalConfigurationId: string | null;
};

export const catalog = catalogJson as unknown as Catalog;

export const METERS: Meter[] = ["sheets_taken_off", "sheets_revised", "rush_sheets"];

/** Metered price per meter (one subscription item each). */
export const METER_PRICE: Record<Meter, string> = catalog.meterPrices;

/** The three metered prices, in rate-card order. */
export const METERED_PRICE_IDS: string[] = METERS.map((m) => catalog.meterPrices[m]);

export const PACK_PRICE_ID = catalog.prices.sl_pack_50;

export function meterForPrice(priceId: string | null | undefined): Meter | null {
  if (!priceId) return null;
  return METERS.find((m) => catalog.meterPrices[m] === priceId) ?? null;
}
