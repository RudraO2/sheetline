"use client";
import { Clock } from "lucide-react";
import { useSandboxNow } from "@/lib/client/hooks";
import { dateTime, dueLabel, dueState } from "@/lib/client/format";
import { cn } from "@/lib/client/cn";

const toneClass = {
  none: "text-muted",
  ok: "text-ink-2",
  soon: "text-warn",
  late: "text-bad",
} as const;

/** "in 2d 4h" / "overdue 3h 10m" with the full date in the tooltip. Ticks every second on the sandbox (test clock) time. */
export function Countdown({
  at,
  prefix,
  className,
  showIcon = false,
}: {
  at: string | null | undefined;
  prefix?: string;
  className?: string;
  showIcon?: boolean;
}) {
  const now = useSandboxNow();
  const state = dueState(at, now);
  if (!at) return <span className={cn("text-muted", className)}>–</span>;
  return (
    <time
      dateTime={at}
      title={dateTime(at)}
      className={cn("inline-flex items-center gap-1 font-mono text-[12px] whitespace-nowrap tabular", toneClass[state], className)}
    >
      {showIcon ? <Clock className="size-3.5" aria-hidden /> : null}
      {prefix ? `${prefix} ` : ""}
      {now == null ? dateTime(at) : state === "late" ? `overdue ${dueLabel(at, now).replace(" ago", "")}` : dueLabel(at, now)}
    </time>
  );
}
