"use client";
// Landing page price block with a currency switcher: the rate card, trial and pack in each billing currency.
// Amounts come from RATE_CARDS (src/lib/domain/pricing.ts), the same numbers the Stripe prices and quotes use.
import { useState } from "react";
import { RateTable } from "@/components/pricing/rate-table";
import {
  CURRENCIES,
  CURRENCY_NAMES,
  PACK_SHEETS,
  TRIAL_SHEETS,
  formatMoney,
  formatMoneyShort,
  rateCard,
  type Currency,
} from "@/lib/domain/pricing";
import { cn } from "@/lib/client/cn";

export function LandingPrices() {
  const [currency, setCurrency] = useState<Currency>("usd");
  const rc = rateCard(currency);
  return (
    <>
      <div className="mt-6 flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Show prices in">
        <span className="mr-1 text-[13px] text-muted">Show prices in</span>
        {CURRENCIES.map((c) => {
          const on = c === currency;
          return (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={on}
              title={CURRENCY_NAMES[c]}
              onClick={() => setCurrency(c)}
              className={cn(
                "h-8 rounded-md border px-2.5 font-mono text-[12px] font-medium transition-colors",
                on ? "border-ink bg-ink text-white" : "border-line-strong bg-surface text-ink-2 hover:bg-sunken",
              )}
            >
              {c.toUpperCase()}
            </button>
          );
        })}
      </div>
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1.5fr_1fr]">
        <div className="rounded-xl border border-line bg-surface px-5 py-2">
          <p className="pt-2 text-[12px] text-muted">Prices in {CURRENCY_NAMES[currency]}</p>
          <RateTable currency={currency} />
        </div>
        <div className="flex flex-col gap-6">
          <div className="rounded-xl border border-line bg-surface p-5">
            <p className="text-[13px] font-medium text-muted">Free trial</p>
            <p className="mt-1 text-[22px] font-semibold tracking-tight text-ink">{TRIAL_SHEETS} sheets free</p>
            <p className="mt-2 text-[14px] leading-relaxed text-ink-2">
              Save a card through Stripe Checkout and get {formatMoney(rc.trialCents, currency)} of promotional sheet credits. Once per
              card: the same card cannot start a second trial on another account.
            </p>
          </div>
          <div className="rounded-xl border border-line bg-surface p-5">
            <p className="text-[13px] font-medium text-muted">Prepaid pack</p>
            <p className="mt-1 text-[22px] font-semibold tracking-tight text-ink">
              {PACK_SHEETS}-sheet pack for {formatMoneyShort(rc.packCents, currency)}
            </p>
            <p className="mt-2 text-[14px] leading-relaxed text-ink-2">
              Paid once through Stripe Checkout. It becomes {formatMoney(rc.packCents, currency)} of prepaid sheet credits, used against
              your sheet charges before your card is.
            </p>
          </div>
          <p className="text-[13px] text-muted">
            Rush adds {formatMoney(rc.rushCents, currency)} per sheet for a 24-hour turnaround. Tiers count first takeoffs per calendar
            month. You are billed in your country&apos;s currency, set from your billing address; it is fixed once you accept the rate
            card.
          </p>
        </div>
      </div>
    </>
  );
}
