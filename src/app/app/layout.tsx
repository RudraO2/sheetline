import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { ClipboardCheck, FlaskConical } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { SiteFooter } from "@/components/site-footer";
import { ActiveNav, NavList } from "@/components/app/nav";
import { TopBar } from "@/components/app/top-bar";
import { WorkspaceGate } from "@/components/app/workspace-gate";
import { CheckoutReturn } from "@/components/app/checkout-return";
import { YouAre } from "@/components/app/you-are";

const SEAT_LINKS = [
  { href: "/desk", label: "Estimator desk", icon: ClipboardCheck },
  { href: "/demo", label: "Demo console", icon: FlaskConical },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-1">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col bg-[#16181d] text-white md:flex">
        <div className="flex h-14 items-center px-5">
          <Wordmark href="/app" tone="dark" />
        </div>
        <nav aria-label="Customer" className="flex-1 overflow-y-auto px-3 pt-4 pb-4">
          <p className="px-3 pb-2 font-mono text-[10.5px] tracking-[0.12em] text-white/35 uppercase">Customer</p>
          <Suspense fallback={<NavList active={null} />}>
            <ActiveNav />
          </Suspense>
          <p className="mt-7 px-3 pb-2 font-mono text-[10.5px] tracking-[0.12em] text-white/35 uppercase">Other seats</p>
          <ul className="flex flex-col gap-0.5">
            {SEAT_LINKS.map((s) => (
              <li key={s.href}>
                <Link
                  href={s.href}
                  className="group flex h-9 items-center gap-2.5 rounded-lg px-3 text-[14px] font-medium text-white/60 transition-colors hover:bg-white/[0.05] hover:text-white"
                >
                  <s.icon className="size-4 text-white/40 transition-colors group-hover:text-white/70" aria-hidden />
                  {s.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="m-3 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 text-[12px] leading-relaxed text-white/55">
          <YouAre />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="bg-[#16181d] md:hidden">
          <div className="flex h-12 items-center justify-between px-4">
            <Wordmark href="/app" tone="dark" />
            <div className="flex items-center gap-1 text-[12px] font-medium">
              {SEAT_LINKS.map((s) => (
                <Link key={s.href} href={s.href} className="rounded-md px-2 py-1 text-white/60 hover:bg-white/[0.06] hover:text-white">
                  {s.label.split(" ")[0]}
                </Link>
              ))}
            </div>
          </div>
          <nav aria-label="Customer" className="overflow-x-auto px-3 pb-2 [scrollbar-width:none]">
            <Suspense fallback={<NavList active={null} orientation="horizontal" />}>
              <ActiveNav orientation="horizontal" />
            </Suspense>
          </nav>
        </div>
        <TopBar />
        <main className="mx-auto w-full max-w-[1400px] flex-1 animate-fade-in px-4 py-6 md:px-10 md:py-10">
          <Suspense fallback={null}>
            <CheckoutReturn />
          </Suspense>
          <WorkspaceGate>{children}</WorkspaceGate>
        </main>
        <SiteFooter />
      </div>
    </div>
  );
}
