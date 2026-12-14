"use client";
import { useState, type FormEvent } from "react";
import { ArrowUpRight, Check, CreditCard, Download, Plus } from "lucide-react";
import type { BillingView, Meter, WorkspaceView } from "@/lib/types";
import { billingTrust, errorMessage, openPortal, setBudget, startPackCheckout } from "@/lib/client/api";
import { revalidate } from "@/lib/client/use-get";
import { useBilling, useWorkspace } from "@/lib/client/hooks";
import { dateOnly, dateTime, meterLabel, money, moneyShort, period, plural, displayRates } from "@/lib/client/format";
import { PACK_SHEETS } from "@/lib/domain/pricing";
import { cn } from "@/lib/client/cn";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, Disclosure, PageHeader, Stat } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { inputClass } from "@/components/ui/field";
import { EmptyState, ErrorState, Notice, Skeleton, TableSkeleton } from "@/components/ui/states";
import { Table, TD, TH, THead, TR } from "@/components/ui/table";
import { InvoiceStatusChip, TierChip } from "@/components/status";
import { EventsFeed } from "@/components/events-feed";

/** Paid invoices after which the spending cap rises (matches reconcileTrust in the Stripe layer). */
const CAP_RAISE_AFTER = 3;

const METERS: Meter[] = ["sheets_taken_off", "sheets_revised", "rush_sheets"];

const meterPrice = (): Record<Meter, string> => ({
  sheets_taken_off: displayRates().takeoffTiers.map((t) => moneyShort(t.cents)).join(" / "),
  sheets_revised: money(displayRates().revisedCents),
  rush_sheets: money(displayRates().rushCents),
});

// ---------- Actions shared by the header and the credits card ----------

function useBillingActions() {
  const [busy, setBusy] = useState<"pack" | "portal" | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function go(kind: "pack" | "portal") {
    setBusy(kind);
    setError(null);
    try {
      const { url } = kind === "pack" ? await startPackCheckout(1) : await openPortal();
      window.location.assign(url);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  }
  return { busy, error, buyPack: () => go("pack"), manageCard: () => go("portal") };
}

// ---------- Tier and spending cap ----------

function TierCard({ billing, workspace }: { billing: BillingView; workspace: WorkspaceView | undefined }) {
  const trust = billingTrust(billing);
  // trust.paidInvoices counts only invoices paid with real money (card or pack credits); pack receipts do not move the tier.
  const paid = trust?.paidInvoices ?? workspace?.paidInvoices ?? billing.invoices.filter((i) => i.status === "paid").length;
  const trusted = billing.tier === "trusted";
  const cap = billing.thresholdCapCents ?? (trusted ? displayRates().capStartCents : null);
  const steps = [
    { key: "prepaid", title: "Prepaid", detail: "Work runs on prepaid sheet credits.", done: true, current: !trusted },
    {
      key: "trusted",
      title: `Trusted, ${money(displayRates().capStartCents)} cap`,
      detail: "After your first invoice paid by card or pack credits.",
      done: trusted,
      current: trusted && paid < CAP_RAISE_AFTER,
    },
    {
      key: "raised",
      title: `Trusted, ${money(displayRates().capRaisedCents)} cap`,
      detail: `After ${CAP_RAISE_AFTER} paid invoices.`,
      done: trusted && paid >= CAP_RAISE_AFTER,
      current: trusted && paid >= CAP_RAISE_AFTER,
    },
  ];
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            How you are billed <TierChip tier={billing.tier} />
          </span>
        }
        description={`Billing period ${period(billing.period.start, billing.period.end)}. ${plural(paid, "paid invoice")} so far.`}
      />
      <div className="grid grid-cols-1 gap-6 px-5 py-5 lg:grid-cols-[1.2fr_1fr]">
        <div className="space-y-3 text-[13px] leading-relaxed text-ink-2">
          {trusted ? (
            <>
              <p>
                <strong className="font-semibold text-ink">Billed after delivery.</strong> Stripe adds up every delivered sheet during the
                month and invoices it at month end.
              </p>
              <p>
                <strong className="font-semibold text-ink">Spending cap {money(cap)}.</strong> If this month&apos;s usage reaches the cap
                before month end, Stripe invoices it right away and charges your card. That is a Stripe billing threshold, so the bill never
                runs far ahead of payment.
              </p>
              {paid < CAP_RAISE_AFTER ? (
                <p className="text-muted">
                  The cap rises to {money(displayRates().capRaisedCents)} after {CAP_RAISE_AFTER} paid invoices ({paid} of {CAP_RAISE_AFTER}).
                </p>
              ) : null}
            </>
          ) : (
            <>
              <p>
                <strong className="font-semibold text-ink">Prepaid sheet credits.</strong> A job goes to the estimating desk only when your
                credits cover its estimate. Delivered sheets are drawn from the credits on your monthly invoice, before your card is charged.
              </p>
              <p>
                After your first paid invoice you move to <strong className="font-semibold text-ink">Trusted</strong>: billed after delivery,
                with a spending cap of {money(displayRates().capStartCents)} a month.
              </p>
              {trust?.rule ? <p className="text-[12px] text-muted">{trust.rule}</p> : null}
            </>
          )}
        </div>
        <ol className="space-y-0" aria-label="Billing tiers">
          {steps.map((st, i) => (
            <li key={st.key} className="relative flex gap-3 pb-4 last:pb-0">
              {i < steps.length - 1 ? (
                <span aria-hidden className={cn("absolute top-6 left-[11px] h-[calc(100%-20px)] w-px", st.done ? "bg-ok" : "bg-line-strong")} />
              ) : null}
              <span
                className={cn(
                  "relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full border font-mono text-[11px]",
                  st.done ? "border-ok bg-ok text-white" : "border-line-strong bg-surface text-muted",
                  st.current && "ring-4 ring-ok-soft",
                )}
              >
                {st.done ? <Check className="size-3.5" strokeWidth={3} aria-hidden /> : i + 1}
              </span>
              <div className="min-w-0 pt-0.5">
                <div className={cn("text-[13px] font-medium", st.done ? "text-ink" : "text-ink-2")}>
                  {st.title}
                  {st.current ? <span className="ml-2 text-[12px] font-normal text-ok">You are here</span> : null}
                </div>
                <div className="text-[12px] text-muted">{st.detail}</div>
              </div>
            </li>
          ))}
        </ol>
      </div>
      {billing.period.clockTime ? (
        <p className="border-t border-line px-5 py-2.5 text-[12px] text-muted">
          Sandbox time on this customer&apos;s Stripe test clock: <span className="font-mono text-ink-2">{dateTime(billing.period.clockTime)}</span>
        </p>
      ) : null}
    </Card>
  );
}

// ---------- Usage: our ledger next to Stripe's meter summaries ----------

function UsageCard({ billing }: { billing: BillingView }) {
  const ours = new Map(billing.usage.map((u) => [u.meter, u.quantity]));
  const stripe = billing.stripeUsage ? new Map(billing.stripeUsage.map((u) => [u.meter, u.quantity])) : null;
  const behind = stripe ? METERS.some((m) => (stripe.get(m) ?? 0) < (ours.get(m) ?? 0)) : false;
  return (
    <Card>
      <CardHeader
        title="Usage this month"
        description="Every delivered sheet is one meter event in Stripe. Our ledger and Stripe's count should agree."
      />
      <Table>
        <THead>
          <tr>
            <TH>Meter</TH>
            <TH>Price</TH>
            <TH className="text-right">Our ledger</TH>
            <TH className="text-right">Stripe meter</TH>
            <TH>Check</TH>
          </tr>
        </THead>
        <tbody>
          {METERS.map((m) => {
            const q = ours.get(m) ?? 0;
            const sq = stripe ? stripe.get(m) ?? 0 : null;
            return (
              <TR key={m}>
                <TD>
                  <div className="font-medium text-ink">{meterLabel(m)}</div>
                  <code className="font-mono text-[11px] text-muted">{m}</code>
                </TD>
                <TD className="font-mono text-[13px] whitespace-nowrap tabular">{meterPrice()[m]}</TD>
                <TD className="text-right font-mono tabular">{q}</TD>
                <TD className="text-right font-mono tabular">{sq ?? "–"}</TD>
                <TD>
                  {sq == null ? (
                    <span className="text-[12px] text-muted">Not available</span>
                  ) : sq === q ? (
                    <Chip tone="ok">Matches</Chip>
                  ) : sq < q ? (
                    <Chip tone="warn">Stripe {q - sq} behind</Chip>
                  ) : (
                    <Chip tone="bad">Stripe {sq - q} ahead</Chip>
                  )}
                </TD>
              </TR>
            );
          })}
        </tbody>
      </Table>
      <p className="border-t border-line px-5 py-2.5 text-[12px] text-muted">
        {stripe == null
          ? "Stripe's meter summary could not be read just now. The invoice still uses every event Stripe received."
          : behind
            ? "Stripe's meter summaries can trail new events by a few minutes. The invoice counts every event."
            : "Each event carries a unique identifier per sheet and revision, so a retry can never bill a sheet twice."}
      </p>
    </Card>
  );
}

// ---------- Bill so far: Stripe's invoice preview ----------

function BillSoFarCard({ billing }: { billing: BillingView }) {
  const p = billing.preview;
  return (
    <Card>
      <CardHeader
        title="Bill so far"
        description={
          billing.period.end ? `Stripe's preview of the invoice due ${dateOnly(billing.period.end)}.` : "Stripe's preview of this month's invoice."
        }
      />
      {!p ? (
        <p className="px-5 py-6 text-[13px] text-muted">No invoice preview yet. It appears once the rate card is accepted.</p>
      ) : (
        <div className="px-5 py-4 text-[13px]">
          {p.lines.length ? (
            <ul className="space-y-2">
              {p.lines.map((l, i) => (
                <li key={i} className="flex justify-between gap-4">
                  <span className="text-ink-2">
                    {l.description}
                    {l.quantity != null && l.quantity > 0 && !/\d+\s*[x×]\s*\$/.test(l.description ?? "") ? (
                      <span className="ml-1.5 font-mono text-[12px] text-muted">× {l.quantity}</span>
                    ) : null}
                  </span>
                  <span className="font-mono whitespace-nowrap tabular">{money(l.amountCents)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">No usage yet this month.</p>
          )}
          <div className="mt-3 space-y-1.5 border-t border-line pt-3">
            <div className="flex justify-between gap-4 text-ink-2">
              <span>Subtotal</span>
              <span className="font-mono tabular">{money(p.subtotalCents)}</span>
            </div>
            <div className="flex justify-between gap-4 text-ok">
              <span>Prepaid sheet credits applied</span>
              <span className="font-mono tabular">{p.creditsAppliedCents ? `−${money(p.creditsAppliedCents)}` : money(0)}</span>
            </div>
            <div className="flex justify-between gap-4 pt-1 text-[15px] font-semibold text-ink">
              <span>Card will be charged</span>
              <span className="font-mono tabular">{money(p.totalCents)}</span>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

// ---------- Prepaid sheet credits ----------

const GRANT_KIND: Record<string, string> = { paid: "Bought", promotional: "Free" };

function CreditsCard({ billing, actions }: { billing: BillingView; actions: ReturnType<typeof useBillingActions> }) {
  const c = billing.credits as BillingView["credits"] & { stripeAvailableCents?: number; accruedCents?: number };
  const grants = [...c.grants].sort((a, b) => (b.remainingCents ?? 0) - (a.remainingCents ?? 0));
  return (
    <Card>
      <CardHeader
        title="Prepaid sheet credits"
        description="Stripe credit grants. They pay for metered sheets on your invoice before your card is charged."
        actions={
          <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={actions.buyPack} loading={actions.busy === "pack"} disabled={!!actions.busy}>
            Buy a {PACK_SHEETS}-sheet pack, {money(displayRates().packCents)}
          </Button>
        }
      />
      <div className="grid grid-cols-2 gap-4 px-5 py-4 sm:grid-cols-3">
        <Stat label="Available now" value={money(c.availableCents)} hint="After this month's usage so far" />
        {typeof c.accruedCents === "number" ? <Stat label="Used this month" value={money(c.accruedCents)} hint="Comes off at invoice time" /> : null}
        {typeof c.stripeAvailableCents === "number" ? (
          <Stat label="Stripe credit balance" value={money(c.stripeAvailableCents)} hint="Before this month's usage" />
        ) : (
          <Stat label="Stripe ledger" value={money(c.ledgerCents)} hint="Credit balance summary" />
        )}
      </div>
      {grants.length ? (
        <Table>
          <THead>
            <tr>
              <TH>Grant</TH>
              <TH>Type</TH>
              <TH className="text-right">Amount</TH>
              <TH className="text-right">Left</TH>
              <TH>Expires</TH>
            </tr>
          </THead>
          <tbody>
            {grants.map((g) => (
              <TR key={g.id}>
                <TD>
                  <div className="text-ink">{g.name}</div>
                  <code className="font-mono text-[11px] text-muted">{g.id}</code>
                </TD>
                <TD className="text-ink-2">{GRANT_KIND[g.category] ?? g.category}</TD>
                <TD className="text-right font-mono tabular">{money(g.amountCents)}</TD>
                <TD className="text-right font-mono tabular">{g.remainingCents == null ? "–" : money(g.remainingCents)}</TD>
                <TD className="whitespace-nowrap text-ink-2">{g.expiresAt ? dateOnly(g.expiresAt) : "Never"}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      ) : (
        <p className="border-t border-line px-5 py-4 text-[13px] text-muted">
          No credit grants yet. Saving a card adds 10 free sheets; a pack adds {money(displayRates().packCents)}.
        </p>
      )}
      {actions.error ? (
        <div className="border-t border-line px-5 py-3">
          <Notice tone="bad">{actions.error}</Notice>
        </div>
      ) : null}
    </Card>
  );
}

// ---------- Invoices ----------

function InvoicesCard({ billing }: { billing: BillingView }) {
  const invoices = [...billing.invoices].sort((a, b) => ((a.periodEnd ?? "") < (b.periodEnd ?? "") ? 1 : -1));
  return (
    <Card>
      <CardHeader title="Invoices" description="Finalized by Stripe at the end of each billing period, or early when the spending cap is reached." />
      {!invoices.length ? (
        <EmptyState title="No invoices yet">
          Your first invoice is created when the billing period closes. In the sandbox you can close the month from the demo console.
        </EmptyState>
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>Invoice</TH>
              <TH>Period</TH>
              <TH>Status</TH>
              <TH className="text-right">Total</TH>
              <TH className="text-right">Paid</TH>
              <TH>Credit notes</TH>
              <TH className="text-right">Links</TH>
            </tr>
          </THead>
          <tbody>
            {invoices.map((inv) => (
              <TR key={inv.id}>
                <TD>
                  <div className="font-mono text-[13px] text-ink">{inv.number ?? "Draft"}</div>
                  <code className="font-mono text-[11px] text-muted">{inv.id}</code>
                </TD>
                <TD className="whitespace-nowrap text-ink-2">{period(inv.periodStart, inv.periodEnd)}</TD>
                <TD>
                  <InvoiceStatusChip status={inv.status} />
                </TD>
                <TD className="text-right font-mono tabular">{money(inv.totalCents)}</TD>
                <TD className="text-right font-mono tabular">{money(inv.amountPaidCents)}</TD>
                <TD>
                  {inv.creditNotes.length ? (
                    <ul className="space-y-0.5 text-[12px]">
                      {inv.creditNotes.map((cn) => (
                        <li key={cn.id}>
                          <span className="font-mono text-ok">−{money(cn.amountCents)}</span>
                          {cn.reason ? <span className="ml-1.5 text-muted">{cn.reason.replaceAll("_", " ")}</span> : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-[12px] text-muted">None</span>
                  )}
                </TD>
                <TD className="text-right whitespace-nowrap">
                  <div className="flex justify-end gap-3 text-[13px]">
                    {inv.hostedUrl ? (
                      <a href={inv.hostedUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
                        View <ArrowUpRight className="size-3.5" aria-hidden />
                      </a>
                    ) : null}
                    {inv.pdfUrl ? (
                      <a href={inv.pdfUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
                        PDF <Download className="size-3.5" aria-hidden />
                      </a>
                    ) : null}
                    {!inv.hostedUrl && !inv.pdfUrl ? <span className="text-muted">–</span> : null}
                  </div>
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

// ---------- Budget alert ----------

function BudgetCard({ billing }: { billing: BillingView }) {
  const b = billing.budget;
  const [value, setValue] = useState<string>(b.sheets ? String(b.sheets) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const n = Number(value);
  const valid = Number.isInteger(n) && n >= 1 && n <= 100_000;
  const pct = b.sheets ? Math.min(100, Math.round((b.usedSheets / b.sheets) * 100)) : 0;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!valid) {
      setError("Enter a whole number of sheets, 1 or more.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await setBudget(n);
      setSaved(n);
      await revalidate("/api/billing");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader
        title="Budget alert"
        description="A Stripe usage alert on the sheets-taken-off meter. Stripe emails you and we flag it here when the month passes your number."
      />
      <div className="space-y-4 px-5 py-4">
        {b.sheets ? (
          <div>
            <div className="flex items-baseline justify-between text-[13px]">
              <span className="text-ink-2">
                {b.usedSheets} of {plural(b.sheets, "sheet")} this month
              </span>
              {b.triggered ? <Chip tone="warn">Alert sent</Chip> : <Chip tone="ok">Under budget</Chip>}
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className={cn("h-full rounded-full", b.triggered ? "bg-warn" : "bg-accent")} style={{ width: `${pct}%` }} />
            </div>
          </div>
        ) : (
          <p className="text-[13px] text-muted">No alert set.</p>
        )}
        <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3" noValidate>
          <label className="block">
            <span className="mb-1.5 block text-[13px] font-medium text-ink">Tell me when this month passes</span>
            <span className="flex items-center gap-2">
              <input
                className={cn(inputClass, "w-28 font-mono tabular")}
                inputMode="numeric"
                value={value}
                onChange={(e) => {
                  setValue(e.target.value.replace(/[^\d]/g, ""));
                  setSaved(null);
                }}
                aria-invalid={!!error}
                placeholder="100"
              />
              <span className="text-[13px] text-ink-2">sheets</span>
            </span>
          </label>
          <Button type="submit" loading={busy} disabled={!value}>
            {b.sheets ? "Update alert" : "Set alert"}
          </Button>
          {saved ? (
            <span className="text-[13px] text-ok" role="status">
              Alert set at {plural(saved, "sheet")}.
            </span>
          ) : null}
        </form>
        {valid && value ? (
          <p className="text-[12px] text-muted">
            At today&apos;s first-takeoff prices, {plural(n, "sheet")} is about {money(estimateFor(n))} before credits.
          </p>
        ) : null}
        {error ? <Notice tone="bad">{error}</Notice> : null}
      </div>
    </Card>
  );
}

function estimateFor(sheets: number) {
  let total = 0;
  let from = 0;
  for (const t of displayRates().takeoffTiers) {
    const upTo = Number.isFinite(t.upTo) ? t.upTo : Infinity;
    const n = Math.max(0, Math.min(sheets, upTo) - from);
    total += n * t.cents;
    from = upTo;
    if (sheets <= upTo) break;
  }
  return total;
}

// ---------- Page ----------

function BillingSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-6">
      <Skeleton className="h-44" />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <TableSkeleton rows={3} />
        <TableSkeleton rows={3} />
      </div>
    </div>
  );
}

export function Billing() {
  const { billing, error, loading, refresh, updatedAt } = useBilling(8000);
  const { workspace } = useWorkspace();
  const actions = useBillingActions();
  const card = workspace?.card;

  return (
    <>
      <PageHeader
        title="Billing"
        description="Prices, usage, credits and invoices. Everything on this page is read from Stripe and our usage ledger."
        actions={
          <>
            <Button
              icon={<CreditCard className="size-4" />}
              onClick={actions.manageCard}
              loading={actions.busy === "portal"}
              disabled={!!actions.busy || !workspace?.stripeCustomerId}
              title="Opens the Stripe customer portal"
            >
              {card?.last4 ? `${card.brand ? card.brand[0].toUpperCase() + card.brand.slice(1) : "Card"} ending ${card.last4}` : "Manage card"}
            </Button>
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={actions.buyPack} loading={actions.busy === "pack"} disabled={!!actions.busy}>
              Buy a {PACK_SHEETS}-sheet pack
            </Button>
          </>
        }
      />
      {actions.error ? (
        <Notice tone="bad" className="mb-6">
          {actions.error}
        </Notice>
      ) : null}
      {!billing && loading ? (
        <BillingSkeleton />
      ) : !billing ? (
        <Card>
          <ErrorState title="Billing could not be loaded" message={errorMessage(error)} onRetry={refresh} />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-6">
          {error ? (
            <Notice tone="warn">
              Showing billing from {updatedAt ? dateTime(updatedAt) : "earlier"}. The latest refresh failed: {errorMessage(error)}
            </Notice>
          ) : null}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-2xl bg-ink px-5 py-4 shadow-card">
              <Stat inverse label="Bill so far" value={money(billing.preview?.totalCents ?? 0)} hint="After credits" />
            </div>
            <Card className="px-5 py-4">
              <Stat label="Prepaid sheet credits" value={money(billing.credits.availableCents)} hint="Available now" />
            </Card>
            <Card className="px-5 py-4">
              <Stat
                label="Sheets this month"
                value={billing.usage.reduce((n, u) => n + (u.meter === "rush_sheets" ? 0 : u.quantity), 0)}
                hint="Taken off and revised"
              />
            </Card>
            <Card className="px-5 py-4">
              <Stat
                label="Next invoice"
                value={<span className="font-sans text-[22px]">{billing.period.end ? dateOnly(billing.period.end) : "–"}</span>}
                hint="End of billing period"
              />
            </Card>
          </div>
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.35fr_1fr]">
            <BillSoFarCard billing={billing} />
            <CreditsCard billing={billing} actions={actions} />
          </div>
          <InvoicesCard billing={billing} />
          <div className="grid grid-cols-1 gap-3">
            <Disclosure
              bare
              summary="Your plan and spending cap"
              hint={billing.tier === "trusted" ? "Trusted: billed after delivery" : "Prepaid: credits first"}
            >
              <TierCard billing={billing} workspace={workspace} />
            </Disclosure>
            <Disclosure bare summary="Usage by meter, checked against Stripe" hint="Our ledger next to Stripe's count">
              <UsageCard billing={billing} />
            </Disclosure>
            <Disclosure
              bare
              summary="Monthly sheet budget"
              hint={billing.budget.sheets ? `${billing.budget.sheets} sheets` : "Not set"}
            >
              <BudgetCard key={billing.budget.alertId ?? "none"} billing={billing} />
            </Disclosure>
            <Disclosure bare summary="Stripe events" hint={`${billing.events.length} recent, live`}>
              <Card>
                <CardHeader
                  title="Stripe events"
                  description="What Stripe told us about this customer, newest first. Refreshes every few seconds."
                  actions={<span className="inline-flex items-center gap-1.5 text-[12px] text-muted"><span className="size-1.5 animate-pulse rounded-full bg-ok" aria-hidden />Live</span>}
                />
                <EventsFeed events={billing.events} max={15} />
              </Card>
            </Disclosure>
          </div>
        </div>
      )}
    </>
  );
}
