import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/client/cn";

export function Card({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return <section className={cn("rounded-2xl border border-line bg-surface shadow-card", className)} {...rest} />;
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
    <header className={cn("flex flex-wrap items-start justify-between gap-3 border-b border-line px-6 py-4", className)}>
      <div className="min-w-0">
        <h2 id={id} className="text-[15px] font-semibold tracking-tight text-ink">
          {title}
        </h2>
        {description ? <div className="mt-0.5 text-[13px] text-muted">{description}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function CardBody({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("px-6 py-5", className)} {...rest} />;
}

/** Small labelled number, used in stat rows. `inverse` is for an ink tile. */
export function Stat({
  label,
  value,
  hint,
  className,
  inverse = false,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  className?: string;
  inverse?: boolean;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className={cn("text-[12px] font-medium", inverse ? "text-white/55" : "text-muted")}>{label}</div>
      <div
        className={cn(
          "mt-1.5 font-mono text-[24px] leading-none font-semibold tracking-[-0.02em] tabular",
          inverse ? "text-white" : "text-ink",
        )}
      >
        {value}
      </div>
      {hint ? <div className={cn("mt-1.5 text-[12px]", inverse ? "text-white/55" : "text-muted")}>{hint}</div> : null}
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
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow ? <div className="mb-2 text-[13px] text-muted">{eyebrow}</div> : null}
        <h1 className="text-[26px] leading-[1.1] font-semibold tracking-[-0.025em] text-ink md:text-[32px]">{title}</h1>
        {description ? <div className="mt-2 max-w-3xl text-[14px] leading-relaxed text-muted md:text-[15px]">{description}</div> : null}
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
  inline = false,
  flush = false,
  className,
  children,
}: {
  summary: ReactNode;
  hint?: ReactNode;
  defaultOpen?: boolean;
  /** Bare: no frame of its own, for wrapping a Card that already has one. */
  bare?: boolean;
  /** Inline: a small text toggle with no frame, for tight places like a side panel. The caller spaces the content. */
  inline?: boolean;
  /** Flush: the framed version without padding around the content, for content that pads itself. */
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  if (inline) {
    return (
      <details className={cn("disclosure group", className)} open={defaultOpen || undefined}>
        <summary className="inline-flex max-w-full items-center gap-1.5 rounded text-[12px] font-medium text-ink-2 hover:text-ink">
          <svg className="disclosure-chevron size-3.5 shrink-0 text-faint" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="truncate">{summary}</span>
          {hint ? <span className="min-w-0 truncate font-normal text-muted">{hint}</span> : null}
        </summary>
        {children}
      </details>
    );
  }
  if (bare) {
    return (
      <details className={cn("disclosure group", className)} open={defaultOpen || undefined}>
        <summary className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-5 py-3.5 text-[14px] font-medium text-ink shadow-card transition-colors hover:bg-sunken/60 group-open:mb-3">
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
    <details className={cn("disclosure group rounded-2xl border border-line bg-surface shadow-card", className)} open={defaultOpen || undefined}>
      <summary className="flex items-center justify-between gap-3 rounded-2xl px-5 py-3.5 text-[14px] font-medium text-ink transition-colors hover:bg-sunken/60 group-open:rounded-b-none">
        <span className="flex min-w-0 items-center gap-2">
          <svg className="disclosure-chevron size-4 shrink-0 text-faint" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="truncate">{summary}</span>
        </span>
        {hint ? <span className="shrink-0 text-[13px] font-normal text-muted">{hint}</span> : null}
      </summary>
      <div className={cn("border-t border-line", !flush && "px-5 py-4")}>{children}</div>
    </details>
  );
}

/** Long helper text shown as one line; a click opens the rest. */
export function MoreText({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <details className={cn("disclosure group/more", className)}>
      <summary className="text-[12px] leading-snug text-muted hover:text-ink-2" title="Show all">
        <span className="line-clamp-1 group-open/more:line-clamp-none">{children}</span>
      </summary>
    </details>
  );
}
