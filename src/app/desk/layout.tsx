import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SeatHeader } from "@/components/app/seat-header";
import { SiteFooter } from "@/components/site-footer";

export const metadata: Metadata = {
  title: { default: "Estimator desk", template: "%s · Estimator desk · Sheetline" },
};

/** Estimator desk shell. Pages set their own width: the queue is a padded page, the takeoff workspace is full width. */
export default function DeskLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-1 flex-col">
      <SeatHeader seat="desk" />
      <main className="flex min-h-0 flex-1 flex-col">{children}</main>
      <SiteFooter />
    </div>
  );
}
