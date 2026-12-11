"use client";
import Link from "next/link";
import { useBilling, useWorkspace } from "@/lib/client/hooks";
import { money } from "@/lib/client/format";
import { TierChip } from "@/components/status";
import { Skeleton } from "@/components/ui/states";

/** Company, trust tier and prepaid sheet credits, plus links to the other two seats of the demo. */
export function TopBar() {
  const { workspace, loading, error } = useWorkspace();
  const { billing, loading: billingLoading } = useBilling();
  const noWorkspace = !!error && !workspace;
  return (
    <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line bg-surface px-4 py-2 md:px-8">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {loading && !workspace ? (
          <Skeleton className="h-5 w-48" />
        ) : noWorkspace ? (
          <span className="text-[14px] text-muted">No workspace in this browser</span>
        ) : workspace ? (
          <>
            <span className="truncate text-[15px] font-semibold text-ink">{workspace.companyName}</span>
            <TierChip tier={workspace.tier} />
            <span className="hidden h-4 w-px bg-line sm:block" aria-hidden />
            <span className="text-[13px] text-muted">
              Prepaid sheet credits{" "}
              {billing ? (
                <span className="font-mono font-medium text-ink tabular">{money(billing.credits.availableCents)}</span>
              ) : billingLoading ? (
                <Skeleton className="inline-block h-3.5 w-14 align-middle" />
              ) : (
                <span className="font-mono font-medium text-ink tabular">–</span>
              )}
            </span>
          </>
        ) : null}
      </div>
      <nav aria-label="Other views" className="flex items-center gap-1 text-[13px]">
        <Link href="/desk" className="rounded-md px-2.5 py-1.5 font-medium text-ink-2 hover:bg-sunken hover:text-ink">
          Estimator desk
        </Link>
        <Link href="/demo" className="rounded-md px-2.5 py-1.5 font-medium text-ink-2 hover:bg-sunken hover:text-ink">
          Demo console
        </Link>
      </nav>
    </div>
  );
}
