"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FileStack, Plus, Receipt, Settings2 } from "lucide-react";
import type { ComponentType, SVGProps } from "react";
import { cn } from "@/lib/client/cn";

type Item = { href: string; label: string; icon: ComponentType<SVGProps<SVGSVGElement>>; match: (p: string) => boolean };

export const APP_NAV: Item[] = [
  { href: "/app", label: "Jobs", icon: FileStack, match: (p) => p === "/app" || (p.startsWith("/app/jobs") && p !== "/app/jobs/new") },
  { href: "/app/jobs/new", label: "New job", icon: Plus, match: (p) => p === "/app/jobs/new" },
  { href: "/app/billing", label: "Billing", icon: Receipt, match: (p) => p.startsWith("/app/billing") },
  { href: "/app/onboarding", label: "Account setup", icon: Settings2, match: (p) => p.startsWith("/app/onboarding") },
];

export function NavList({ active, orientation = "vertical" }: { active: string | null; orientation?: "vertical" | "horizontal" }) {
  return (
    <ul className={cn(orientation === "vertical" ? "flex flex-col gap-0.5" : "flex gap-1")}>
      {APP_NAV.map((item) => {
        const on = active != null && item.match(active);
        const Icon = item.icon;
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={on ? "page" : undefined}
              className={cn(
                "flex items-center gap-2.5 rounded-md text-[14px] font-medium whitespace-nowrap transition-colors",
                orientation === "vertical" ? "h-9 px-2.5" : "h-8 px-2.5",
                on ? "bg-surface text-ink shadow-[0_1px_2px_rgb(16_24_40/0.08)] ring-1 ring-line" : "text-ink-2 hover:bg-surface/70 hover:text-ink",
              )}
            >
              <Icon className={cn("size-4", on ? "text-accent" : "text-muted")} aria-hidden />
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Reads the current path; keep inside <Suspense> (dynamic routes like /app/jobs/[id]). */
export function ActiveNav({ orientation = "vertical" }: { orientation?: "vertical" | "horizontal" }) {
  const pathname = usePathname();
  return <NavList active={pathname} orientation={orientation} />;
}
