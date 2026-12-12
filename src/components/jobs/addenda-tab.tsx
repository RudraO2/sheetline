"use client";
import { useMemo, useState } from "react";
import { FileDiff, Quote } from "lucide-react";
import type { JobDetailView, SheetView } from "@/lib/types";
import { errorMessage } from "@/lib/client/api";
import { ADDENDUM_STEPS, newAddendumCtx, previousVersion, runAddendum, sampleFile } from "@/lib/client/pipeline";
import { useStepRun } from "@/lib/client/use-step-run";
import { revalidate } from "@/lib/client/use-get";
import { dateOnly, money, moneyShort, plural, sheetLabel, displayRates } from "@/lib/client/format";
import { RECHECK_RULE, changeSkipsTrade } from "@/lib/domain/bill";
import { cn } from "@/lib/client/cn";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Chip, type Tone } from "@/components/ui/chip";
import { EmptyState, Notice, Spinner } from "@/components/ui/states";
import { ProgressSteps } from "@/components/ui/steps";
import { PdfPicker } from "./pdf-picker";
import { SheetCompare } from "./sheet-compare";
import { setTitle } from "./sheets-tab";

const sampleAddenda = (project: string, list: { n: number; pages: number; note: string }[]) =>
  list.map((a) => ({
    ...a,
    url: `/samples/maine-${project}/addendum-${a.n}.pdf`,
    path: `sample:maine-${project}/addendum-${a.n}.pdf`,
    fileName: `maine-bgs-${project}-addendum-${a.n}.pdf`,
  }));

// The real addenda of each sample project, in issue order. 3809 addendum 4 is an excerpt: the narrative page, the four
// reissued architectural sheets and the RFI responses (the civil sheets and spec sections are left out).
const SAMPLE_ADDENDA = {
  "3809": sampleAddenda("3809", [
    { n: 3, pages: 3, note: "specs only, bid date moved" },
    { n: 4, pages: 22, note: "4 reissued sheets" },
  ]),
  "3843": sampleAddenda("3843", [
    { n: 1, pages: 5, note: "2 reissued sheets" },
    { n: 2, pages: 34, note: "3 reissued sheets" },
    { n: 3, pages: 6, note: "specs only" },
  ]),
};

const norm = (n: string | null | undefined) => (n ?? "").replace(/[\s.\-_]/g, "").toUpperCase();

export type RevisedBill = { cents: number | null; label: string; tone: Tone; pending?: boolean };

/** The bill line for one replaced sheet, in the words the customer sees. */
export function revisedBill(s: SheetView): RevisedBill {
  if (!s.tradeRelevant) return { cents: 0, label: `${moneyShort(0)}: not your trade`, tone: "neutral" };
  if (!s.change) return { cents: null, label: "Waiting for the comparison", tone: "accent", pending: true };
  if (s.status === "unchanged" || s.change.visiblyChanged === false)
    return { cents: 0, label: `${moneyShort(0)}: replaced but nothing visibly changed`, tone: "neutral" };
  const cents = s.priceCents ?? displayRates().revisedCents;
  return { cents, label: `${moneyShort(cents)}: re-takeoff`, tone: "ok" };
}

function ReplacedSheet({ job, sheet, quote }: { job: JobDetailView; sheet: SheetView; quote: string | null }) {
  const prev = previousVersion(job, sheet);
  const bill = revisedBill(sheet);
  return (
    <article className="rounded-lg border border-line bg-surface">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <code className="font-mono text-[15px] font-semibold text-ink">{sheet.sheetNumber ?? `Page ${sheet.pageIndex + 1}`}</code>
            <span className="text-[13px] text-ink-2">{sheet.title}</span>
          </div>
          <p className="mt-0.5 text-[12px] text-muted">
            {prev
              ? `Replaces ${sheetLabel(prev.sheet)} from the ${setTitle(prev.set).toLowerCase()}`
              : sheet.kind === "added"
                ? "New sheet added by this addendum"
                : "No earlier version of this sheet in the job"}
            {` · now rev ${sheet.revision || "0"}`}
          </p>
        </div>
        <Chip tone={bill.tone} dot className="h-6 text-[13px]">
          {bill.pending ? <Spinner className="size-3" /> : null}
          {bill.label}
        </Chip>
      </header>
      <div className="grid grid-cols-1 gap-4 p-4 xl:grid-cols-[320px_1fr]">
        <div className="space-y-4 text-[13px]">
          <div>
            <p className="flex items-center gap-1.5 text-[12px] font-medium text-muted">
              <Quote className="size-3.5" aria-hidden /> The architect wrote
            </p>
            {quote ? (
              <blockquote className="mt-1.5 border-l-2 border-accent pl-3 text-[14px] leading-relaxed text-ink">“{quote}”</blockquote>
            ) : (
              <p className="mt-1 text-muted">No sentence in the addendum names this sheet.</p>
            )}
          </div>
          <div>
            <p className="text-[12px] font-medium text-muted">What changed on the drawing</p>
            <p className="mt-1 leading-relaxed text-ink">
              {sheet.change?.summary ??
                (sheet.change
                  ? sheet.change.visiblyChanged
                    ? "The changed regions are outlined on the drawing."
                    : "The pixels of the old and new sheet match: nothing visible moved."
                  : "Comparison not finished yet.")}
            </p>
            {sheet.change ? (
              <p className="mt-1 font-mono text-[12px] text-muted tabular">
                {(sheet.change.ratio * 100).toFixed(sheet.change.ratio < 0.001 ? 3 : 2)}% of the sheet&apos;s pixels differ
              </p>
            ) : null}
          </div>
          <div className="rounded-md border border-line bg-sunken/60 px-3 py-2">
            <p className="text-[12px] font-medium text-muted">Bill line</p>
            <p className="mt-0.5 text-ink">
              {job.name}, {sheetLabel(sheet)}:{" "}
              {bill.pending ? "priced after the comparison" : bill.cents ? `re-takeoff, ${money(bill.cents)}` : bill.label.replace(/^([^:]+): /, "$1, ")}
            </p>
            {!bill.pending && bill.cents && changeSkipsTrade(sheet.change?.summary) ? <p className="mt-1 text-[12px] text-ink-2">{RECHECK_RULE}</p> : null}
          </div>
        </div>
        <div className="min-w-0">
          {sheet.change && sheet.imageUrl ? (
            <SheetCompare
              oldUrl={prev?.sheet.imageUrl ?? null}
              newUrl={sheet.imageUrl}
              change={sheet.change}
              sheetLabel={sheetLabel(sheet)}
              oldLabel={prev ? `Before (rev ${prev.sheet.revision || "0"})` : "Before"}
              newLabel={`After (rev ${sheet.revision || "0"})`}
            />
          ) : (
            <div className="flex aspect-[7/4] items-center justify-center rounded-lg border border-dashed border-line bg-sunken/50 px-6 text-center text-[13px] text-muted">
              {sheet.imageUrl ? "The comparison appears here when it finishes." : "The drawing appears here once it is rendered."}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

function AddendumResult({ job, set }: { job: JobDetailView; set: JobDetailView["sets"][number] }) {
  const n = set.narrative;
  const sheets = job.sheets.filter((s) => s.setId === set.id && (s.kind === "revised" || s.kind === "added"));
  const quoteFor = (s: SheetView) =>
    s.architectQuote ?? n?.replaced.find((r) => norm(r.sheetNumber) === norm(s.sheetNumber))?.quote ?? n?.added.find((r) => norm(r.sheetNumber) === norm(s.sheetNumber))?.quote ?? null;
  const listedMissing = (n?.replaced ?? []).filter((r) => !sheets.some((s) => norm(s.sheetNumber) === norm(r.sheetNumber)));
  const specOnly = !!n?.specOnly || (set.status === "ready" && sheets.length === 0 && (n?.replaced.length ?? 0) === 0);
  const bills = sheets.map(revisedBill);
  const total = bills.reduce((t, b) => t + (b.cents ?? 0), 0);
  const billed = bills.filter((b) => (b.cents ?? 0) > 0).length;
  const pending = bills.some((b) => b.pending);

  return (
    <Card>
      <CardHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {setTitle(set)}
            {set.status === "processing" ? <Chip tone="accent">Processing</Chip> : set.status === "failed" ? <Chip tone="bad">Failed</Chip> : null}
          </span>
        }
        description={[n?.issuedDate ? `Issued ${dateOnly(n.issuedDate) === "–" ? n.issuedDate : dateOnly(n.issuedDate)}` : null, set.fileName, set.pages ? plural(set.pages, "page") : null]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <div className="text-right">
            <p className="text-[12px] text-muted">Bill for this addendum</p>
            <p className="font-mono text-[18px] font-semibold text-ink tabular">{pending ? "…" : money(total)}</p>
            {!pending && billed ? (
              <p className="font-mono text-[12px] text-muted tabular">
                {billed} × {money(displayRates().revisedCents)}
              </p>
            ) : null}
          </div>
        }
      />
      <div className="space-y-4 px-5 py-4">
        {n?.summary ? <p className="max-w-3xl text-[14px] leading-relaxed text-ink-2">{n.summary}</p> : null}
        {specOnly ? (
          <div className="rounded-lg border border-ok-line bg-ok-soft px-4 py-3">
            <p className="text-[15px] font-semibold text-ok">{moneyShort(0)}: this addendum changes specifications only</p>
            <p className="mt-1 text-[13px] text-ink-2">No drawing sheet was replaced, so there is nothing to re-measure.</p>
            {n?.otherChanges?.length ? (
              <ul className="mt-2 space-y-1.5">
                {n.otherChanges.map((c, i) => (
                  <li key={i} className="border-l-2 border-ok pl-3 text-[13px] text-ink">
                    “{c}”
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {sheets.map((s) => (
          <ReplacedSheet key={s.id} job={job} sheet={s} quote={quoteFor(s)} />
        ))}
        {listedMissing.length ? (
          <Notice tone="warn" title="Listed as replaced, but not found in this PDF">
            {listedMissing.map((r) => `${r.sheetNumber}: “${r.quote}”`).join(" · ")}
          </Notice>
        ) : null}
        {n?.deleted?.length ? (
          <div>
            <p className="text-[12px] font-medium text-muted">Deleted sheets</p>
            <ul className="mt-1 space-y-1 text-[13px]">
              {n.deleted.map((d) => (
                <li key={d.sheetNumber}>
                  <code className="font-mono">{d.sheetNumber}</code>: “{d.quote}”
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {!specOnly && n?.otherChanges?.length ? (
          <div>
            <p className="text-[12px] font-medium text-muted">Also in this addendum, not billed</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px] text-ink-2">
              {n.otherChanges.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export function AddendaTab({ job }: { job: JobDetailView }) {
  const run = useStepRun();
  const [file, setFile] = useState<File | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [loading, setLoading] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasBase = job.sets.some((s) => s.kind === "base");
  const addenda = useMemo(() => job.sets.filter((s) => s.kind === "addendum").sort((a, b) => b.seq - a.seq), [job.sets]);
  const usedNames = new Set(job.sets.map((s) => s.fileName));
  const project = job.sets.some((s) => s.kind === "base" && !!s.fileName?.includes("3843")) ? "3843" : "3809";
  const samples = SAMPLE_ADDENDA[project];
  const busy = run.phase === "running" || loading !== null;

  async function process(f: File, samplePath?: string) {
    setError(null);
    setCurrent(f.name);
    const ctx = newAddendumCtx(job.id, f, samplePath);
    await run.start(ADDENDUM_STEPS, async (t) => {
      try {
        await runAddendum(ctx, t);
      } finally {
        await revalidate(`/api/jobs/${job.id}`);
      }
    });
    void revalidate("/api/billing");
  }

  async function sample(n: number) {
    const s = samples.find((x) => x.n === n)!;
    setLoading(n);
    setError(null);
    try {
      const f = await sampleFile(s.url, s.fileName);
      setLoading(null);
      await process(f, s.path);
    } catch (e) {
      setError(errorMessage(e));
      setLoading(null);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Upload an addendum"
          description="We read the architect's list of replaced sheets, compare each one with its previous version, and bill only those."
        />
        <div className="grid grid-cols-1 gap-6 px-5 py-5 lg:grid-cols-2">
          <div className="space-y-3">
            <PdfPicker file={file} onFile={setFile} label="Addendum PDF" hint="The whole addendum as issued: the narrative pages and any reissued sheets." disabled={busy || !hasBase} />
            <Button variant="primary" disabled={!file || busy || !hasBase} onClick={() => file && void process(file).then(() => setFile(null))}>
              Read the addendum
            </Button>
          </div>
          <div>
            <p className="text-[13px] font-medium text-ink">Or use the Maine BGS {project} addenda</p>
            <p className="mt-0.5 text-[13px] text-muted">The real addenda issued for this project, in order.</p>
            <ul className="mt-3 space-y-2">
              {samples.map((s) => {
                const used = usedNames.has(s.fileName);
                return (
                  <li key={s.n} className="flex items-center justify-between gap-3 rounded-md border border-line px-3 py-2">
                    <span className="text-[13px]">
                      <span className="font-medium text-ink">Addendum {s.n}</span>
                      <span className="text-muted">
                        {" "}
                        · {s.pages} pages · {s.note}
                      </span>
                    </span>
                    {used ? (
                      <Chip tone="ok" dot>
                        Added
                      </Chip>
                    ) : (
                      <Button size="sm" onClick={() => void sample(s.n)} loading={loading === s.n} disabled={busy || !hasBase}>
                        Use sample Addendum {s.n}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
        {!hasBase ? <p className="border-t border-line px-5 py-3 text-[13px] text-muted">Upload the base plan set first.</p> : null}
        {error ? (
          <div className="border-t border-line px-5 py-3">
            <Notice tone="bad">{error}</Notice>
          </div>
        ) : null}
        {run.phase !== "idle" ? (
          <div className={cn("border-t border-line px-5 py-5", run.phase === "done" && "bg-sunken/40")}>
            <p className="mb-3 text-[13px] font-medium text-ink">{current}</p>
            <ProgressSteps steps={run.steps} />
            {run.phase === "failed" ? (
              <div className="mt-4 space-y-3">
                <Notice tone="bad" title="A step failed">
                  {run.error} Finished steps are kept: trying again picks up from here.
                </Notice>
                <div className="flex gap-2">
                  <Button variant="primary" onClick={() => void run.retry().then(() => revalidate(`/api/jobs/${job.id}`))}>
                    Try again
                  </Button>
                  <Button variant="ghost" onClick={run.reset}>
                    Dismiss
                  </Button>
                </div>
              </div>
            ) : run.phase === "done" ? (
              <div className="mt-3">
                <Button size="sm" variant="ghost" onClick={run.reset}>
                  Hide progress
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </Card>

      {addenda.length === 0 ? (
        <Card>
          <EmptyState icon={<FileDiff className="size-6" aria-hidden />} title="No addenda yet">
            When the architect issues an addendum, upload it here. Each replaced sheet shows the architect&apos;s words, what moved on the drawing,
            and its bill line.
          </EmptyState>
        </Card>
      ) : (
        addenda.map((set) => <AddendumResult key={set.id} job={job} set={set} />)
      )}
    </div>
  );
}
