"use client";
import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, MapPin } from "lucide-react";
import type { JobDetailView } from "@/lib/types";
import { useJob } from "@/lib/client/hooks";
import { dateTime, money, plural, boardWord } from "@/lib/client/format";
import { missingWork, newRepairCtx, REPAIR_STEPS, runRepair } from "@/lib/client/pipeline";
import { useAnyRunActive, useStepRun } from "@/lib/client/use-step-run";
import { revalidate } from "@/lib/client/use-get";
import { Button } from "@/components/ui/button";
import { Card, Stat } from "@/components/ui/card";
import { Countdown } from "@/components/ui/countdown";
import { ErrorState, Notice, Skeleton } from "@/components/ui/states";
import { ProgressSteps } from "@/components/ui/steps";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { JobStatusChip, RushChip } from "@/components/status";
import { SheetIndexReview } from "./sheet-index";
import { SheetsTab } from "./sheets-tab";
import { AddendaTab } from "./addenda-tab";
import { BillTab, jobBill, jobBillTotal } from "./bill-tab";

type TabKey = "sheets" | "addenda" | "bill";

function RepairPanel({ job }: { job: JobDetailView }) {
  const run = useStepRun();
  const otherRun = useAnyRunActive();
  const missing = missingWork(job);
  if (run.phase === "idle" && (!missing.any || otherRun || job.sets.some((s) => s.status === "processing"))) return null;
  if (run.phase === "done") return null;
  return (
    <Card className="mb-6">
      <div className="px-6 py-5">
        {run.phase === "idle" ? (
          <Notice
            tone="warn"
            title="Some work on this job did not finish"
            action={
              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  void run.start(REPAIR_STEPS, async (t) => {
                    try {
                      await runRepair(newRepairCtx(job.id), t);
                    } finally {
                      await revalidate(`/api/jobs/${job.id}`);
                    }
                  })
                }
              >
                Finish processing
              </Button>
            }
          >
            {[
              missing.needsRender.length ? `${plural(missing.needsRender.length, "sheet")} without a drawing` : null,
              missing.needsCompare.length ? `${plural(missing.needsCompare.length, "replaced sheet")} not compared yet` : null,
            ]
              .filter(Boolean)
              .join(", ")}
            . This happens when the tab closes mid-way. The PDFs are stored, so it can finish from here.
          </Notice>
        ) : (
          <>
            <ProgressSteps steps={run.steps} />
            {run.phase === "failed" ? (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Notice tone="bad" className="flex-1">
                  {run.error}
                </Notice>
                <Button variant="primary" onClick={() => void run.retry().then(() => revalidate(`/api/jobs/${job.id}`))}>
                  Try again
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </Card>
  );
}

function Header({ job }: { job: JobDetailView }) {
  const relevant = job.sheetCounts.relevant;
  return (
    <div className="mb-6">
      <Link href="/app" className="mb-3 inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink">
        <ArrowLeft className="size-3.5" aria-hidden /> Jobs
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[24px] leading-[1.15] font-semibold tracking-[-0.025em] text-ink md:text-[30px]">{job.name}</h1>
            <JobStatusChip status={job.status} />
            {job.rush ? <RushChip /> : null}
          </div>
          <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted">
            {job.location ? (
              <span className="inline-flex items-center gap-1">
                <MapPin className="size-3.5" aria-hidden />
                {job.location}
              </span>
            ) : null}
            <span>
              Bid due {dateTime(job.bidDueAt)} <Countdown at={job.bidDueAt} className="ml-1" />
            </span>
          </p>
        </div>
      </div>
      <Card className="mt-6 grid grid-cols-2 gap-px overflow-hidden bg-line md:grid-cols-4">
        <div className="bg-surface px-5 py-4">
          <Stat label={`Sheets for ${boardWord()} and paint`} value={`${relevant} / ${job.sheetCounts.total}`} hint="The rest cost nothing" />
        </div>
        <div className="bg-surface px-5 py-4">
          <Stat label="Delivered" value={`${job.sheetCounts.delivered} / ${relevant}`} hint="Billed on delivery" />
        </div>
        <div className="bg-surface px-5 py-4">
          <Stat label="Replaced by addenda" value={String(job.sheetCounts.revised)} hint={plural(job.sets.filter((s) => s.kind === "addendum").length, "addendum", "addenda")} />
        </div>
        <div className="bg-ink px-5 py-4">
          <Stat
            inverse
            label="Billed on this job"
            value={money(jobBillTotal(job))}
            hint={
              jobBill(job).pendingCents
                ? `${money(jobBill(job).pendingCents)} more when the desk approves`
                : job.estimateCents != null
                  ? `Estimate was ${money(job.estimateCents)}`
                  : undefined
            }
          />
        </div>
      </Card>
    </div>
  );
}

/** One line that says what happens next on this job, so nobody has to read the whole page to know. */
function NextStep({ job, isDraft, onOpen }: { job: JobDetailView; isDraft: boolean; onOpen: (tab: TabKey) => void }) {
  const work = job.sheets.filter((s) => s.tradeRelevant && s.kind !== "narrative" && s.status !== "excluded" && s.status !== "unchanged");
  const working = work.filter((s) => s.status === "queued" || s.status === "in_progress").length;
  const review = work.filter((s) => s.status === "review").length;
  const done = work.filter((s) => s.status === "delivered" || s.status === "credited").length;
  let title: string;
  let detail: string;
  let action: { label: string; tab: TabKey } | null = null;
  if (isDraft) {
    title = "Check the sheet list and submit";
    detail = "Only sheets that matter for your trade are priced. Nothing is charged until our desk approves a sheet.";
  } else if (working > 0) {
    title = `Claude is taking off ${plural(working, "sheet", "sheets")}`;
    detail = "This usually takes under a minute per sheet. Each one then goes to our estimating desk for review.";
    action = { label: "Watch progress", tab: "sheets" };
  } else if (review > 0) {
    title = `${plural(review, "sheet is", "sheets are")} with our estimating desk`;
    detail = "An estimator proofreads each takeoff. You are billed for a sheet only when they approve it.";
    action = { label: "See sheets", tab: "sheets" };
  } else if (work.length > 0 && done === work.length) {
    title = "All sheets delivered";
    detail = "Got an addendum from the architect? Upload it and pay only for the sheets it replaces.";
    action = { label: "Add an addendum", tab: "addenda" };
  } else {
    return null;
  }
  return (
    <Card className="mt-4 flex flex-wrap items-center justify-between gap-4 border-accent-line bg-accent-soft/60 px-5 py-4">
      <div className="flex min-w-0 items-start gap-3">
        <span aria-hidden className="relative mt-1.5 flex size-2.5 shrink-0">
          <span className="absolute inset-0 animate-ping rounded-full bg-accent/40 motion-reduce:hidden" />
          <span className="relative size-2.5 rounded-full bg-accent" />
        </span>
        <div className="min-w-0">
        <div className="text-[15px] font-semibold tracking-tight text-ink">{title}</div>
        <div className="mt-0.5 text-[13px] text-muted">{detail}</div>
        </div>
      </div>
      {action ? (
        <Button variant="primary" size="sm" onClick={() => onOpen(action.tab)}>
          {action.label}
        </Button>
      ) : null}
    </Card>
  );
}

export function JobDetail() {
  const params = useParams<{ id: string }>();
  const id = params?.id ?? null;
  const { job, loading, error, refresh } = useJob(id, 8000);
  // Faster while Claude works on a sheet, so progress moves within seconds.
  const aiBusy = !!job?.sheets.some((s) => (s.status === "queued" || s.status === "in_progress") && s.dueAt && (s.ai?.status === "running" || s.ai?.status === "waiting"));
  useJob(aiBusy ? id : null, 4000);
  const [tab, setTab] = useState<TabKey>("sheets");

  if (loading && !job)
    return (
      <div className="space-y-4">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-7 w-80" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  if (!job)
    return (
      <Card>
        <ErrorState
          title={error?.status === 404 ? "This job was not found" : "The job did not load"}
          message={error?.message}
          onRetry={() => void refresh()}
        />
      </Card>
    );

  const isDraft = ["draft", "estimating"].includes(job.status) && job.sets.some((s) => s.kind === "base");
  const addenda = job.sets.filter((s) => s.kind === "addendum").length;

  return (
    <>
      <Header job={job} />
      <NextStep job={job} isDraft={isDraft} onOpen={setTab} />
      <div className="h-6" />
      <RepairPanel job={job} />
      {isDraft ? (
        <div className="mb-8">
          <SheetIndexReview job={job} onSubmitted={() => void refresh()} />
        </div>
      ) : null}
      <Tabs<TabKey>
        idPrefix="job"
        value={tab}
        onChange={setTab}
        className="mb-5"
        items={[
          { key: "sheets", label: "Sheets", count: job.sheets.filter((s) => s.kind !== "narrative").length },
          { key: "addenda", label: "Addenda", count: addenda },
          { key: "bill", label: "Bill", count: job.billLines.length },
        ]}
      />
      <TabPanel idPrefix="job" value="sheets" active={tab}>
        <SheetsTab job={job} />
      </TabPanel>
      <TabPanel idPrefix="job" value="addenda" active={tab}>
        <AddendaTab job={job} />
      </TabPanel>
      <TabPanel idPrefix="job" value="bill" active={tab}>
        <BillTab job={job} />
      </TabPanel>
    </>
  );
}
