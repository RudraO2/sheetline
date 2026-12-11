"use client";
import { useEffect, useRef, useState } from "react";
import type { BillingView } from "@/lib/types";
import { dateTime, timeOnly } from "@/lib/client/format";
import { cn } from "@/lib/client/cn";
import { useNow } from "@/lib/client/hooks";

type StripeEvent = BillingView["events"][number];

/** Plain-English group for an event type, so the feed can be scanned. */
function eventTone(type: string): { label: string; className: string } {
  if (type.startsWith("invoice.payment_failed") || type.endsWith(".failed") || type.includes("past_due"))
    return { label: "Problem", className: "bg-bad-soft text-bad ring-bad-line" };
  if (type.startsWith("invoice.")) return { label: "Invoice", className: "bg-accent-soft text-accent ring-accent-line" };
  if (type.startsWith("billing.credit_grant") || type.startsWith("credit_note")) return { label: "Credit", className: "bg-ok-soft text-ok ring-ok-line" };
  if (type.startsWith("billing.alert") || type.startsWith("billing.meter")) return { label: "Usage", className: "bg-warn-soft text-warn ring-warn-line" };
  if (type.startsWith("checkout.") || type.startsWith("payment_") || type.startsWith("setup_intent") || type.startsWith("charge."))
    return { label: "Payment", className: "bg-ok-soft text-ok ring-ok-line" };
  if (type.startsWith("customer.subscription") || type.startsWith("quote.")) return { label: "Plan", className: "bg-sunken text-ink-2 ring-line" };
  if (type.startsWith("test_helpers.")) return { label: "Clock", className: "bg-sunken text-ink-2 ring-line" };
  return { label: "Stripe", className: "bg-sunken text-ink-2 ring-line" };
}

function ago(iso: string, now: number | null) {
  if (now == null) return timeOnly(iso);
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return timeOnly(iso);
}

/**
 * Live list of Stripe events for this customer, newest first. New rows flash once when they arrive.
 * The data comes from /api/billing (webhooks plus a pull from the Events API), polled by the parent.
 */
export function EventsFeed({
  events,
  max = 20,
  emptyText = "No Stripe events yet. They appear here as Stripe sends them.",
  className,
}: {
  events: StripeEvent[] | undefined;
  max?: number;
  emptyText?: string;
  className?: string;
}) {
  const now = useNow();
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!events) return;
    const ids = events.map((e) => e.id);
    if (seen.current === null) {
      seen.current = new Set(ids);
      return;
    }
    const added = ids.filter((id) => !seen.current!.has(id));
    ids.forEach((id) => seen.current!.add(id));
    if (!added.length) return;
    const t1 = window.setTimeout(() => setFresh(new Set(added)), 0);
    const t2 = window.setTimeout(() => setFresh(new Set()), 2400);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [events]);

  if (!events) return null;
  const list = [...events].sort((a, b) => (a.receivedAt < b.receivedAt ? 1 : -1)).slice(0, max);
  if (!list.length) return <p className={cn("px-5 py-6 text-[13px] text-muted", className)}>{emptyText}</p>;

  return (
    <ol className={cn("divide-y divide-line", className)} aria-live="polite" aria-relevant="additions">
      {list.map((e) => {
        const tone = eventTone(e.type);
        return (
          <li key={e.id} className={cn("flex gap-3 px-5 py-3", fresh.has(e.id) && "animate-flash")}>
            <span className={cn("mt-0.5 h-5 shrink-0 rounded px-1.5 text-[11px] leading-5 font-medium ring-1 ring-inset", tone.className)}>
              {tone.label}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <code className="font-mono text-[12px] text-ink">{e.type}</code>
                <time className="font-mono text-[11px] text-muted tabular" dateTime={e.receivedAt} title={dateTime(e.receivedAt)}>
                  {ago(e.receivedAt, now)}
                </time>
              </div>
              {e.summary ? <p className="mt-0.5 text-[13px] text-ink-2">{e.summary}</p> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
