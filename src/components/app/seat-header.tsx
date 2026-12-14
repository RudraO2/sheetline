import Link from "next/link";
import { Wordmark } from "@/components/brand";
import { cn } from "@/lib/client/cn";

export type Seat = "customer" | "desk" | "demo";

const SEATS: { key: Seat; href: string; label: string; short: string }[] = [
  { key: "customer", href: "/app", label: "Customer app", short: "Customer" },
  { key: "desk", href: "/desk", label: "Estimator desk", short: "Desk" },
  { key: "demo", href: "/demo", label: "Demo console", short: "Demo" },
];

const TITLES: Record<Exclude<Seat, "customer">, { title: string; note: string }> = {
  desk: { title: "Estimator desk", note: "Our team in India" },
  demo: { title: "Demo console", note: "Sandbox tools" },
};

/** Top bar for the two non-customer seats of the demo (estimator desk, demo console), with links between all three. */
export function SeatHeader({ seat }: { seat: Exclude<Seat, "customer"> }) {
  const t = TITLES[seat];
  return (
    <header className="sticky top-0 z-30 bg-[#16181d] text-white">
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 md:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Wordmark href="/" tone="dark" />
          <span className="h-5 w-px bg-white/15" aria-hidden />
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[14px] font-medium text-white/90">{t.title}</span>
            <span className="hidden text-[13px] text-white/45 md:inline">{t.note}</span>
            {seat === "demo" ? (
              <span
                title="Moves Stripe test clocks and resets sandbox data. Not part of the product."
                className="inline-flex h-[22px] items-center rounded-full border border-[#f3d6a2]/30 bg-[#f3d6a2]/10 px-2 text-[11px] font-medium whitespace-nowrap text-[#f3d6a2]"
              >
                Sandbox only
              </span>
            ) : null}
          </div>
        </div>
        <nav aria-label="Demo seats" className="flex items-center rounded-lg bg-white/[0.06] p-0.5 text-[13px]">
          {SEATS.map((s) => {
            const on = s.key === seat;
            return (
              <Link
                key={s.key}
                href={s.href}
                aria-current={on ? "page" : undefined}
                className={cn(
                  "rounded-md px-2.5 py-1 font-medium whitespace-nowrap transition-colors duration-150",
                  on ? "bg-white text-ink shadow-sm" : "text-white/60 hover:text-white",
                )}
              >
                <span className="sm:hidden">{s.short}</span>
                <span className="hidden sm:inline">{s.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
