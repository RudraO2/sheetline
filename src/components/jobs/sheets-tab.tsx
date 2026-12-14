"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Download, ExternalLink, ImageOff, X } from "lucide-react";
import type { JobDetailView, SheetView } from "@/lib/types";
import { csvName, downloadText, quantitiesCsv } from "@/lib/client/csv";
import { dateTime, disciplineLabel, money, plural, qty, sheetLabel, spanLabel, boardWord } from "@/lib/client/format";
import { cn } from "@/lib/client/cn";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { Countdown } from "@/components/ui/countdown";
import { EmptyState } from "@/components/ui/states";
import { Segmented } from "@/components/ui/tabs";
import { Table, TD, TH, THead, TR } from "@/components/ui/table";
import { SheetStatusChip } from "@/components/status";
import { SheetImage } from "./sheet-image";

type Filter = "all" | "trade" | "excluded";

export function setTitle(set: JobDetailView["sets"][number]) {
  if (set.kind === "base") return "Base set";
  return `Addendum ${set.narrative?.addendumNumber ?? set.seq}`;
}

function QuantityList({ sheet, limit = 3 }: { sheet: SheetView; limit?: number }) {
  if (!sheet.quantities.length) return null;
  const shown = sheet.quantities.slice(0, limit);
  return (
    <ul className="mt-2 space-y-0.5 border-t border-line pt-2">
      {shown.map((q, i) => (
        <li key={i} className="flex justify-between gap-2 text-[12px]">
          <span className="truncate text-ink-2" title={q.item}>
            {q.item}
          </span>
          <span className="shrink-0 font-mono text-ink tabular">
            {qty(q.qty)} {q.unit}
          </span>
        </li>
      ))}
      {sheet.quantities.length > limit ? (
        <li className="text-[12px] text-muted">and {sheet.quantities.length - limit} more</li>
      ) : null}
    </ul>
  );
}

/** Where a submitted sheet is: Claude working, ready for review, or delivered (approved by a person). */
type Step = 0 | 1 | 2;
function stepOf(s: SheetView): Step {
  if (s.status === "delivered" || s.status === "credited") return 2;
  if (s.status === "review") return 1;
  return 0;
}

const ms = (a: string | null | undefined, b: string | null | undefined) => (a && b ? new Date(b).getTime() - new Date(a).getTime() : null);

function stepText(s: SheetView): string {
  const ai = s.ai;
  if (s.status === "delivered" || s.status === "credited") {
    const turn = ms(s.submittedAt, s.deliveredAt);
    return `Approved and delivered ${dateTime(s.deliveredAt)}${turn != null && turn >= 0 ? `, ${spanLabel(turn)} after you submitted` : ""}${s.late ? " (late: credited back)" : ""}.`;
  }
  if (s.status === "review") {
    const took = ms(ai?.startedAt, ai?.finishedAt);
    return `Claude finished${took != null ? ` in ${spanLabel(took)}` : ""}. Our estimating desk is checking every line before it is delivered and billed.`;
  }
  if (ai?.status === "running") return `Claude Sonnet 5.5 is reading the drawing${ai.startedAt ? `, started ${dateTime(ai.startedAt)}` : ""}.`;
  if (ai?.status === "failed") return "Claude could not read this sheet, so our estimating desk is taking it off by hand.";
  if (s.status === "in_progress") return "Our estimating desk is taking this sheet off.";
  return s.imageUrl ? "Starting Claude's takeoff." : "Waiting for the drawing image from your browser.";
}

const STEPS = ["Claude working", "Ready for review", "Delivered"];

/** Live progress of every submitted sheet, from the timestamps we record. */
export function TakeoffProgress({ job }: { job: JobDetailView }) {
  const sheets = job.sheets.filter((s) => s.tradeRelevant && s.kind !== "narrative" && s.dueAt && s.status !== "unchanged" && s.status !== "excluded");
  if (!sheets.length) return null;
  const counts = [0, 0, 0];
  for (const s of sheets) counts[stepOf(s)]++;
  return (
    <Card className="px-6 py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[15px] font-semibold tracking-tight text-ink">Takeoff progress</h3>
        <p className="text-[12px] text-muted">
          {counts[0]} with Claude · {counts[1]} in review · {counts[2]} delivered
        </p>
      </div>
      <p className="mt-0.5 text-[12px] text-muted">
        Claude Sonnet 5.5 takes off each sheet; an estimator in India proofreads it. You are billed for a sheet only when a person approves it.
      </p>
      <ul className="mt-3 divide-y divide-line">
        {sheets.map((s) => {
          const step = stepOf(s);
          const failed = s.ai?.status === "failed" && step === 0;
          return (
            <li key={s.id} className="flex flex-col gap-1.5 py-2.5 sm:flex-row sm:items-center sm:gap-4">
              <div className="w-36 shrink-0">
                <code className="font-mono text-[13px] font-semibold text-ink">{sheetLabel(s)}</code>
                <div className="truncate text-[11px] text-muted" title={s.title ?? undefined}>
                  {s.title ?? "No title"}
                </div>
              </div>
              <ol className="flex flex-wrap items-center gap-1 sm:shrink-0 sm:flex-nowrap" aria-label={`Progress: ${STEPS[step]}`}>
                {STEPS.map((label, i) => {
                  const reached = i < step || (i === step && step === 2);
                  const current = i === step && step !== 2;
                  return (
                    <li key={label} className="flex items-center gap-1">
                      <span
                        className={cn(
                          "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium whitespace-nowrap",
                          reached && "border-ok-line bg-ok-soft text-ok",
                          current && !failed && "border-accent-line bg-accent-soft text-accent",
                          current && failed && "border-warn-line bg-warn-soft text-warn",
                          !reached && !current && "border-line text-faint",
                        )}
                      >
                        {reached ? <Check className="size-3" aria-hidden /> : current ? <span className={cn("size-1.5 rounded-full", failed ? "bg-warn" : "animate-pulse bg-accent")} /> : null}
                        {i === 0 && failed ? "By hand" : label}
                      </span>
                      {i < STEPS.length - 1 ? <span className="h-px w-2 bg-line sm:w-3" aria-hidden /> : null}
                    </li>
                  );
                })}
              </ol>
              <p className="min-w-0 flex-1 text-[12px] text-ink-2">{stepText(s)}</p>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function SheetCard({ sheet, onOpen }: { sheet: SheetView; onOpen: (s: SheetView) => void }) {
  const open = sheet.status === "queued" || sheet.status === "in_progress" || sheet.status === "review";
  return (
    <button
      type="button"
      onClick={() => onOpen(sheet)}
      className="group flex flex-col overflow-hidden rounded-lg border border-line bg-surface text-left shadow-card transition-colors hover:border-line-strong"
    >
      <div className="relative aspect-[7/5] w-full border-b border-line bg-sunken">
        {sheet.thumbUrl ? (
          <SheetImage src={sheet.thumbUrl} alt={`${sheet.sheetNumber ?? "Sheet"} thumbnail`} className="h-full w-full" />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center">
            <ImageOff className="size-4 text-faint" aria-hidden />
            <span className="text-[12px] text-muted">{sheet.tradeRelevant ? "Drawing not rendered yet" : `Not rendered: no ${boardWord()} or paint scope`}</span>
          </div>
        )}
        {sheet.kind === "revised" || sheet.kind === "added" ? (
          <span className="absolute top-2 left-2">
            <Chip tone="accent">{sheet.kind === "revised" ? "Replaced in addendum" : "Added in addendum"}</Chip>
          </span>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col p-3">
        <div className="flex items-start justify-between gap-2">
          <code className="font-mono text-[14px] font-semibold text-ink">{sheet.sheetNumber ?? `Page ${sheet.pageIndex + 1}`}</code>
          <SheetStatusChip sheet={sheet} />
        </div>
        <p className="mt-0.5 line-clamp-1 text-[13px] text-ink-2" title={sheet.title ?? undefined}>
          {sheet.title ?? "No title"}
        </p>
        <p className="mt-0.5 text-[12px] text-muted">
          Rev {sheet.revision || "0"} · {disciplineLabel(sheet.discipline)}
          {sheet.priceCents != null && sheet.status !== "excluded" ? ` · ${money(sheet.priceCents)}` : ""}
        </p>
        {open && sheet.dueAt ? <Countdown at={sheet.dueAt} prefix="Due" className="mt-1.5" /> : null}
        <QuantityList sheet={sheet} />
      </div>
    </button>
  );
}

function SheetDialog({ sheet, onClose }: { sheet: SheetView | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (sheet && !d.open) d.showModal();
    if (!sheet && d.open) d.close();
  }, [sheet]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="m-auto max-h-[92vh] w-[min(1200px,96vw)] overflow-hidden rounded-xl border border-line bg-surface p-0 text-ink shadow-[var(--shadow-pop)] backdrop:bg-ink/40"
    >
      {sheet ? (
        <div className="flex max-h-[92vh] flex-col">
          <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <code className="font-mono text-[16px] font-semibold">{sheet.sheetNumber ?? `Page ${sheet.pageIndex + 1}`}</code>
                <SheetStatusChip sheet={sheet} />
              </div>
              <p className="text-[13px] text-muted">
                {sheet.title ?? "No title"} · rev {sheet.revision || "0"} · {disciplineLabel(sheet.discipline)}
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={onClose} icon={<X className="size-4" aria-hidden />}>
              Close
            </Button>
          </header>
          <div className="grid min-h-0 flex-1 overflow-y-auto lg:grid-cols-[1fr_340px]">
            <div className="border-b border-line bg-sunken p-3 lg:border-r lg:border-b-0">
              {sheet.imageUrl ? (
                <>
                  <SheetImage src={sheet.imageUrl} alt={`${sheet.sheetNumber ?? "Sheet"} drawing`} className="w-full rounded border border-line" eager />
                  <a
                    href={sheet.imageUrl}
                    target="_blank"
                    rel="noopener"
                    className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline"
                  >
                    Open full size <ExternalLink className="size-3" aria-hidden />
                  </a>
                </>
              ) : (
                <EmptyState title="No drawing stored for this sheet">
                  {sheet.tradeRelevant ? "It has not been rendered yet." : `Sheets outside ${boardWord()} and paint are not rendered.`}
                </EmptyState>
              )}
            </div>
            <div className="space-y-4 px-5 py-4 text-[13px]">
              <div>
                <p className="text-[12px] font-medium text-muted">Drywall or paint</p>
                <p className="mt-0.5 text-ink">
                  {sheet.tradeRelevant ? "Yes" : "No"}. {sheet.relevanceReason}
                </p>
              </div>
              {sheet.architectQuote ? (
                <div>
                  <p className="text-[12px] font-medium text-muted">The architect wrote</p>
                  <blockquote className="mt-1 border-l-2 border-accent pl-3 text-ink">“{sheet.architectQuote}”</blockquote>
                </div>
              ) : null}
              {sheet.change?.summary ? (
                <div>
                  <p className="text-[12px] font-medium text-muted">What changed</p>
                  <p className="mt-0.5 text-ink">{sheet.change.summary}</p>
                </div>
              ) : null}
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
                <dt className="text-muted">Scale</dt>
                <dd className="font-mono text-ink">{sheet.scaleText ?? "–"}</dd>
                <dt className="text-muted">Due</dt>
                <dd className="text-ink">{dateTime(sheet.dueAt)}</dd>
                <dt className="text-muted">Delivered</dt>
                <dd className="text-ink">{dateTime(sheet.deliveredAt)}</dd>
                <dt className="text-muted">Billed as</dt>
                <dd className="text-ink">
                  {sheet.billedMeter ? <code className="font-mono text-[12px]">{sheet.billedMeter}</code> : "Not billed"}
                  {sheet.priceCents != null ? ` · ${money(sheet.priceCents)}` : ""}
                </dd>
              </dl>
              <div>
                <p className="mb-1 text-[12px] font-medium text-muted">Quantities</p>
                {sheet.quantities.some((q) => q.by === "claude") ? (
                  <p className="mb-1.5 text-[12px] text-ink-2">Taken off by Claude Sonnet 5.5, approved by our estimating desk.</p>
                ) : null}
                {sheet.quantities.length ? (
                  <div className="overflow-hidden rounded-md border border-line">
                    <Table>
                      <THead>
                        <tr>
                          <TH>Item</TH>
                          <TH className="text-right">Qty</TH>
                        </tr>
                      </THead>
                      <tbody>
                        {sheet.quantities.map((q, i) => (
                          <TR key={i}>
                            <TD className="text-[12px]">
                              {q.item}
                              <div className="text-[11px] text-muted">{quantitySource(q)}</div>
                            </TD>
                            <TD className="text-right font-mono text-[12px] whitespace-nowrap tabular">
                              {qty(q.qty)} {q.unit}
                            </TD>
                          </TR>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                ) : (
                  <p className="text-muted">
                    {sheet.status === "delivered" || sheet.status === "credited"
                      ? "Delivered without quantities."
                      : sheet.status === "review"
                        ? "Claude has taken this sheet off. You see the quantities once our desk approves them."
                        : "Not delivered yet."}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

function quantitySource(q: SheetView["quantities"][number]) {
  if (q.by === "claude" && q.edited)
    return `Claude, corrected by our reviewer${q.original ? ` (Claude had ${qty(q.original.qty)} ${q.original.unit})` : ""}`;
  if (q.by === "claude") return "Claude, checked by our reviewer";
  if (q.source === "ai") return "Read from the sheet text, checked by our reviewer";
  return "Added by our reviewer";
}

export function SheetsTab({ job }: { job: JobDetailView }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [openSheet, setOpenSheet] = useState<SheetView | null>(null);
  const sets = useMemo(() => [...job.sets].sort((a, b) => a.seq - b.seq || (a.kind === "base" ? -1 : 1)), [job.sets]);
  const delivered = job.sheets.filter((s) => s.quantities.length > 0).length;
  const live = openSheet ? job.sheets.find((s) => s.id === openSheet.id) ?? openSheet : null;

  const keep = (s: SheetView) =>
    s.kind !== "narrative" && (filter === "all" || (filter === "trade" ? s.tradeRelevant : !s.tradeRelevant));

  return (
    <div className="space-y-6">
      <TakeoffProgress job={job} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented<Filter>
          label="Filter sheets"
          value={filter}
          onChange={setFilter}
          options={[
            { key: "all", label: "All sheets" },
            { key: "trade", label: "Drywall and paint" },
            { key: "excluded", label: "Not billed" },
          ]}
        />
        <Button
          size="sm"
          icon={<Download className="size-4" aria-hidden />}
          disabled={delivered === 0}
          title={delivered === 0 ? "Quantities appear when the first sheet is delivered" : undefined}
          onClick={() => downloadText(csvName(job), quantitiesCsv(job))}
        >
          Quantities (CSV)
        </Button>
      </div>
      {sets.length === 0 ? (
        <Card>
          <EmptyState title="No plan set yet">Upload the plan set from the New job page.</EmptyState>
        </Card>
      ) : null}
      {sets.map((set) => {
        const sheets = job.sheets.filter((s) => s.setId === set.id).sort((a, b) => a.pageIndex - b.pageIndex);
        const shown = sheets.filter(keep);
        const narrativePages = sheets.filter((s) => s.kind === "narrative").length;
        return (
          <section key={set.id} aria-labelledby={`set-${set.id}`}>
            <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h3 id={`set-${set.id}`} className="text-[14px] font-semibold text-ink">
                {setTitle(set)}
              </h3>
              <span className="text-[12px] text-muted">
                {set.fileName ?? "PDF"}
                {set.pages ? ` · ${plural(set.pages, "page")}` : ""}
                {narrativePages ? ` · ${plural(narrativePages, "page")} of addendum text, not drawings` : ""}
              </span>
              {set.status === "processing" ? <Chip tone="accent">Processing</Chip> : set.status === "failed" ? <Chip tone="bad">Failed</Chip> : null}
            </div>
            {shown.length ? (
              <div className={cn("grid gap-4", "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4")}>
                {shown.map((s) => (
                  <SheetCard key={s.id} sheet={s} onOpen={setOpenSheet} />
                ))}
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-line px-4 py-3 text-[13px] text-muted">
                {sheets.length ? "No sheets in this set match the filter." : "No drawing sheets in this set."}
              </p>
            )}
          </section>
        );
      })}
      <SheetDialog sheet={live} onClose={() => setOpenSheet(null)} />
    </div>
  );
}
