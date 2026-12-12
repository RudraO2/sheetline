"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, FileStack, Plus } from "lucide-react";
import { useBilling, useJobs, useWorkspace } from "@/lib/client/hooks";
import { dateTime, money, period, plural } from "@/lib/client/format";
import { setupState } from "@/components/app/setup";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardHeader, PageHeader, Stat } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton, TableSkeleton } from "@/components/ui/states";
import { Table, TD, TH, THead, TR } from "@/components/ui/table";
import { Countdown } from "@/components/ui/countdown";
import { JobStatusChip, RushChip } from "@/components/status";
import { cn } from "@/lib/client/cn";

function SetupChecklist() {
  const { workspace } = useWorkspace();
  const { billing } = useBilling();
  const s = setupState(workspace, billing);
  if (!workspace || s.complete) return null;
  const steps = [
    { done: s.addressDone, label: "Company and billing address" },
    { done: s.quoteDone, label: "Accept the rate card" },
    { done: s.paymentDone, label: "Save a card or buy a sheet pack" },
  ];
  return (
    <Card className="mb-6 border-accent-line">
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div>
          <p className="text-[14px] font-semibold text-ink">Finish setup before your first job</p>
          <ol className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5">
            {steps.map((st, i) => (
              <li key={st.label} className="flex items-center gap-2 text-[13px]">
                <span
                  className={cn(
                    "flex size-5 items-center justify-center rounded-full border font-mono text-[11px]",
                    st.done ? "border-ok bg-ok text-white" : "border-line-strong text-muted",
                  )}
                >
                  {st.done ? <Check className="size-3" strokeWidth={3} aria-hidden /> : i + 1}
                </span>
                <span className={st.done ? "text-muted line-through decoration-line-strong" : "text-ink"}>{st.label}</span>
              </li>
            ))}
          </ol>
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
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Card key={i} className="px-5 py-4">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="mt-3 h-6 w-20" />
          </Card>
        ))}
      </div>
    );
  if (!billing)
    return (
      <Card className="mb-6 px-5 py-4 text-[13px] text-muted">
        Billing figures did not load{error ? `: ${error.message}` : "."}
      </Card>
    );
  const taken = billing.usage.find((u) => u.meter === "sheets_taken_off")?.quantity ?? 0;
  const revised = billing.usage.find((u) => u.meter === "sheets_revised")?.quantity ?? 0;
  return (
    <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
      <Card className="px-5 py-4">
        <Stat
          label="Bill so far this month"
          value={money(billing.preview?.totalCents ?? 0)}
          hint={billing.period.start ? period(billing.period.start, billing.period.end) : "No open period yet"}
        />
      </Card>
      <Card className="px-5 py-4">
        <Stat
          label="Prepaid sheet credits"
          value={money(billing.credits.availableCents)}
          hint={billing.credits.grants.length ? plural(billing.credits.grants.length, "grant") : "None yet"}
        />
      </Card>
      <Card className="px-5 py-4">
        <Stat label="Sheets this month" value={String(taken + revised)} hint={`${taken} first takeoffs, ${revised} revised`} />
      </Card>
      <Card className="px-5 py-4">
        <Stat
          label="Billing"
          value={billing.tier === "trusted" ? "Trusted" : "Prepaid"}
          hint={
            billing.tier === "trusted"
              ? `Billed after delivery, cap ${money(billing.thresholdCapCents)}`
              : `${workspace?.paidInvoices ?? 0} paid invoices so far`
          }
        />
      </Card>
    </div>
  );
}

export function Dashboard() {
  const { jobs, loading, error, refresh } = useJobs(20_000);
  const router = useRouter();
  return (
    <>
      <PageHeader
        title="Jobs"
        description="Plan sets you sent for takeoff, what each one costs, and where the work is."
        actions={
          <ButtonLink href="/app/jobs/new" variant="primary" icon={<Plus className="size-4" aria-hidden />}>
            New job
          </ButtonLink>
        }
      />
      <SetupChecklist />
      <Stats />
      <Card>
        <CardHeader title="All jobs" description={jobs ? plural(jobs.length, "job") : undefined} />
        {loading && !jobs ? (
          <TableSkeleton rows={3} />
        ) : error && !jobs ? (
          <ErrorState message={error.message} onRetry={() => void refresh()} />
        ) : !jobs || jobs.length === 0 ? (
          <EmptyState
            icon={<FileStack className="size-6" aria-hidden />}
            title="No jobs yet"
            action={
              <ButtonLink href="/app/jobs/new" variant="primary" size="sm">
                Upload a plan set
              </ButtonLink>
            }
          >
            Upload a plan set PDF, or use a sample from Maine BGS project 3809 or 3843. You see the sheet index and the price before anything is
            billed.
          </EmptyState>
        ) : (
          <Table>
            <THead>
              <tr>
                <TH>Job</TH>
                <TH>Bid due</TH>
                <TH>Status</TH>
                <TH className="text-right">Sheets billed / total</TH>
                <TH className="text-right">Delivered</TH>
                <TH className="text-right">Revised</TH>
                <TH className="text-right">Estimate</TH>
              </tr>
            </THead>
            <tbody>
              {jobs.map((j) => (
                <TR
                  key={j.id}
                  className="cursor-pointer hover:bg-sunken/60"
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest("a")) return;
                    router.push(`/app/jobs/${j.id}`);
                  }}
                >
                  <TD>
                    <Link href={`/app/jobs/${j.id}`} className="font-medium text-ink hover:text-accent">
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
                  <TD className="text-right font-mono tabular">
                    {j.sheetCounts.relevant} / {j.sheetCounts.total}
                  </TD>
                  <TD className="text-right font-mono tabular">{j.sheetCounts.delivered}</TD>
                  <TD className="text-right font-mono tabular">{j.sheetCounts.revised}</TD>
                  <TD className="text-right font-mono tabular">{money(j.estimateCents)}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
