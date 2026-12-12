// Price list rendered from the pricing constants (src/lib/domain/pricing.ts), so the page and Stripe never disagree.
import {
  PACK_PRICE_CENTS,
  PACK_SHEETS,
  TAKEOFF_TIERS,
  TRIAL_CREDIT_CENTS,
  formatMoney,
  formatMoneyShort,
  rateCard,
} from "@/lib/domain/pricing";
import { cn } from "@/lib/client/cn";

export type RateRow = {
  key: string;
  what: string;
  detail?: string;
  price: string;
  unit?: string;
  meter: string | null;
  zero?: boolean;
};

export function takeoffTierRows(currency?: string | null, board = "drywall"): RateRow[] {
  let from = 1;
  return rateCard(currency).takeoffTiers.map((t, i) => {
    const label = Number.isFinite(t.upTo) ? `sheets ${from}–${t.upTo} in a month` : `sheet ${from} and up in a month`;
    const row: RateRow = {
      key: `tier-${i}`,
      what: `First takeoff, ${label}`,
      detail: i === 0 ? `Each sheet that matters for ${board} or paint.` : undefined,
      price: formatMoney(t.cents, currency),
      unit: "per sheet",
      meter: "sheets_taken_off",
    };
    if (Number.isFinite(t.upTo)) from = t.upTo + 1;
    return row;
  });
}

export function rateRows(currency?: string | null, board = "drywall"): RateRow[] {
  const rc = rateCard(currency);
  const zero = formatMoneyShort(0, currency);
  return [
    ...takeoffTierRows(currency, board),
    {
      key: "revised",
      what: "Re-takeoff of a sheet the architect replaced in an addendum",
      detail: "The architect's own words are quoted next to the line.",
      price: formatMoney(rc.revisedCents, currency),
      unit: "per sheet",
      meter: "sheets_revised",
    },
    {
      key: "rush",
      what: "Rush: 24-hour turnaround",
      detail: "Added on top of the sheet price.",
      price: `+${formatMoney(rc.rushCents, currency)}`,
      unit: "per sheet",
      meter: "rush_sheets",
    },
    {
      key: "not-trade",
      what: `Sheets outside ${board} and paint`,
      detail: "Structural, mechanical, electrical, plumbing, civil, site, specification pages, cover.",
      price: zero,
      meter: null,
      zero: true,
    },
    {
      key: "spec-only",
      what: "Addendum that changes specifications only",
      detail: "No drawing sheet replaced, nothing to re-measure.",
      price: zero,
      meter: null,
      zero: true,
    },
    {
      key: "late",
      what: "Sheet delivered after the time we promised",
      detail: "Billed, then credited back automatically.",
      price: `${zero} net`,
      meter: null,
      zero: true,
    },
  ];
}

export const TRIAL_SHEETS = Math.round(TRIAL_CREDIT_CENTS / TAKEOFF_TIERS[0].cents);

export function RateTable({
  showMeters = true,
  className,
  currency,
  board,
}: {
  showMeters?: boolean;
  className?: string;
  currency?: string | null;
  /** Trade word for the board: "drywall" (US, Canada) or "plasterboard" (UK, Ireland, Australia, New Zealand). */
  board?: string;
}) {
  const rows = rateRows(currency, board);
  return (
    <div className={cn("overflow-x-auto", className)}>
      <table className="w-full border-collapse text-left text-[14px]">
        <thead>
          <tr className="border-b border-line text-[12px] text-muted">
            <th scope="col" className="py-2 pr-4 font-medium">
              What
            </th>
            {showMeters ? (
              <th scope="col" className="hidden py-2 pr-4 font-medium md:table-cell">
                Stripe meter
              </th>
            ) : null}
            <th scope="col" className="py-2 text-right font-medium">
              Price
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-line last:border-b-0">
              <td className="py-3 pr-4 align-top">
                <div className="font-medium text-ink">{r.what}</div>
                {r.detail ? <div className="mt-0.5 text-[13px] text-muted">{r.detail}</div> : null}
              </td>
              {showMeters ? (
                <td className="hidden py-3 pr-4 align-top md:table-cell">
                  {r.meter ? (
                    <code className="font-mono text-[12px] text-ink-2">{r.meter}</code>
                  ) : (
                    <span className="text-[12px] text-muted">not metered</span>
                  )}
                </td>
              ) : null}
              <td className="py-3 text-right align-top whitespace-nowrap">
                <span className={cn("font-mono tabular", r.zero ? "text-ok" : "text-ink")}>{r.price}</span>
                {r.unit ? <div className="text-[12px] text-muted">{r.unit}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const PACK = { sheets: PACK_SHEETS, priceCents: PACK_PRICE_CENTS };
