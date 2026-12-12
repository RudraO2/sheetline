"use client";
import Link from "next/link";
import type { JobDetailView } from "@/lib/types";
import { meterLabel, money } from "@/lib/client/format";
import { cn } from "@/lib/client/cn";
import { Card, CardHeader } from "@/components/ui/card";
import { Chip, type Tone } from "@/components/ui/chip";
import { EmptyState } from "@/components/ui/states";
import { Table, TD, TH, THead, TR } from "@/components/ui/table";

type LineStatus = "billed" | "pending" | "credit" | "free";
type BillLine = JobDetailView["billLines"][number] & { status?: LineStatus; quote?: string | null; addendum?: number | null };
type JobBill = { billedCents: number; pendingCents: number; creditCents: number; totalCents: number };

const STATUS: Record<LineStatus, { label: string; tone: Tone }> = {
  billed: { label: "Approved, billed", tone: "accent" },
  pending: { label: "Estimate, not approved yet", tone: "neutral" },
  credit: { label: "Credited back", tone: "ok" },
  free: { label: "No charge", tone: "neutral" },
};

const linesOf = (job: JobDetailView) => job.billLines as BillLine[];

/**
 * Billed so far, estimate still at the desk, credits. Uses the server's `bill` split when present; older answers without
 * line status count every line as billed.
 */
export function jobBill(job: JobDetailView): JobBill {
  const server = (job as JobDetailView & { bill?: JobBill }).bill;
  if (server && typeof server.billedCents === "number") return server;
  const lines = linesOf(job);
  const sum = (s: LineStatus) => lines.filter((l) => (l.status ?? "billed") === s).reduce((t, l) => t + l.cents, 0);
  const billedCents = sum("billed");
  const pendingCents = sum("pending");
  const creditCents = sum("credit");
  return { billedCents, pendingCents, creditCents, totalCents: billedCents + pendingCents + creditCents };
}

/** What has really been billed on this job: delivered sheets minus credits. Estimates are not included. */
export function jobBillTotal(job: JobDetailView) {
  const b = jobBill(job);
  return b.billedCents + b.creditCents;
}

export function BillTab({ job }: { job: JobDetailView }) {
  const bill = jobBill(job);
  const lines = linesOf(job);
  return (
    <Card>
      <CardHeader
        title="Bill for this job"
        description="Each line names the sheets and the reason. A sheet is billed when our estimating desk approves Claude's takeoff and delivers it; until then its line is an estimate."
        actions={
          <Link href="/app/billing" className="text-[13px] font-medium text-accent hover:underline">
            Invoices and bill so far
          </Link>
        }
      />
      {lines.length === 0 ? (
        <EmptyState title="Nothing billed on this job yet">A sheet is billed when our estimating desk approves and delivers it, and not before.</EmptyState>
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
            {lines.map((l, i) => {
              const st = STATUS[l.status ?? "billed"];
              const pending = l.status === "pending";
              return (
                <TR key={i}>
                  <TD className="max-w-[420px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={cn("font-medium", pending ? "text-ink-2" : "text-ink")}>{l.label}</span>
                      {l.status && l.status !== "free" ? (
                        <Chip tone={st.tone} dot>
                          {st.label}
                        </Chip>
                      ) : null}
                    </div>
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
                  <TD
                    className={cn(
                      "text-right font-mono whitespace-nowrap tabular",
                      l.cents < 0 ? "text-ok" : l.cents === 0 ? "text-muted" : pending ? "text-ink-2 italic" : "",
                    )}
                  >
                    {money(l.cents)}
                  </TD>
                </TR>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-line-strong">
              <td className="px-5 pt-3 pb-1 text-[13px] text-ink-2" colSpan={3}>
                Billed so far (delivered sheets{bill.creditCents ? ", minus credits" : ""})
              </td>
              <td className="px-5 pt-3 pb-1 text-right font-mono text-[14px] font-semibold text-ink tabular">{money(bill.billedCents + bill.creditCents)}</td>
            </tr>
            {bill.pendingCents ? (
              <tr>
                <td className="px-5 pt-1 pb-3 text-[13px] text-muted" colSpan={3}>
                  Still at the desk (estimate, billed only on delivery)
                </td>
                <td className="px-5 pt-1 pb-3 text-right font-mono text-[13px] text-muted tabular">{money(bill.pendingCents)}</td>
              </tr>
            ) : (
              <tr>
                <td colSpan={4} className="pb-2" />
              </tr>
            )}
          </tfoot>
        </Table>
      )}
    </Card>
  );
}
