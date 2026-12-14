"use client";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/client/cn";

export type TabItem<K extends string> = { key: K; label: ReactNode; count?: number | null };

/** Underlined tab bar. Arrow keys move between tabs (WAI-ARIA tabs pattern). */
export function Tabs<K extends string>({
  items,
  value,
  onChange,
  idPrefix,
  className,
}: {
  items: TabItem<K>[];
  value: K;
  onChange: (k: K) => void;
  idPrefix: string;
  className?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  function onKey(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = (i + (e.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
    refs.current[next]?.focus();
    onChange(items[next].key);
  }
  return (
    <div role="tablist" className={cn("flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line", className)}>
      {items.map((t, i) => {
        const active = t.key === value;
        return (
          <button
            key={t.key}
            ref={(el) => {
              refs.current[i] = el;
            }}
            role="tab"
            type="button"
            id={`${idPrefix}-tab-${t.key}`}
            aria-selected={active}
            aria-controls={`${idPrefix}-panel-${t.key}`}
            tabIndex={active ? 0 : -1}
            onKeyDown={(e) => onKey(e, i)}
            onClick={() => onChange(t.key)}
            className={cn(
              "-mb-px flex h-11 items-center gap-2 border-b-2 px-3 text-[14px] font-medium whitespace-nowrap transition-colors duration-150",
              active ? "border-ink text-ink" : "border-transparent text-muted hover:border-line-strong hover:text-ink",
            )}
          >
            {t.label}
            {t.count != null ? (
              <span
                className={cn(
                  "rounded-full px-1.5 py-px font-mono text-[11px] tabular",
                  active ? "bg-ink text-white" : "bg-sunken text-muted",
                )}
              >
                {t.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function TabPanel<K extends string>({
  idPrefix,
  value,
  active,
  children,
  className,
}: {
  idPrefix: string;
  value: K;
  active: K;
  children: ReactNode;
  className?: string;
}) {
  if (value !== active) return null;
  return (
    <div role="tabpanel" id={`${idPrefix}-panel-${value}`} aria-labelledby={`${idPrefix}-tab-${value}`} className={className}>
      {children}
    </div>
  );
}

/** Small segmented control for 2-4 options. */
export function Segmented<K extends string>({
  options,
  value,
  onChange,
  label,
  size = "sm",
}: {
  options: { key: K; label: ReactNode; title?: string }[];
  value: K;
  onChange: (k: K) => void;
  label: string;
  size?: "xs" | "sm";
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-line bg-sunken p-0.5">
      {options.map((o) => {
        const active = o.key === value;
        return (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={active}
            title={o.title}
            onClick={() => onChange(o.key)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors duration-150",
              size === "xs" ? "h-6 px-2 text-[12px]" : "h-7 px-2.5 text-[13px]",
              active ? "bg-surface text-ink shadow-[0_1px_2px_rgb(16_24_40/0.08)]" : "text-muted hover:text-ink",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
