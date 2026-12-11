import { Check, LoaderCircle, Minus, X } from "lucide-react";
import { cn } from "@/lib/client/cn";

import type { StepState, StepStatus } from "@/lib/client/steps";

export type { StepState, StepStatus };

function StepIcon({ status }: { status: StepStatus }) {
  const ring = "flex size-6 shrink-0 items-center justify-center rounded-full border";
  if (status === "done")
    return (
      <span className={cn(ring, "border-ok bg-ok text-white")}>
        <Check className="size-3.5" aria-hidden strokeWidth={3} />
      </span>
    );
  if (status === "active")
    return (
      <span className={cn(ring, "border-accent bg-accent-soft text-accent")}>
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
      </span>
    );
  if (status === "error")
    return (
      <span className={cn(ring, "border-bad bg-bad text-white")}>
        <X className="size-3.5" aria-hidden strokeWidth={3} />
      </span>
    );
  if (status === "skipped")
    return (
      <span className={cn(ring, "border-line-strong bg-sunken text-muted")}>
        <Minus className="size-3.5" aria-hidden />
      </span>
    );
  return <span className={cn(ring, "border-line-strong bg-surface")} aria-hidden />;
}

const statusText: Record<StepStatus, string> = {
  pending: "Waiting",
  active: "Working",
  done: "Done",
  error: "Failed",
  skipped: "Skipped",
};

/** Vertical list of pipeline steps with live detail text and progress bars. */
export function ProgressSteps({ steps, className }: { steps: StepState[]; className?: string }) {
  return (
    <ol className={cn("space-y-0", className)} aria-live="polite">
      {steps.map((s, i) => {
        const pct = s.progress && s.progress.total > 0 ? Math.min(100, (s.progress.done / s.progress.total) * 100) : null;
        return (
          <li key={s.id} className="relative flex gap-3 pb-4 last:pb-0">
            {i < steps.length - 1 ? (
              <span
                aria-hidden
                className={cn("absolute top-7 bottom-1 left-[11px] w-px", s.status === "done" ? "bg-ok-line" : "bg-line")}
              />
            ) : null}
            <StepIcon status={s.status} />
            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span
                  className={cn(
                    "text-[14px] font-medium",
                    s.status === "pending" ? "text-muted" : s.status === "error" ? "text-bad" : "text-ink",
                  )}
                >
                  {s.label}
                  <span className="sr-only">: {statusText[s.status]}</span>
                </span>
                {s.progress && s.progress.total > 0 ? (
                  <span className="font-mono text-[12px] text-muted tabular">
                    {s.progress.done}/{s.progress.total}
                  </span>
                ) : null}
              </div>
              {s.detail ? (
                <p className={cn("mt-0.5 text-[13px] break-words", s.status === "error" ? "text-bad" : "text-muted")}>{s.detail}</p>
              ) : null}
              {pct != null && s.status !== "pending" ? (
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-sunken" aria-hidden>
                  <div
                    className={cn("h-full rounded-full transition-[width] duration-300", s.status === "error" ? "bg-bad" : "bg-accent")}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
