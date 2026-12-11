// The real Maine BGS project 3843 addenda, priced with the live constants.
// Source: State of Maine Bureau of General Services public bid documents, https://www.maine.gov/dafs/bgs/node/42
import { REVISED_SHEET_CENTS, formatUsd } from "@/lib/domain/pricing";
import { cn } from "@/lib/client/cn";

export const MAINE_ADDENDA = [
  {
    n: 1,
    issued: "28 Jul 2026",
    replaced: ["AE101", "AE501"],
    what: "Entry stair dimension, sidewalk control joints, wall insulation, canopy connection.",
    quote: "Sheet AE101 … DELETE and REPLACE",
  },
  {
    n: 2,
    issued: "3 Aug 2026",
    replaced: ["AD101", "AE101", "AE501"],
    what: "Doorbell and card reader, stair railing and risers, canopy tie-backs. Also specification sections.",
    quote: null,
  },
  {
    n: 3,
    issued: "4 Aug 2026",
    replaced: [] as string[],
    what: "Specifications only. Extends the bid date. No drawing sheet replaced.",
    quote: null,
  },
] as const;

export const maineBill = (replaced: readonly string[]) => replaced.length * REVISED_SHEET_CENTS;

export function MaineExampleTable({ className }: { className?: string }) {
  const total = MAINE_ADDENDA.reduce((s, a) => s + maineBill(a.replaced), 0);
  const replacements = MAINE_ADDENDA.reduce((s, a) => s + a.replaced.length, 0);
  return (
    <div className={cn("overflow-x-auto", className)}>
      <table className="w-full border-collapse text-left text-[14px]">
        <thead>
          <tr className="border-b border-line text-[12px] text-muted">
            <th scope="col" className="py-2 pr-4 font-medium">
              Addendum
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              Sheets the architect replaced
            </th>
            <th scope="col" className="py-2 text-right font-medium">
              Bill
            </th>
          </tr>
        </thead>
        <tbody>
          {MAINE_ADDENDA.map((a) => {
            const cents = maineBill(a.replaced);
            return (
              <tr key={a.n} className="border-b border-line">
                <td className="py-3 pr-4 align-top whitespace-nowrap">
                  <div className="font-medium text-ink">Addendum {a.n}</div>
                  <div className="text-[12px] text-muted">{a.issued}</div>
                </td>
                <td className="py-3 pr-4 align-top">
                  {a.replaced.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {a.replaced.map((s) => (
                        <code key={s} className="rounded border border-line bg-sunken px-1.5 py-0.5 font-mono text-[12px] text-ink">
                          {s}
                        </code>
                      ))}
                    </div>
                  ) : (
                    <span className="text-[13px] font-medium text-ink-2">None</span>
                  )}
                  <div className="mt-1 text-[13px] text-muted">{a.what}</div>
                </td>
                <td className="py-3 text-right align-top whitespace-nowrap">
                  <div className={cn("font-mono tabular", cents === 0 ? "text-ok" : "text-ink")}>{formatUsd(cents)}</div>
                  <div className="font-mono text-[12px] text-muted tabular">
                    {a.replaced.length ? `${a.replaced.length} × ${formatUsd(REVISED_SHEET_CENTS)}` : "specs only"}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td className="pt-3 pr-4 text-[13px] text-muted" colSpan={2}>
              {MAINE_ADDENDA.length} addenda, {replacements} sheet replacements in total
            </td>
            <td className="pt-3 text-right font-mono font-medium text-ink tabular">{formatUsd(total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
