import { Suspense, type ReactNode } from "react";
import { Wordmark } from "@/components/brand";
import { SiteFooter } from "@/components/site-footer";
import { ActiveNav, NavList } from "@/components/app/nav";
import { TopBar } from "@/components/app/top-bar";
import { WorkspaceGate } from "@/components/app/workspace-gate";
import { CheckoutReturn } from "@/components/app/checkout-return";
import { YouAre } from "@/components/app/you-are";

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-1">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-line bg-canvas md:flex">
        <div className="flex h-14 items-center border-b border-line px-4">
          <Wordmark href="/app" />
        </div>
        <nav aria-label="Customer" className="flex-1 overflow-y-auto px-3 py-4">
          <p className="px-2.5 pb-2 text-[11px] font-medium tracking-wide text-muted uppercase">Customer</p>
          <Suspense fallback={<NavList active={null} />}>
            <ActiveNav />
          </Suspense>
        </nav>
        <div className="border-t border-line px-5 py-4 text-[12px] leading-relaxed text-muted">
          <YouAre />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 items-center justify-between border-b border-line bg-canvas px-4 md:hidden">
          <Wordmark href="/app" />
        </div>
        <TopBar />
        <nav aria-label="Customer" className="overflow-x-auto border-b border-line bg-canvas px-3 py-2 md:hidden">
          <Suspense fallback={<NavList active={null} orientation="horizontal" />}>
            <ActiveNav orientation="horizontal" />
          </Suspense>
        </nav>
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 md:px-8 md:py-8">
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
