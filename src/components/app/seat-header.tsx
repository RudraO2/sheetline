import Link from "next/link";
import { Wordmark } from "@/components/brand";
import { Chip } from "@/components/ui/chip";
import { cn } from "@/lib/client/cn";

export type Seat = "customer" | "desk" | "demo";

const SEATS: { key: Seat; href: string; label: string }[] = [
  { key: "customer", href: "/app", label: "Customer app" },
  { key: "desk", href: "/desk", label: "Estimator desk" },
  { key: "demo", href: "/demo", label: "Demo console" },
];

const TITLES: Record<Exclude<Seat, "customer">, { title: string; note: string }> = {
  desk: { title: "Estimator desk", note: "Our team in India" },
  demo: { title: "Demo console", note: "Sandbox tools" },
};

/** Top bar for the two non-customer seats of the demo (estimator desk, demo console), with links between all three. */
export function SeatHeader({ seat }: { seat: Exclude<Seat, "customer"> }) {
  const t = TITLES[seat];
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur">
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 md:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Wordmark href="/" />
          <span className="hidden h-5 w-px bg-line sm:block" aria-hidden />
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[15px] font-semibold text-ink">{t.title}</span>
            <span className="hidden text-[13px] text-muted md:inline">{t.note}</span>
            {seat === "demo" ? (
              <Chip tone="warn" title="Moves Stripe test clocks and resets sandbox data. Not part of the product.">
                Sandbox only
              </Chip>
            ) : null}
          </div>
        </div>
        <nav aria-label="Demo seats" className="flex items-center gap-1 text-[13px]">
          {SEATS.map((s) => {
            const on = s.key === seat;
            return (
              <Link
                key={s.key}
                href={s.href}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "rounded-md px-2.5 py-1.5 font-medium whitespace-nowrap transition-colors",
                  on ? "bg-sunken text-ink ring-1 ring-line" : "text-ink-2 hover:bg-sunken hover:text-ink",
                )}
              >
                {s.label}
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
