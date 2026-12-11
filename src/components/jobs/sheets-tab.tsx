"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Download, ExternalLink, ImageOff, X } from "lucide-react";
import type { JobDetailView, SheetView } from "@/lib/types";
import { csvName, downloadText, quantitiesCsv } from "@/lib/client/csv";
import { dateTime, disciplineLabel, money, plural, qty } from "@/lib/client/format";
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

function SheetCard({ sheet, onOpen }: { sheet: SheetView; onOpen: (s: SheetView) => void }) {
  const open = sheet.status === "queued" || sheet.status === "in_progress";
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
            <span className="text-[12px] text-muted">{sheet.tradeRelevant ? "Drawing not rendered yet" : "Not rendered: no drywall or paint scope"}</span>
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
                  {sheet.tradeRelevant ? "It has not been rendered yet." : "Sheets outside drywall and paint are not rendered."}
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
                              <div className="text-[11px] text-muted">{q.source === "ai" ? "Suggested, checked by estimator" : "Measured by estimator"}</div>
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
                  <p className="text-muted">{sheet.status === "delivered" ? "Delivered without quantities." : "Not delivered yet."}</p>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </dialog>
  );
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
