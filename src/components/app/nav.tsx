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

/**
 * The customer nav. Drawn on the dark ink sidebar (vertical) and the dark mobile bar (horizontal),
 * so the colours are light-on-ink.
 */
export function NavList({ active, orientation = "vertical" }: { active: string | null; orientation?: "vertical" | "horizontal" }) {
  const vertical = orientation === "vertical";
  return (
    <ul className={cn(vertical ? "flex flex-col gap-0.5" : "flex gap-1")}>
      {APP_NAV.map((item) => {
        const on = active != null && item.match(active);
        const Icon = item.icon;
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={on ? "page" : undefined}
              className={cn(
                "group relative flex items-center gap-2.5 rounded-lg text-[14px] font-medium whitespace-nowrap transition-colors duration-150",
                vertical ? "h-9 px-3" : "h-8 px-3 text-[13px]",
                on ? "bg-white/[0.09] text-white" : "text-white/60 hover:bg-white/[0.05] hover:text-white",
              )}
            >
              {vertical && on ? (
                <span aria-hidden className="absolute top-2 bottom-2 -left-3 w-[3px] rounded-r-full bg-accent" />
              ) : null}
              <Icon
                className={cn("size-4 transition-colors", on ? "text-[#8ea4ff]" : "text-white/40 group-hover:text-white/70")}
                aria-hidden
              />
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
