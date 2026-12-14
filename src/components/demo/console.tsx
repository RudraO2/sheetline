"use client";
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { CalendarClock, ExternalLink, FastForward, RotateCcw, Timer } from "lucide-react";
import type { BillingView } from "@/lib/types";
import { closeMonthNow, errorMessage, expireJob, resetSandbox, type CloseMonthResult } from "@/lib/client/api";
import { useBilling, useDemoClock, useJobs, useNow, useWorkspace } from "@/lib/client/hooks";
import { revalidatePrefix } from "@/lib/client/use-get";
import { noteClockNow } from "@/lib/client/clock";
import { dateTime, meterLabel, money, period, plural, shortId } from "@/lib/client/format";
import { stripeLinks } from "@/lib/client/stripe-links";
import { cn } from "@/lib/client/cn";
import type { StepState } from "@/lib/client/steps";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader, PageHeader, Stat } from "@/components/ui/card";
import { inputClass } from "@/components/ui/field";
import { ErrorState, Notice, Skeleton } from "@/components/ui/states";
import { ProgressSteps } from "@/components/ui/steps";
import { EventsFeed } from "@/components/events-feed";
import { InvoiceStatusChip, TierChip } from "@/components/status";

type Run =
  | { phase: "idle" }
  | { phase: "running"; startedAt: number; periodEnd: string | null; seen: Set<string> }
  | { phase: "done"; result: CloseMonthResult }
  | { phase: "failed"; error: string; startedAt: number };

const has = (events: BillingView["events"], seen: Set<string>, ...types: string[]) =>
  events.some((e) => !seen.has(e.id) && types.some((t) => e.type === t || e.type.startsWith(t)));

function ExtLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
      {children}
      <ExternalLink className="size-3" aria-hidden />
    </a>
  );
}

function ClockCard() {
  const { demo, loading, error, refresh } = useDemoClock(10_000);
  if (loading && !demo)
    return (
      <Card className="p-5">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="mt-3 h-7 w-64" />
      </Card>
    );
  if (!demo)
    return (
      <Card>
        <ErrorState title="The sandbox clock did not load" message={error?.message} onRetry={() => void refresh()} />
      </Card>
    );
  const st = demo.clock?.status ?? "none";
  return (
    <section className="overflow-hidden rounded-2xl bg-ink text-white shadow-card">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 px-6 py-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-tight">Sandbox clock</h2>
          <p className="mt-0.5 text-[13px] text-white/55">
            This customer lives on its own Stripe test clock. Due times, late credits and the billing month all run on it.
          </p>
        </div>
        {demo.clock ? (
          <span
            className={`inline-flex h-[22px] items-center gap-1.5 rounded-full border px-2 text-[12px] font-medium ${
              st === "ready" ? "border-[#7ddba8]/30 bg-[#7ddba8]/10 text-[#7ddba8]" : st === "advancing" ? "border-[#8ea4ff]/30 bg-[#8ea4ff]/10 text-[#8ea4ff]" : "border-[#f6a59c]/30 bg-[#f6a59c]/10 text-[#f6a59c]"
            }`}
          >
            <span aria-hidden className={`size-1.5 rounded-full bg-current ${st === "advancing" ? "animate-pulse" : ""}`} />
            {st === "ready" ? "Ready" : st === "advancing" ? "Moving" : st}
          </span>
        ) : (
          <span className="inline-flex h-[22px] items-center rounded-full border border-[#f3d6a2]/30 bg-[#f3d6a2]/10 px-2 text-[12px] font-medium text-[#f3d6a2]">
            No test clock
          </span>
        )}
      </header>
      <div className="grid grid-cols-1 gap-5 px-6 py-5 sm:grid-cols-3">
        <Stat inverse label="Time on the clock" value={<span className="text-[18px]">{dateTime(demo.clock?.frozenTime ?? demo.clockNow)}</span>} hint="Frozen until it is moved" />
        <Stat
          inverse
          label="Billing month"
          value={<span className="text-[18px]">{demo.period ? period(demo.period.start, demo.period.end) : "–"}</span>}
          hint={demo.subscription ? `Subscription ${demo.subscription.status}` : "No subscription yet"}
        />
        <Stat
          inverse
          label="Last invoice"
          value={<span className="text-[18px]">{demo.lastInvoice ? money(demo.lastInvoice.totalCents) : "None yet"}</span>}
          hint={
            demo.lastInvoice ? (
              <span className="inline-flex items-center gap-1.5">
                {demo.lastInvoice.number ?? shortId(demo.lastInvoice.id)} <InvoiceStatusChip status={demo.lastInvoice.status ?? "draft"} />
              </span>
            ) : (
              "Closing the month creates one"
            )
          }
        />
      </div>
    </section>
  );
}

function liveSteps(run: Run, demo: ReturnType<typeof useDemoClock>["demo"], events: BillingView["events"]): StepState[] {
  const end = run.phase === "running" ? run.periodEnd : null;
  const seen = run.phase === "running" ? run.seen : new Set<string>();
  const frozen = demo?.clock?.frozenTime ? Date.parse(demo.clock.frozenTime) : null;
  const moving = demo?.clock?.status === "advancing";
  const moved = !!(end && frozen && frozen >= Date.parse(end)) && !moving;
  const invoiced = has(events, seen, "invoice.created", "invoice.finalized");
  const paid = has(events, seen, "invoice.paid", "invoice.payment_succeeded");
  const failed = has(events, seen, "invoice.payment_failed");
  const s = (id: string, label: string, status: StepState["status"], detail?: string): StepState => ({ id, label, status, detail });
  return [
    s("usage", "Check that Stripe counted every delivered sheet", moving || moved || invoiced ? "done" : "active", "Meter events are processed in the background; the clock waits for them."),
    s("clock", `Move the test clock past ${end ? dateTime(end) : "the end of the month"}`, moved || invoiced ? "done" : moving ? "active" : "pending", demo?.clock?.frozenTime ? `Clock reads ${dateTime(demo.clock.frozenTime)}` : undefined),
    s("invoice", "Stripe creates the invoice and applies prepaid sheet credits", invoiced ? "done" : moved ? "active" : "pending"),
    s("charge", "Charge the saved card", failed ? "error" : paid ? "done" : invoiced ? "active" : "pending", failed ? "Stripe reported a failed payment." : undefined),
    s("sync", "Update the app from Stripe", "pending"),
  ];
}

function InvoiceResult({ result }: { result: CloseMonthResult }) {
  const inv = result.invoice;
  return (
    <div className="space-y-4">
      {inv ? (
        <div className="rounded-lg border border-line">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
            <div>
              <p className="text-[14px] font-semibold text-ink">
                Invoice {inv.number ?? shortId(inv.id)} <span className="font-normal text-muted">for {period(inv.periodStart, inv.periodEnd)}</span>
              </p>
              <p className="text-[12px] text-muted">{inv.paidAt ? `Paid ${dateTime(inv.paidAt)} on the sandbox clock` : inv.finalizedAt ? `Finalized ${dateTime(inv.finalizedAt)}` : "Not finalized yet"}</p>
            </div>
            <InvoiceStatusChip status={inv.status} />
          </div>
          {inv.lines.length ? (
            <table className="w-full text-left text-[13px]">
              <thead className="bg-sunken/60 text-[12px] text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Line</th>
                  <th className="px-4 py-2 text-right font-medium">Qty</th>
                  <th className="px-4 py-2 text-right font-medium">Amount</th>
                  <th className="px-4 py-2 text-right font-medium">Credits</th>
                </tr>
              </thead>
              <tbody>
                {inv.lines.map((l, i) => (
                  <tr key={i} className="border-t border-line">
                    <td className="px-4 py-2 text-ink">{l.meter ? meterLabel(l.meter) : l.description ?? "Line"}</td>
                    <td className="px-4 py-2 text-right font-mono tabular">{l.quantity ?? "–"}</td>
                    <td className="px-4 py-2 text-right font-mono tabular">{money(l.amountCents)}</td>
                    <td className="px-4 py-2 text-right font-mono text-ok tabular">{l.creditsCents ? `-${money(l.creditsCents)}` : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 border-t border-line px-4 py-3 text-[13px] sm:grid-cols-4">
            <div>
              <dt className="text-[12px] text-muted">Usage</dt>
              <dd className="font-mono tabular">{money(inv.subtotalCents)}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-muted">Prepaid sheet credits applied</dt>
              <dd className="font-mono text-ok tabular">-{money(inv.creditsAppliedCents)}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-muted">Total</dt>
              <dd className="font-mono font-semibold tabular">{money(inv.totalCents)}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-muted">Charged to the card</dt>
              <dd className="font-mono tabular">{money(inv.amountPaidCents)}</dd>
            </div>
          </dl>
          <div className="flex flex-wrap gap-3 border-t border-line px-4 py-3 text-[13px]">
            {inv.hostedUrl ? <ExtLink href={inv.hostedUrl}>Hosted invoice page</ExtLink> : null}
            {inv.pdfUrl ? <ExtLink href={inv.pdfUrl}>Invoice PDF</ExtLink> : null}
            <ExtLink href={stripeLinks.invoice(inv.id)}>Open in the Stripe Dashboard</ExtLink>
            <Link href="/app/billing" className="font-medium text-accent hover:underline">
              Billing page as the customer
            </Link>
          </div>
        </div>
      ) : (
        <Notice tone="warn" title="No invoice yet">
          Stripe has not created the month&apos;s invoice yet. It shows on the billing page as soon as it does.
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
        Trust after this month: <TierChip tier={result.trust.tier} />
        <span className="text-muted">
          {plural(result.trust.paidInvoices, "paid invoice")}
          {result.trust.thresholdCapCents ? `, spending cap ${money(result.trust.thresholdCapCents)}` : ""}
        </span>
      </div>
      {result.trust.tier !== "trusted" && inv && inv.status === "paid" && !inv.amountPaidCents ? (
        <p className="text-[12px] text-muted">
          Still Prepaid: free trial credits covered this invoice, and trial credits do not count toward trust. The first invoice paid by card,
          or with credits from a pack, moves this customer to Trusted.
        </p>
      ) : null}
      {result.warnings.length ? (
        <Notice tone="warn" title="Worth knowing">
          <ul className="list-disc space-y-0.5 pl-4">
            {result.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      <details className="rounded-md border border-line px-4 py-2.5 text-[13px]">
        <summary className="cursor-pointer font-medium text-ink">What the server did ({result.seconds} s)</summary>
        <ol className="mt-2 space-y-1.5">
          {result.steps.map((s, i) => (
            <li key={i} className="flex gap-3">
              <span className="w-12 shrink-0 font-mono text-[12px] text-muted tabular">{s.atSeconds.toFixed(1)} s</span>
              <span className="min-w-0">
                <span className="text-ink">{s.step}</span>
                {s.detail ? <span className="block text-[12px] text-muted">{s.detail}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

function CloseMonthCard({ run, setRun, events }: { run: Run; setRun: (r: Run) => void; events: BillingView["events"] }) {
  const { demo, refresh } = useDemoClock(run.phase === "running" ? 3000 : undefined);
  const now = useNow();
  const running = run.phase === "running";
  const startedAt = run.phase === "running" || run.phase === "failed" ? run.startedAt : null;
  const elapsed = startedAt && now ? Math.max(0, Math.round((now - startedAt) / 1000)) : 0;

  async function close() {
    const started = Date.now();
    setRun({ phase: "running", startedAt: started, periodEnd: demo?.period?.end ?? null, seen: new Set(events.map((e) => e.id)) });
    try {
      const result = await closeMonthNow();
      noteClockNow(result.clockNow);
      setRun({ phase: "done", result });
    } catch (e) {
      setRun({ phase: "failed", error: errorMessage(e), startedAt: started });
    } finally {
      await Promise.all([refresh(), revalidatePrefix("/api/billing"), revalidatePrefix("/api/workspace"), revalidatePrefix("/api/jobs"), revalidatePrefix("/api/desk")]);
    }
  }

  const blocked = demo && !demo.canCloseMonth ? demo.reason ?? "The month cannot be closed yet." : null;
  return (
    <Card>
      <CardHeader
        title="Close the month"
        description={
          <>
            Moves the test clock past {demo?.period?.end ? <strong className="font-medium text-ink-2">{dateTime(demo.period.end)}</strong> : "the end of the billing month"}. Stripe then
            builds the invoice from the meter events, applies prepaid sheet credits, charges the saved card and sends{" "}
            <code className="font-mono text-[12px]">invoice.paid</code>. Takes one to two minutes.
          </>
        }
        actions={
          <Button variant="primary" loading={running} disabled={!!blocked || running} onClick={() => void close()} icon={<FastForward className="size-4" aria-hidden />}>
            {running ? "Closing the month" : "Close the month"}
          </Button>
        }
      />
      <CardBody>
        {blocked && run.phase === "idle" ? <Notice tone="info">{blocked}</Notice> : null}
        {run.phase === "idle" && !blocked ? (
          <p className="text-[13px] text-muted">
            Deliver a few sheets at the desk first, so the invoice has usage on it. A late sheet shows its credit on the same invoice.
          </p>
        ) : null}
        {running ? (
          <>
            <p className="mb-3 inline-flex items-center gap-1.5 text-[12px] text-muted">
              <Timer className="size-3.5" aria-hidden /> {elapsed} s. Watch the Stripe events arrive on the right.
            </p>
            <ProgressSteps steps={liveSteps(run, demo, events)} />
          </>
        ) : null}
        {run.phase === "failed" ? (
          <Notice tone="bad" title="Closing the month did not finish" action={<Button size="xs" onClick={() => void close()}>Try again</Button>}>
            {run.error} The clock may still be moving; the panel above shows its time.
          </Notice>
        ) : null}
        {run.phase === "done" ? <InvoiceResult result={run.result} /> : null}
      </CardBody>
    </Card>
  );
}

function LateCard() {
  const { jobs, loading } = useJobs(15_000);
  const atDesk = useMemo(() => (jobs ?? []).filter((j) => j.status === "queued" || j.status === "in_takeoff"), [jobs]);
  const [picked, setPicked] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: true; text: string } | { ok: false; text: string } | null>(null);
  const jobId = picked && atDesk.some((j) => j.id === picked) ? picked : atDesk[0]?.id ?? "";

  async function expire() {
    if (!jobId) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await expireJob(jobId);
      setResult({
        ok: true,
        text: `${plural(r.expiredSheets, "sheet")} of ${r.job.name} now ${r.expiredSheets === 1 ? "has" : "have"} a promised time of ${dateTime(r.dueAt)}, one minute before the sandbox clock. Deliver one at the desk: its charge is credited back automatically.`,
      });
      await Promise.all([revalidatePrefix("/api/jobs"), revalidatePrefix("/api/desk")]);
    } catch (e) {
      setResult({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader title="Make a job late" description="Moves the promised time of a job's sheets still at the desk into the past, so the next delivery is late." />
      <CardBody className="space-y-3">
        {loading && !jobs ? (
          <Skeleton className="h-9 w-full" />
        ) : atDesk.length === 0 ? (
          <p className="text-[13px] text-muted">
            No job has sheets waiting at the desk. Submit a job as the customer first.{" "}
            <Link href="/app/jobs/new" className="font-medium text-accent hover:underline">
              New job
            </Link>
          </p>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-[240px] flex-1">
              <span className="mb-1.5 block text-[13px] font-medium text-ink-2">Job</span>
              <select value={jobId} onChange={(e) => setPicked(e.target.value)} className={inputClass}>
                {atDesk.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.name} ({j.sheetCounts.relevant - j.sheetCounts.delivered} at the desk)
                  </option>
                ))}
              </select>
            </label>
            <Button onClick={() => void expire()} loading={busy} icon={<CalendarClock className="size-4" aria-hidden />}>
              Make it late
            </Button>
          </div>
        )}
        {result ? (
          <Notice
            tone={result.ok ? "ok" : "bad"}
            action={
              result.ok ? (
                <ButtonLink href="/desk" size="xs">
                  Open the desk
                </ButtonLink>
              ) : undefined
            }
          >
            {result.text}
          </Notice>
        ) : null}
      </CardBody>
    </Card>
  );
}

function ResetCard({ onReset }: { onReset: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function reset() {
    setBusy(true);
    setResult(null);
    try {
      const r = await resetSandbox();
      noteClockNow(r.clockNow);
      setResult({
        ok: true,
        text: `Started over as ${r.workspace.companyName}: new Stripe customer on test clock ${r.clock?.id ?? "(none)"}${r.oldClockDeleted ? "; the old clock and its customer were deleted" : ""}. Next, accept the rate card.`,
      });
      setConfirming(false);
      onReset();
      await Promise.all([revalidatePrefix("/api/")]);
    } catch (e) {
      setResult({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="border-bad-line/70">
      <CardHeader
        title="Reset the sandbox"
        description="New Stripe customer on a new test clock, new rate card quote. This workspace's jobs, usage, credits, invoices and event feed are removed."
        actions={
          confirming ? (
            <div className="flex gap-2">
              <Button variant="danger" loading={busy} onClick={() => void reset()} icon={<RotateCcw className="size-4" aria-hidden />}>
                Yes, start over
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
                Keep it
              </Button>
            </div>
          ) : (
            <Button variant="danger" onClick={() => setConfirming(true)} icon={<RotateCcw className="size-4" aria-hidden />}>
              Reset
            </Button>
          )
        }
      />
      {result ? (
        <CardBody>
          <Notice
            tone={result.ok ? "ok" : "bad"}
            action={
              result.ok ? (
                <ButtonLink href="/app/onboarding" size="xs" variant="primary">
                  Accept the rate card
                </ButtonLink>
              ) : undefined
            }
          >
            {result.text}
          </Notice>
        </CardBody>
      ) : null}
    </Card>
  );
}

function MonthCard({ billing }: { billing: BillingView | undefined }) {
  if (!billing) return null;
  return (
    <Card>
      <CardHeader title="This month so far" description="From our usage ledger and Stripe's invoice preview." />
      <CardBody className="grid grid-cols-2 gap-5 lg:grid-cols-4">
        {billing.usage.map((u) => (
          <Stat key={u.meter} label={u.label || meterLabel(u.meter)} value={String(u.quantity)} hint={<code className="font-mono text-[11px]">{u.meter}</code>} />
        ))}
        <Stat label="Invoice preview" value={money(billing.preview?.totalCents ?? 0)} hint={billing.preview ? `after ${money(billing.preview.creditsAppliedCents)} credits` : "No usage yet"} />
      </CardBody>
    </Card>
  );
}

export function DemoConsole() {
  const { workspace } = useWorkspace();
  const [run, setRun] = useState<Run>({ phase: "idle" });
  const { billing, refresh: refreshBilling, validating } = useBilling(run.phase === "running" ? 3000 : 5000);
  const events = billing?.events ?? [];

  const links = workspace
    ? [
        workspace.stripeCustomerId ? { label: "Customer, with its credit grants and test clock", href: stripeLinks.customer(workspace.stripeCustomerId), id: workspace.stripeCustomerId } : null,
        workspace.subscriptionId ? { label: "Subscription with the three metered prices", href: stripeLinks.subscription(workspace.subscriptionId), id: workspace.subscriptionId } : null,
        workspace.stripeCustomerId ? { label: "Invoices for this customer", href: stripeLinks.invoicesOf(workspace.stripeCustomerId), id: null } : null,
        workspace.quote.id ? { label: "Rate card quote", href: stripeLinks.quote(workspace.quote.id), id: workspace.quote.id } : null,
        workspace.stripeTestClockId ? { label: "Test clocks (Simulations)", href: stripeLinks.simulations(), id: workspace.stripeTestClockId } : null,
        { label: "Billing meters", href: stripeLinks.meters(), id: null },
        { label: "All events", href: stripeLinks.events(), id: null },
      ].filter((x): x is { label: string; href: string; id: string | null } => !!x)
    : [];

  return (
    <>
      <PageHeader
        eyebrow="Sandbox tools. Not part of the product."
        title="Demo console"
        description="Runs a month of billing in a couple of minutes: move this customer's Stripe test clock, make a delivery late, watch Stripe's events arrive, or start over."
        actions={
          workspace ? (
            <span className="text-[13px] text-muted">
              {workspace.companyName} <TierChip tier={workspace.tier} />
            </span>
          ) : null
        }
      />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-6">
          <ClockCard />
          <CloseMonthCard run={run} setRun={setRun} events={events} />
          <MonthCard billing={billing} />
          <LateCard />
          <ResetCard onReset={() => setRun({ phase: "idle" })} />
        </div>
        <div className="min-w-0 space-y-6 xl:sticky xl:top-20 xl:self-start">
          <Card>
            <CardHeader
              title="Stripe events"
              description="Webhooks for this customer, newest first. New ones flash as they arrive."
              actions={
                <Button size="xs" variant="ghost" loading={validating} onClick={() => void refreshBilling()}>
                  Refresh
                </Button>
              }
            />
            <div className={cn("max-h-[560px] overflow-y-auto", !billing && "p-5")}>
              {billing ? <EventsFeed events={events} max={40} /> : <Skeleton className="h-24 w-full" />}
            </div>
          </Card>
          <Card>
            <CardHeader title="In the Stripe Dashboard" description="Test-mode objects behind this demo customer." />
            <ul className="divide-y divide-line">
              {links.length ? (
                links.map((l) => (
                  <li key={l.label} className="flex items-center justify-between gap-3 px-5 py-2.5 text-[13px]">
                    <ExtLink href={l.href}>{l.label}</ExtLink>
                    {l.id ? <code className="font-mono text-[11px] text-muted">{shortId(l.id)}</code> : null}
                  </li>
                ))
              ) : (
                <li className="px-5 py-4 text-[13px] text-muted">Start the demo to create the Stripe objects.</li>
              )}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
