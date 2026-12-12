"use client";
import { useMemo, useState } from "react";
import { Check, Minus } from "lucide-react";
import type { JobDetailView, SheetView } from "@/lib/types";
import { ApiError, errorMessage, patchSheet, startPackCheckout, submitJob } from "@/lib/client/api";
import { revalidate, revalidatePrefix } from "@/lib/client/use-get";
import { useBilling } from "@/lib/client/hooks";
import { disciplineLabel, getDisplayCurrency, money, plural, displayRates, boardWord } from "@/lib/client/format";
import { PACK_SHEETS, unitPriceCents } from "@/lib/domain/pricing";
import { cn } from "@/lib/client/cn";
import { Card, CardHeader, Disclosure } from "@/components/ui/card";
import { Table, TD, TH, THead, TR } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/states";
import { Chip } from "@/components/ui/chip";

/** Price of each trade-relevant sheet in order, given first takeoffs already used this month (graduated tiers). */
export function priceSheets(sheets: SheetView[], usedThisPeriod: number, rush: boolean) {
  const prices = new Map<string, { cents: number; rushCents: number }>();
  let i = 0;
  for (const s of sheets) {
    if (!s.tradeRelevant || s.kind === "narrative") continue;
    prices.set(s.id, { cents: unitPriceCents("sheets_taken_off", usedThisPeriod + i, getDisplayCurrency()), rushCents: rush ? displayRates().rushCents : 0 });
    i += 1;
  }
  return prices;
}

export function baseSheets(job: JobDetailView) {
  return job.sheets.filter((s) => s.setKind === "base").sort((a, b) => a.pageIndex - b.pageIndex);
}

export function SheetIndexTable({
  sheets,
  prices,
  caption,
  onToggle,
  toggling,
}: {
  sheets: SheetView[];
  prices: Map<string, { cents: number; rushCents: number }>;
  caption?: string;
  /** When set, the customer can include or skip a sheet before submitting. */
  onToggle?: (sheet: SheetView) => void;
  toggling?: string | null;
}) {
  return (
    <Table>
      {caption ? <caption className="sr-only">{caption}</caption> : null}
      <THead>
        <tr>
          <TH>Sheet</TH>
          <TH>Title</TH>
          <TH>Rev</TH>
          <TH>Discipline</TH>
          <TH>{boardWord().replace(/^./, (c) => c.toUpperCase())} or paint</TH>
          <TH className="text-right">Price</TH>
        </tr>
      </THead>
      <tbody>
        {sheets.map((s) => {
          const p = prices.get(s.id);
          return (
            <TR key={s.id}>
              <TD className="font-mono font-medium whitespace-nowrap">{s.sheetNumber ?? `Page ${s.pageIndex + 1}`}</TD>
              <TD className="min-w-[220px]">
                <span className="line-clamp-2 font-medium text-ink">{s.title ?? <span className="text-muted">No title found</span>}</span>
                <span className={cn("mt-0.5 block text-[12.5px] leading-snug", s.tradeRelevant ? "text-ink-2" : "text-muted")}>
                  {s.relevanceReason ?? (s.tradeRelevant ? `Has ${boardWord()} or paint scope.` : `No ${boardWord()} or paint scope.`)}
                </span>
              </TD>
              <TD className="font-mono tabular">{s.revision || "0"}</TD>
              <TD className="whitespace-nowrap text-ink-2">{disciplineLabel(s.discipline)}</TD>
              <TD className="whitespace-nowrap">
                <div className="flex items-center gap-2">
                  {s.tradeRelevant ? (
                    <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-ok text-white" aria-hidden>
                      <Check className="size-3" strokeWidth={3} />
                    </span>
                  ) : (
                    <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-sunken text-muted ring-1 ring-line" aria-hidden>
                      <Minus className="size-3" strokeWidth={3} />
                    </span>
                  )}
                  <span className={cn("w-7 text-[13px]", s.tradeRelevant ? "font-medium text-ink" : "text-muted")}>{s.tradeRelevant ? "Yes" : "No"}</span>
                  {onToggle ? (
                    <Button
                      size="xs"
                      variant={s.tradeRelevant ? "ghost" : "secondary"}
                      className="shrink-0"
                      loading={toggling === s.id}
                      disabled={!!toggling}
                      onClick={() => onToggle(s)}
                      aria-label={s.tradeRelevant ? `Skip ${s.sheetNumber ?? `page ${s.pageIndex + 1}`}` : `Take off ${s.sheetNumber ?? `page ${s.pageIndex + 1}`}`}
                    >
                      {s.tradeRelevant ? "Skip" : "Take off"}
                    </Button>
                  ) : null}
                </div>
              </TD>
              <TD className="text-right font-mono whitespace-nowrap tabular">
                {p ? (
                  <>
                    {money(p.cents)}
                    {p.rushCents ? <div className="text-[12px] text-warn">+{money(p.rushCents)} rush</div> : null}
                  </>
                ) : (
                  <span className="text-ok">{money(0)}</span>
                )}
              </TD>
            </TR>
          );
        })}
      </tbody>
    </Table>
  );
}

/** Sheet index, instant estimate and the submit button with the prepaid-credit check. */
export function SheetIndexReview({ job, onSubmitted }: { job: JobDetailView; onSubmitted?: () => void }) {
  const { billing } = useBilling();
  const serverUsed = (job as JobDetailView & { usedThisPeriod?: number }).usedThisPeriod;
  const used = typeof serverUsed === "number" ? serverUsed : billing?.usage.find((u) => u.meter === "sheets_taken_off")?.quantity ?? 0;
  const sheets = useMemo(() => baseSheets(job), [job]);
  const prices = useMemo(() => priceSheets(sheets, used, job.rush), [sheets, used, job.rush]);
  const relevant = sheets.filter((s) => prices.has(s.id));
  const takeoffCents = relevant.reduce((n, s) => n + (prices.get(s.id)?.cents ?? 0), 0);
  const rushCents = relevant.reduce((n, s) => n + (prices.get(s.id)?.rushCents ?? 0), 0);
  const total = takeoffCents + rushCents;
  const byPrice = new Map<number, number>();
  for (const s of relevant) {
    const c = prices.get(s.id)!.cents;
    byPrice.set(c, (byPrice.get(c) ?? 0) + 1);
  }
  const available = billing?.credits.availableCents ?? null;
  const prepaid = (billing?.tier ?? "prepaid") === "prepaid";
  const short = prepaid && available != null && total > available;

  const [busy, setBusy] = useState<"submit" | "pack" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shortfall, setShortfall] = useState<{
    needCents: number;
    haveCents: number | null;
    availableCents: number | null;
    unbilledCents: number | null;
    atDeskCents: number | null;
  } | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);

  async function toggle(sheet: SheetView) {
    setToggling(sheet.id);
    setError(null);
    try {
      await patchSheet(sheet.id, { tradeRelevant: !sheet.tradeRelevant });
      await revalidate(`/api/jobs/${job.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setToggling(null);
    }
  }

  async function submit() {
    setBusy("submit");
    setError(null);
    setShortfall(null);
    try {
      await submitJob(job.id);
      // Billing answers slowly (it asks Stripe); do not hold the customer on this page for it.
      void revalidate("/api/billing");
      void revalidatePrefix("/api/desk");
      await revalidatePrefix("/api/jobs");
      onSubmitted?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 402) {
        const body = e.body ?? {};
        const num = (k: string) => (typeof body[k] === "number" ? (body[k] as number) : null);
        setShortfall({
          needCents: num("needCents") ?? total,
          haveCents: num("haveCents") ?? available,
          availableCents: num("availableCents"),
          unbilledCents: num("unbilledCents"),
          atDeskCents: num("atDeskCents"),
        });
        void revalidate("/api/billing");
      } else setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function buyPack() {
    setBusy("pack");
    try {
      const { url } = await startPackCheckout(1);
      window.location.assign(url);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  }

  const submitted = !["draft", "estimating"].includes(job.status);
  const notBilled = sheets.length - relevant.length;
  const baseSet = job.sets.find((x) => x.kind === "base") as (JobDetailView["sets"][number] & { indexSource?: string | null }) | undefined;
  const readByRules = baseSet?.indexSource === "fallback";

  const summary = relevant.length
    ? `${plural(sheets.length, "sheet")} read from the title blocks. ${plural(relevant.length, "sheet")} with ${boardWord()} or paint work ${relevant.length === 1 ? "is" : "are"} priced${notBilled ? `; ${notBilled} cost nothing` : ""}.`
    : `${plural(sheets.length, "sheet")} read from the title blocks. None has ${boardWord()} or paint work.`;

  return (
    <Card className="max-w-5xl">
      <CardHeader
        title={submitted ? "Sheets and price" : "Check the sheet list and price"}
        description={summary}
        actions={
          <div className="text-right">
            <div className="text-[12px] text-muted">Estimate</div>
            <div className="font-mono text-[20px] font-semibold tracking-tight text-ink tabular">{money(total)}</div>
          </div>
        }
      />
      {readByRules ? (
        <div className="border-b border-line px-5 py-3">
          <Notice tone="warn" title="Read by rules; AI unavailable right now">
            Sheet numbers, titles and the {boardWord()} or paint call come from the title block text and sheet-number rules. Check the Yes and
            No column before you submit.
          </Notice>
        </div>
      ) : null}

      <div className="border-b border-line px-5 py-3">
        <Disclosure
          inline
          defaultOpen={readByRules}
          summary={`See all ${plural(sheets.length, "sheet")}`}
          hint={submitted ? undefined : "skip a sheet or add one we left out"}
        >
          <div className="-mx-5 mt-3 border-t border-line">
            <SheetIndexTable sheets={sheets} prices={prices} caption="Sheets in the plan set" onToggle={submitted ? undefined : toggle} toggling={toggling} />
            {!submitted ? (
              <p className="border-t border-line px-5 pt-3 text-[12px] text-muted">
                The {boardWord()} and paint column is our first read of each title block. The estimate updates when you skip or add a sheet.
              </p>
            ) : null}
          </div>
        </Disclosure>
      </div>

      <div className="grid gap-6 px-5 py-4 md:grid-cols-2">
        <div className="space-y-2 text-[13px]">
          {[...byPrice.entries()].map(([cents, n]) => (
            <div key={cents} className="flex justify-between gap-3">
              <span className="text-ink-2">
                {n} × first takeoff at {money(cents)}
              </span>
              <span className="font-mono tabular">{money(n * cents)}</span>
            </div>
          ))}
          {job.rush ? (
            <div className="flex justify-between gap-3">
              <span className="text-ink-2">
                {relevant.length} × rush at {money(displayRates().rushCents)}
              </span>
              <span className="font-mono tabular">{money(rushCents)}</span>
            </div>
          ) : null}
          {notBilled ? (
            <div className="flex justify-between gap-3 text-muted">
              <span>{plural(notBilled, "sheet")} outside {boardWord()} and paint</span>
              <span className="font-mono tabular">{money(0)}</span>
            </div>
          ) : null}
          <div className="flex justify-between gap-3 border-t border-line pt-2 text-[14px] font-semibold text-ink">
            <span>Total</span>
            <span className="font-mono tabular">{money(total)}</span>
          </div>
          <p className="text-[12px] text-muted">
            Nothing is billed until a sheet is delivered.{used > 0 ? ` Priced after ${used} first takeoffs already used this month.` : ""}
          </p>
        </div>

        <div className="space-y-3">
          <div className="flex justify-between text-[13px]">
            <span className="text-ink-2">Prepaid sheet credits</span>
            <span className="font-mono tabular">{available == null ? "–" : money(available)}</span>
          </div>
          {!prepaid ? (
            <p className="text-[12px] text-muted">Trusted account: billed after delivery, spending cap {money(billing?.thresholdCapCents ?? null)}.</p>
          ) : short ? (
            <p className="text-[12px] text-warn">This job needs more than your credits. Buy a pack or remove rush.</p>
          ) : null}
          {submitted ? (
            <Chip tone="ok" dot>
              Submitted for takeoff
            </Chip>
          ) : (
            <Button variant="primary" size="lg" className="w-full" onClick={submit} loading={busy === "submit"} disabled={busy !== null || relevant.length === 0}>
              Submit {plural(relevant.length, "sheet")} for takeoff
            </Button>
          )}
          {relevant.length === 0 && !submitted ? (
            <p className="text-[12px] text-muted">No sheet in this set has {boardWord()} or paint scope, so there is nothing to take off.</p>
          ) : null}
          {error ? <Notice tone="bad">{error}</Notice> : null}
          {shortfall ? (
            <div>
              <Notice tone="warn" title="Not enough prepaid sheet credits">
                You have {money(shortfall.haveCents ?? 0)} of prepaid sheet credits; this job needs {money(shortfall.needCents)}.
                {shortfall.availableCents != null ? (
                  <span className="mt-1.5 block text-[12px] text-ink-2">
                    Stripe shows {money(shortfall.availableCents)} in credit grants
                    {shortfall.unbilledCents ? <>, {money(shortfall.unbilledCents)} already used this month and not yet invoiced</> : null}
                    {shortfall.atDeskCents ? <>, {money(shortfall.atDeskCents)} held for sheets already at the desk</> : null}.
                  </span>
                ) : null}
              </Notice>
              <Button className="mt-3 w-full" variant="primary" onClick={buyPack} loading={busy === "pack"} disabled={busy !== null}>
                Buy a {PACK_SHEETS}-sheet pack for {money(displayRates().packCents)}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
