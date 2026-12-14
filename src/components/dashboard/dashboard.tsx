"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FileStack, Plus } from "lucide-react";
import { useBilling, useJobs, useWorkspace } from "@/lib/client/hooks";
import { dateTime, money, period, plural } from "@/lib/client/format";
import { setupState } from "@/components/app/setup";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardHeader, PageHeader, Stat } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton, TableSkeleton } from "@/components/ui/states";
import { Table, TD, TH, THead, TR } from "@/components/ui/table";
import { Countdown } from "@/components/ui/countdown";
import { JobStatusChip, RushChip } from "@/components/status";

function ProgressBar({ done, of, className }: { done: number; of: number; className?: string }) {
  return (
    <div className={`h-1 overflow-hidden rounded-full bg-line ${className ?? ""}`} aria-hidden>
      <div className="h-full rounded-full bg-ok transition-[width] duration-500" style={{ width: `${of ? (100 * done) / of : 0}%` }} />
    </div>
  );
}

function SetupChecklist() {
  const { workspace } = useWorkspace();
  const { billing } = useBilling();
  const s = setupState(workspace, billing);
  if (!workspace || s.complete) return null;
  const steps = [
    { done: s.addressDone, label: "add your company and billing address" },
    { done: s.quoteDone, label: "accept the rate card" },
    { done: s.paymentDone, label: "save a card or buy a sheet pack" },
  ];
  const doneCount = steps.filter((st) => st.done).length;
  const next = steps.find((st) => !st.done)!;
  return (
    <Card className="mb-6 overflow-hidden border-accent-line">
      <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-5">
        <div className="min-w-0">
          <p className="text-[15px] font-semibold tracking-tight text-ink">Finish setup before your first job</p>
          <p className="mt-0.5 text-[13px] text-muted">
            {doneCount} of 3 steps done. Next: {next.label}.
          </p>
          <div className="mt-3 flex gap-1.5" aria-hidden>
            {steps.map((st, i) => (
              <span key={i} className={`h-1 w-10 rounded-full ${st.done ? "bg-accent" : "bg-line"}`} />
            ))}
          </div>
        </div>
        <ButtonLink href="/app/onboarding" variant="primary" size="sm">
          Continue setup
        </ButtonLink>
      </div>
    </Card>
  );
}

function Stats() {
  const { billing, loading, error } = useBilling(30_000);
  const { workspace } = useWorkspace();
  if (loading && !billing)
    return (
      <Card className="mb-6 grid grid-cols-2 gap-4 px-6 py-5">
        {[0, 1].map((i) => (
          <div key={i}>
            <Skeleton className="h-3 w-24" />
            <Skeleton className="mt-3 h-6 w-20" />
          </div>
        ))}
      </Card>
    );
  if (!billing)
    return (
      <Card className="mb-6 px-6 py-5 text-[13px] text-muted">
        Billing figures did not load{error ? `: ${error.message}` : "."}
      </Card>
    );
  const taken = billing.usage.find((u) => u.meter === "sheets_taken_off")?.quantity ?? 0;
  const revised = billing.usage.find((u) => u.meter === "sheets_revised")?.quantity ?? 0;
  return (
    <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="rounded-2xl bg-ink px-6 py-5 shadow-card">
        <Stat
          inverse
          label="Bill so far this month"
          value={money(billing.preview?.totalCents ?? 0)}
          hint={`${plural(taken + revised, "sheet")}${billing.period.start ? `, ${period(billing.period.start, billing.period.end)}` : ""}`}
        />
      </div>
      <Card className="flex flex-wrap items-end justify-between gap-3 px-6 py-5">
        <Stat
          label="Prepaid sheet credits"
          value={money(billing.credits.availableCents)}
          hint={
            billing.tier === "trusted"
              ? `Billed after delivery, cap ${money(billing.thresholdCapCents)}`
              : `Used before your card is charged · ${workspace?.paidInvoices ?? 0} paid invoices`
          }
        />
        <ButtonLink href="/app/billing" variant="secondary" size="sm">
          Billing details
        </ButtonLink>
      </Card>
    </div>
  );
}

export function Dashboard() {
  const { jobs, loading, error, refresh } = useJobs(20_000);
  const router = useRouter();
  const { workspace } = useWorkspace();
  const { billing } = useBilling();
  const setup = setupState(workspace, billing);
  return (
    <>
      <PageHeader
        title="Jobs"
        description="Plan sets you sent for takeoff, what each costs, and where the work is."
        actions={
          <ButtonLink href="/app/jobs/new" variant="primary" icon={<Plus className="size-4" aria-hidden />}>
            New job
          </ButtonLink>
        }
      />
      <SetupChecklist />
      {setup.complete ? <Stats /> : null}
      <Card>
        {jobs && jobs.length ? <CardHeader title="All jobs" description={plural(jobs.length, "job")} /> : null}
        {loading && !jobs ? (
          <TableSkeleton rows={3} />
        ) : error && !jobs ? (
          <ErrorState message={error.message} onRetry={() => void refresh()} />
        ) : !jobs || jobs.length === 0 ? (
          <EmptyState
            icon={<FileStack className="size-6" aria-hidden />}
            title="No jobs yet"
            action={
              setup.complete || !workspace ? (
                <ButtonLink href="/app/jobs/new" variant="primary" size="sm">
                  Upload a plan set
                </ButtonLink>
              ) : (
                <ButtonLink href="/app/onboarding" variant="primary" size="sm">
                  Continue setup
                </ButtonLink>
              )
            }
          >
            {setup.complete || !workspace
              ? "Upload a plan set PDF, or use one of the two samples from real public bids. You see the sheet list and the price before anything is billed."
              : "Finish account setup first. Then upload a plan set; you see the sheet list and the price before anything is billed."}
          </EmptyState>
        ) : (
          <>
            <ul className="divide-y divide-line md:hidden">
              {jobs.map((j) => (
                <li key={j.id}>
                  <Link href={`/app/jobs/${j.id}`} className="block px-5 py-4 transition-colors active:bg-sunken/60">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[14px] font-medium text-ink">{j.name}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                          {j.location ?? "No location"}
                          {j.rush ? <RushChip /> : null}
                        </p>
                      </div>
                      <span className="shrink-0 font-mono text-[14px] font-semibold text-ink tabular">{money(j.estimateCents)}</span>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                      <JobStatusChip status={j.status} />
                      <span className="text-[12px] text-ink-2">
                        <span className="font-mono tabular">{j.sheetCounts.delivered}</span> of{" "}
                        <span className="font-mono tabular">{j.sheetCounts.relevant}</span> delivered
                      </span>
                      <Countdown at={j.bidDueAt} />
                    </div>
                    <ProgressBar done={j.sheetCounts.delivered} of={j.sheetCounts.relevant} className="mt-2.5" />
                  </Link>
                </li>
              ))}
            </ul>
            <div className="hidden md:block">
              <Table>
                <THead>
                  <tr>
                    <TH>Job</TH>
                    <TH>Bid due</TH>
                    <TH>Status</TH>
                    <TH>Progress</TH>
                    <TH className="text-right">Estimate</TH>
                  </tr>
                </THead>
                <tbody>
                  {jobs.map((j) => (
                    <TR
                      key={j.id}
                      className="group cursor-pointer hover:bg-sunken/50"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest("a")) return;
                        router.push(`/app/jobs/${j.id}`);
                      }}
                    >
                      <TD>
                        <Link href={`/app/jobs/${j.id}`} className="font-medium text-ink group-hover:text-accent">
                          {j.name}
                        </Link>
                        <div className="flex items-center gap-2 text-[12px] text-muted">
                          {j.location ?? "No location"}
                          {j.rush ? <RushChip /> : null}
                        </div>
                      </TD>
                      <TD>
                        <div className="text-[13px] text-ink-2">{dateTime(j.bidDueAt)}</div>
                        <Countdown at={j.bidDueAt} />
                      </TD>
                      <TD>
                        <JobStatusChip status={j.status} />
                      </TD>
                      <TD>
                        <div className="text-[13px] text-ink-2">
                          <span className="font-mono tabular">{j.sheetCounts.delivered}</span> of{" "}
                          <span className="font-mono tabular">{j.sheetCounts.relevant}</span> delivered
                        </div>
                        <ProgressBar done={j.sheetCounts.delivered} of={j.sheetCounts.relevant} className="my-1 w-28" />
                        <div className="text-[12px] text-muted">
                          {j.sheetCounts.total} in the set{j.sheetCounts.revised ? `, ${j.sheetCounts.revised} revised` : ""}
                        </div>
                      </TD>
                      <TD className="text-right font-mono tabular">{money(j.estimateCents)}</TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            </div>
          </>
        )}
      </Card>
    </>
  );
}
