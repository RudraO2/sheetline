import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/client/cn";

export function Card({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return <section className={cn("rounded-xl border border-line bg-surface shadow-card", className)} {...rest} />;
}

export function CardHeader({
  title,
  description,
  actions,
  className,
  id,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <header className={cn("flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4", className)}>
      <div className="min-w-0">
        <h2 id={id} className="text-[15px] font-semibold text-ink">
          {title}
        </h2>
        {description ? <div className="mt-0.5 text-[13px] text-muted">{description}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function CardBody({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("px-5 py-4", className)} {...rest} />;
}

/** Small labelled number, used in stat rows. */
export function Stat({
  label,
  value,
  hint,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="text-[12px] font-medium text-muted">{label}</div>
      <div className="mt-1 font-mono text-[22px] font-medium tracking-tight text-ink tabular">{value}</div>
      {hint ? <div className="mt-0.5 text-[12px] text-muted">{hint}</div> : null}
    </div>
  );
}

/** Page heading used at the top of every screen. */
export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow ? <div className="mb-1 text-[13px] text-muted">{eyebrow}</div> : null}
        <h1 className="text-[24px] font-semibold tracking-tight text-ink">{title}</h1>
        {description ? <div className="mt-1 max-w-3xl text-[14px] text-muted">{description}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/**
 * Progressive disclosure: a summary line that opens to show details only when asked.
 * Use for anything a person does not need to decide the next step.
 */
export function Disclosure({
  summary,
  hint,
  defaultOpen = false,
  bare = false,
  className,
  children,
}: {
  summary: ReactNode;
  hint?: ReactNode;
  defaultOpen?: boolean;
  /** Bare: no frame of its own, for wrapping a Card that already has one. */
  bare?: boolean;
  className?: string;
  children: ReactNode;
}) {
  if (bare) {
    return (
      <details className={cn("disclosure group", className)} open={defaultOpen || undefined}>
        <summary className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-5 py-3.5 text-[14px] font-medium text-ink shadow-card hover:bg-sunken/60 group-open:mb-3">
          <span className="flex min-w-0 items-center gap-2">
            <svg className="disclosure-chevron size-4 shrink-0 text-faint" viewBox="0 0 16 16" fill="none" aria-hidden>
              <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="truncate">{summary}</span>
          </span>
          {hint ? <span className="shrink-0 text-[13px] font-normal text-muted">{hint}</span> : null}
        </summary>
        {children}
      </details>
    );
  }
  return (
    <details className={cn("disclosure group rounded-xl border border-line bg-surface", className)} open={defaultOpen || undefined}>
      <summary className="flex items-center justify-between gap-3 rounded-xl px-5 py-3.5 text-[14px] font-medium text-ink hover:bg-sunken/60">
        <span className="flex min-w-0 items-center gap-2">
          <svg className="disclosure-chevron size-4 shrink-0 text-faint" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="truncate">{summary}</span>
        </span>
        {hint ? <span className="shrink-0 text-[13px] font-normal text-muted">{hint}</span> : null}
      </summary>
      <div className="border-t border-line px-5 py-4">{children}</div>
    </details>
  );
}
