"use client";
import { useId, useRef, useState, type DragEvent } from "react";
import { FileText, Upload, X } from "lucide-react";
import { bytes } from "@/lib/client/format";
import { cn } from "@/lib/client/cn";
import { Button } from "@/components/ui/button";

/** Drop zone + file input for one PDF. Shows the chosen file with its size. */
export function PdfPicker({
  file,
  onFile,
  label = "Plan set PDF",
  hint = "Drop a PDF here or choose one. Large sets are fine: pages are read in your browser.",
  disabled,
}: {
  file: File | null;
  onFile: (f: File | null) => void;
  label?: string;
  hint?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function accept(f: File | undefined | null) {
    if (!f) return;
    if (f.type !== "application/pdf" && !f.name.toLowerCase().endsWith(".pdf")) {
      setError("That file is not a PDF.");
      return;
    }
    setError(null);
    onFile(f);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    if (disabled) return;
    accept(e.dataTransfer.files?.[0]);
  }

  if (file)
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line bg-sunken/50 px-4 py-3">
        <FileText className="size-5 shrink-0 text-accent" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium text-ink">{file.name}</p>
          <p className="text-[12px] text-muted">{bytes(file.size)} · PDF</p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => onFile(null)} disabled={disabled} icon={<X className="size-4" aria-hidden />}>
          Remove
        </Button>
      </div>
    );

  return (
    <div>
      <label
        htmlFor={id}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          "group flex cursor-pointer flex-col items-center justify-center rounded-xl border-[1.5px] border-dashed px-6 py-10 text-center transition-colors duration-200",
          over ? "border-accent bg-accent-soft" : "border-line-strong bg-canvas/60 hover:border-ink/30 hover:bg-sunken/60",
          disabled && "cursor-not-allowed opacity-60",
        )}
      >
        <span className="grid size-11 place-items-center rounded-xl border border-line bg-surface shadow-card transition-transform duration-200 group-hover:-translate-y-0.5">
          <Upload className="size-5 text-ink-2" aria-hidden />
        </span>
        <span className="mt-3 text-[15px] font-semibold tracking-tight text-ink">{label}</span>
        <span className="mt-1 max-w-sm text-[13px] text-muted">{hint}</span>
        <span className="mt-4 inline-flex h-9 items-center rounded-lg bg-ink px-3.5 text-[13px] font-medium text-white shadow-card">
          Choose a PDF
        </span>
      </label>
      <input
        ref={input}
        id={id}
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        disabled={disabled}
        onChange={(e) => {
          accept(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {error ? (
        <p className="mt-1.5 text-[12px] text-bad" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
