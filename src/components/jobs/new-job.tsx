"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Check, FileStack } from "lucide-react";
import { cn } from "@/lib/client/cn";
import { createJob, errorMessage } from "@/lib/client/api";
import { BASE_STEPS, newBaseCtx, runBase, sampleFile, type BaseCtx } from "@/lib/client/pipeline";
import { useStepRun } from "@/lib/client/use-step-run";
import { revalidate, revalidatePrefix } from "@/lib/client/use-get";
import { useBilling, useJob, useWorkspace } from "@/lib/client/hooks";
import { money, displayRates } from "@/lib/client/format";
import { setupState } from "@/components/app/setup";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardHeader, Disclosure, PageHeader } from "@/components/ui/card";
import { Field, Switch, TextField, inputClass } from "@/components/ui/field";
import { ProgressSteps } from "@/components/ui/steps";
import { ErrorState, Notice, Spinner, TableSkeleton } from "@/components/ui/states";
import { PdfPicker } from "./pdf-picker";
import { SheetIndexReview } from "./sheet-index";

const SAMPLES = {
  "3809": {
    url: "/samples/maine-3809/drawings.pdf",
    path: "sample:maine-3809/drawings.pdf",
    fileName: "maine-bgs-3809-drawings.pdf",
    name: "SMCC Health Science Center Renovations (Maine BGS 3809)",
    location: "South Portland, Maine",
  },
  "3843": {
    url: "/samples/maine-3843/drawings.pdf",
    path: "sample:maine-3843/drawings.pdf",
    fileName: "maine-bgs-3843-drawings.pdf",
    name: "Wellness Center Re-Use Renovation (Maine BGS 3843)",
    location: "Augusta, Maine",
  },
} as const;
type SampleKey = keyof typeof SAMPLES;

const pad = (n: number) => String(n).padStart(2, "0");
const dateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const inDays = (n: number) => dateInput(new Date(Date.now() + n * 86_400_000));

const FLOW = ["Choose the drawings", "Check sheets and price", "Submit"] as const;

/** Where the customer is in the three steps of a new job. */
function FlowSteps({ at }: { at: 0 | 1 | 2 }) {
  return (
    <ol className="mb-6 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]" aria-label="Steps">
      {FLOW.map((label, i) => (
        <li key={label} className="flex items-center gap-2" aria-current={i === at ? "step" : undefined}>
          <span
            className={cn(
              "flex size-5 items-center justify-center rounded-full font-mono text-[11px] tabular",
              i < at ? "bg-ok text-white" : i === at ? "bg-accent text-white" : "bg-sunken text-muted ring-1 ring-line",
            )}
          >
            {i < at ? <Check className="size-3" strokeWidth={3} aria-hidden /> : i + 1}
          </span>
          <span className={i === at ? "font-medium text-ink" : "text-muted"}>{label}</span>
          {i < FLOW.length - 1 ? <span className="mx-1 h-px w-6 bg-line-strong" aria-hidden /> : null}
        </li>
      ))}
    </ol>
  );
}

function JobReview({ jobId }: { jobId: string }) {
  const router = useRouter();
  const { job, loading, error, refresh } = useJob(jobId);
  if (loading && !job)
    return (
      <Card>
        <TableSkeleton rows={6} />
      </Card>
    );
  if (!job) return <ErrorState message={error?.message} onRetry={() => void refresh()} />;
  return <SheetIndexReview job={job} onSubmitted={() => router.push(`/app/jobs/${jobId}`)} />;
}

export function NewJob() {
  const router = useRouter();
  const { workspace } = useWorkspace();
  const { billing } = useBilling();
  const setup = setupState(workspace, billing);

  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("14:00");
  const [rush, setRush] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [samplePath, setSamplePath] = useState<string | null>(null);
  const [loadingSample, setLoadingSample] = useState<SampleKey | null>(null);
  const [touched, setTouched] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [ctx, setCtx] = useState<BaseCtx | null>(null);
  const run = useStepRun();

  const errors = {
    name: touched && !name.trim() ? "Give the job a name you will recognise on the bill." : null,
    date: touched && !date ? "Pick the bid due date." : null,
    file: touched && !file ? "Choose a PDF or use the sample set." : null,
  };

  async function loadSample(key: SampleKey) {
    const SAMPLE = SAMPLES[key];
    setLoadingSample(key);
    setFormError(null);
    try {
      const f = await sampleFile(SAMPLE.url, SAMPLE.fileName);
      setFile(f);
      setSamplePath(SAMPLE.path);
      if (!name.trim()) setName(SAMPLE.name);
      if (!location.trim()) setLocation(SAMPLE.location);
      if (!date) setDate(inDays(7));
    } catch (e) {
      setFormError(errorMessage(e));
    } finally {
      setLoadingSample(null);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!name.trim() || !date || !file) return;
    const due = new Date(`${date}T${time || "14:00"}`);
    if (Number.isNaN(due.getTime())) {
      setFormError("The bid due date or time is not valid.");
      return;
    }
    setFormError(null);
    try {
      const { job } = await createJob({ name: name.trim(), location: location.trim() || undefined, bidDueAt: due.toISOString(), rush });
      void revalidatePrefix("/api/jobs");
      const c = newBaseCtx(job.id, file, samplePath ?? undefined);
      setJobId(job.id);
      setCtx(c);
      const ok = await run.start(BASE_STEPS, async (t) => {
        await runBase(c, t);
      });
      if (ok) await revalidate(`/api/jobs/${job.id}`);
    } catch (err) {
      setFormError(errorMessage(err));
    }
  }

  // ---------- After the run: sheet index and estimate ----------
  if (jobId && run.phase === "done")
    return (
      <>
        <PageHeader
          eyebrow="New job"
          title={name}
          description="Check which sheets are priced, then submit. Nothing is billed until a sheet is delivered."
          actions={
            <ButtonLink href={`/app/jobs/${jobId}`} variant="ghost">
              Save and open the job
            </ButtonLink>
          }
        />
        <FlowSteps at={1} />
        {!setup.complete ? (
          <Notice
            tone="warn"
            className="mb-6"
            title="Finish account setup to submit"
            action={
              <ButtonLink href="/app/onboarding" size="sm">
                Account setup
              </ButtonLink>
            }
          >
            Accept the rate card and save a card or buy a pack. Your job is saved as a draft meanwhile.
          </Notice>
        ) : null}
        <JobReview jobId={jobId} />
      </>
    );

  // ---------- Processing ----------
  if (jobId && ctx && run.phase !== "idle")
    return (
      <>
        <PageHeader eyebrow="New job" title={name} description={`Reading ${ctx.file.name} in your browser. Keep this tab open.`} />
        <FlowSteps at={1} />
        <Card className="max-w-2xl">
          <CardHeader
            title="Processing the plan set"
            description="Pages are read and rendered here; only the text and the images go to our servers."
            actions={run.phase === "running" ? <Spinner /> : null}
          />
          <div className="px-5 py-5">
            <ProgressSteps steps={run.steps} />
            {run.phase === "failed" ? (
              <div className="mt-5 space-y-3">
                <Notice tone="bad" title="A step failed">
                  {run.error} Finished steps are kept: trying again picks up from here.
                </Notice>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    onClick={() =>
                      void run.retry().then((ok) => {
                        if (ok) void revalidate(`/api/jobs/${jobId}`);
                      })
                    }
                  >
                    Try again
                  </Button>
                  <Button variant="ghost" onClick={() => router.push(`/app/jobs/${jobId}`)}>
                    Open the job as it is
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </Card>
      </>
    );

  // ---------- Form ----------
  const optionsHint = [location.trim() || null, rush ? "rush" : null].filter(Boolean).join(" · ") || "location, rush";
  return (
    <>
      <PageHeader title="New job" description="Upload the plan set for one bid. You see the sheet list and the price before anything is billed." />
      <FlowSteps at={0} />
      {workspace && !setup.complete ? (
        <Notice
          tone="info"
          className="mb-6 max-w-2xl"
          title="You can read a plan set before setup is finished"
          action={
            <ButtonLink href="/app/onboarding" size="sm">
              Account setup
            </ButtonLink>
          }
        >
          Submitting it for takeoff needs an accepted rate card and prepaid sheet credits.
        </Notice>
      ) : null}
      <form onSubmit={onSubmit} noValidate className="max-w-2xl">
        <Card>
          <div className="space-y-5 px-5 py-5">
            <div>
              <p className="mb-2 text-[14px] font-medium text-ink">Plan set</p>
              <PdfPicker
                file={file}
                onFile={(f) => {
                  setFile(f);
                  setSamplePath(null);
                }}
                disabled={loadingSample !== null}
              />
              {errors.file ? (
                <p className="mt-1.5 text-[12px] text-bad" role="alert">
                  {errors.file}
                </p>
              ) : null}
              {!file ? (
                <div className="mt-3 flex items-start gap-3 rounded-lg border border-line bg-sunken/50 px-4 py-3">
                  <FileStack className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                  <div className="min-w-0 text-[13px]">
                    <p className="text-ink-2">No plan set at hand? Use one from a real public bid.</p>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
                      <Button size="sm" onClick={() => void loadSample("3809")} loading={loadingSample === "3809"} disabled={loadingSample !== null}>
                        Maine BGS 3809: 8 sheets, 2 addenda
                      </Button>
                      <button
                        type="button"
                        className="text-[13px] font-medium text-ink-2 underline underline-offset-2 hover:text-ink disabled:opacity-50"
                        onClick={() => void loadSample("3843")}
                        disabled={loadingSample !== null}
                      >
                        {loadingSample === "3843" ? "Loading..." : "Maine BGS 3843: 6 sheets, 3 addenda"}
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>

            <TextField label="Job name" value={name} onChange={(e) => setName(e.target.value)} error={errors.name} placeholder="e.g. Riverside Clinic fit-out" />
            <Field label="Bid due" error={errors.date} hint="Every sheet gets a promised delivery time before this. Late sheets are credited.">
              <div className="flex flex-wrap gap-2">
                <input
                  type="date"
                  aria-label="Bid due date"
                  className={`${inputClass} w-auto flex-1`}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  aria-invalid={errors.date ? true : undefined}
                />
                <input
                  type="time"
                  aria-label="Bid due time"
                  className={`${inputClass} w-32`}
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              </div>
              <div className="mt-1 flex gap-2">
                <Button size="xs" variant="ghost" onClick={() => setDate(inDays(3))}>
                  In 3 days
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setDate(inDays(7))}>
                  In a week
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setDate(inDays(14))}>
                  In two weeks
                </Button>
              </div>
            </Field>

            <Disclosure inline summary="Options" hint={optionsHint}>
              <div className="mt-3 space-y-4 rounded-lg border border-line px-4 py-4">
                <TextField label="Location" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="City, State" hint="Optional. Shown on the bill lines." />
                <Switch
                  checked={rush}
                  onChange={setRush}
                  label="Rush: 24-hour turnaround"
                  description={`Adds ${money(displayRates().rushCents)} per billed sheet.`}
                />
              </div>
            </Disclosure>
          </div>
          <div className="space-y-3 border-t border-line px-5 py-4">
            {formError ? <Notice tone="bad">{formError}</Notice> : null}
            <Button type="submit" variant="primary" size="lg" className="w-full" disabled={loadingSample !== null}>
              Read the drawings
            </Button>
            <p className="text-center text-[12px] text-muted">Reading the set is free. Takeoff starts only when you submit.</p>
          </div>
        </Card>
      </form>
    </>
  );
}
