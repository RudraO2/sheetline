"use client";
import type { JobDetailView } from "@/lib/types";

type Cell = string | number | null | undefined;

const esc = (v: Cell) => {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const toCsv = (rows: Cell[][]) => rows.map((r) => r.map(esc).join(",")).join("\r\n") + "\r\n";

export function downloadText(fileName: string, text: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One row per delivered quantity: job, sheet, revision, item, unit, qty, source. */
export function quantitiesCsv(job: JobDetailView) {
  const rows: Cell[][] = [["Job", "Sheet", "Title", "Revision", "Set", "Item", "Unit", "Quantity", "Source", "Delivered at"]];
  for (const s of job.sheets) {
    for (const q of s.quantities) {
      rows.push([
        job.name,
        s.sheetNumber ?? `Page ${s.pageIndex + 1}`,
        s.title,
        s.revision,
        s.setKind === "base" ? "Base set" : `Addendum ${s.setSeq}`,
        q.item,
        q.unit,
        q.qty,
        q.source,
        s.deliveredAt,
      ]);
    }
  }
  return toCsv(rows);
}

export const csvName = (job: { name: string }) =>
  `${job.name.replace(/[^\w-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "job"}-quantities.csv`;
