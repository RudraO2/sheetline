import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SeatHeader } from "@/components/app/seat-header";
import { SiteFooter } from "@/components/site-footer";

export const metadata: Metadata = {
  title: { default: "Demo console", template: "%s · Demo console · Sheetline" },
};

/** Demo console shell: sandbox tools for the Stripe test clock, clearly separate from the product. */
export default function DemoLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-1 flex-col">
      <SeatHeader seat="demo" />
      <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 md:px-8 md:py-8">{children}</main>
      <SiteFooter />
    </div>
  );
}
