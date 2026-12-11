"use client";
import Link from "next/link";
import type { JobDetailView } from "@/lib/types";
import { meterLabel, money } from "@/lib/client/format";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states";
import { Table, TD, TH, THead, TR } from "@/components/ui/table";

export function jobBillTotal(job: JobDetailView) {
  return job.billLines.reduce((t, l) => t + l.cents, 0);
}

export function BillTab({ job }: { job: JobDetailView }) {
  const total = jobBillTotal(job);
  return (
    <Card>
      <CardHeader
        title="Bill for this job"
        description="Each line names the job, the sheets and the reason. Credits for late sheets show as negative lines."
        actions={
          <Link href="/app/billing" className="text-[13px] font-medium text-accent hover:underline">
            Month&apos;s invoice
          </Link>
        }
      />
      {job.billLines.length === 0 ? (
        <EmptyState title="Nothing billed on this job yet">A sheet is billed when the estimator delivers it, and not before.</EmptyState>
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>Line</TH>
              <TH>Sheets</TH>
              <TH>Meter</TH>
              <TH className="text-right">Amount</TH>
            </tr>
          </THead>
          <tbody>
            {job.billLines.map((l, i) => (
              <TR key={i}>
                <TD className="max-w-[360px]">
                  <div className="font-medium text-ink">{l.label}</div>
                  {l.note ? <div className="mt-0.5 text-[12px] text-muted">{l.note}</div> : null}
                </TD>
                <TD>
                  <div className="flex max-w-[320px] flex-wrap gap-1">
                    {l.sheets.map((s) => (
                      <code key={s} className="rounded border border-line bg-sunken px-1.5 py-0.5 font-mono text-[12px]">
                        {s}
                      </code>
                    ))}
                  </div>
                </TD>
                <TD>
                  {l.meter ? (
                    <span title={meterLabel(l.meter)}>
                      <code className="font-mono text-[12px] text-ink-2">{l.meter}</code>
                    </span>
                  ) : (
                    <span className="text-[12px] text-muted">not metered</span>
                  )}
                </TD>
                <TD className={`text-right font-mono whitespace-nowrap tabular ${l.cents < 0 ? "text-ok" : l.cents === 0 ? "text-muted" : ""}`}>
                  {money(l.cents)}
                </TD>
              </TR>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line-strong">
              <td className="px-5 py-3 text-[13px] font-semibold text-ink" colSpan={3}>
                Total for this job
              </td>
              <td className="px-5 py-3 text-right font-mono text-[14px] font-semibold text-ink tabular">{money(total)}</td>
            </tr>
          </tfoot>
        </Table>
      )}
    </Card>
  );
}
