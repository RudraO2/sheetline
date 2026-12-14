import type { ReactNode } from "react";
import { CircleCheck, CircleExclamationPoint, Info, LoaderCircle, TriangleExclamationPoint } from "lucide-react";
import { cn } from "@/lib/client/cn";
import { Button } from "./button";

export function Spinner({ className, label }: { className?: string; label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-muted" role="status">
      <LoaderCircle className={cn("size-4 animate-spin", className)} aria-hidden />
      {label ? <span className="text-[13px]">{label}</span> : <span className="sr-only">Loading</span>}
    </span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("animate-pulse rounded-md bg-line/70", className)} />;
}

/** A few grey bars in the shape of a table, for first loads. */
export function TableSkeleton({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("space-y-3 p-6", className)} role="status" aria-label="Loading">
      <Skeleton className="h-4 w-1/3" />
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-8 w-full" />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  children,
  action,
  icon,
  className,
}: {
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center px-6 py-12 text-center", className)}>
      {icon ? (
        <div className="mb-4 grid size-11 place-items-center rounded-xl border border-line bg-sunken text-muted [&_svg]:size-5">{icon}</div>
      ) : null}
      <p className="text-[15px] font-semibold tracking-tight text-ink">{title}</p>
      {children ? <div className="mt-1.5 max-w-md text-[13px] leading-relaxed text-muted">{children}</div> : null}
      {action ? <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  title = "This did not load",
  message,
  onRetry,
  className,
  children,
}: {
  title?: ReactNode;
  message?: ReactNode;
  onRetry?: () => void;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={cn("flex flex-col items-center px-6 py-10 text-center", className)} role="alert">
      <CircleExclamationPoint className="mb-3 size-5 text-bad" aria-hidden />
      <p className="text-[14px] font-medium text-ink">{title}</p>
      {message ? <p className="mt-1 max-w-md text-[13px] text-muted">{message}</p> : null}
      {children}
      {onRetry ? (
        <Button className="mt-4" size="sm" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

type NoticeTone = "info" | "ok" | "warn" | "bad";

const noticeTones: Record<NoticeTone, string> = {
  info: "border-accent-line bg-accent-soft text-ink",
  ok: "border-ok-line bg-ok-soft text-ink",
  warn: "border-warn-line bg-warn-soft text-ink",
  bad: "border-bad-line bg-bad-soft text-ink",
};

const noticeIcons: Record<NoticeTone, ReactNode> = {
  info: <Info className="size-4 text-accent" aria-hidden />,
  ok: <CircleCheck className="size-4 text-ok" aria-hidden />,
  warn: <TriangleExclamationPoint className="size-4 text-warn" aria-hidden />,
  bad: <CircleExclamationPoint className="size-4 text-bad" aria-hidden />,
};

/** Inline message box. */
export function Notice({
  tone = "info",
  title,
  children,
  action,
  className,
}: {
  tone?: NoticeTone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("flex gap-3 rounded-xl border px-4 py-3", noticeTones[tone], className)}
      role={tone === "bad" ? "alert" : "status"}
    >
      <div className="mt-0.5 shrink-0">{noticeIcons[tone]}</div>
      <div className="min-w-0 flex-1 text-[13px]">
        {title ? <p className="font-medium text-ink">{title}</p> : null}
        {children ? <div className={cn("text-ink-2", title ? "mt-0.5" : "")}>{children}</div> : null}
      </div>
      {action ? <div className="flex shrink-0 items-start gap-2">{action}</div> : null}
    </div>
  );
}
