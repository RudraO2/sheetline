"use client";
import { useBilling, useWorkspace } from "@/lib/client/hooks";
import { money } from "@/lib/client/format";
import { TierChip } from "@/components/status";
import { Skeleton } from "@/components/ui/states";

/** Company, trust tier and prepaid sheet credits. Links to the other two seats live in the sidebar (and the mobile bar). */
export function TopBar() {
  const { workspace, loading, error } = useWorkspace();
  const { billing, loading: billingLoading } = useBilling();
  const noWorkspace = !!error && !workspace;
  return (
    <div className="sticky top-0 z-20 border-b border-line bg-canvas/90 backdrop-blur-md">
      <div className="mx-auto flex min-h-14 w-full max-w-[1400px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 md:px-10">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {loading && !workspace ? (
            <Skeleton className="h-5 w-48" />
          ) : noWorkspace ? (
            <span className="text-[14px] text-muted">No workspace in this browser</span>
          ) : workspace ? (
            <>
              <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-ink text-[12px] font-semibold text-white" aria-hidden>
                {workspace.companyName.slice(0, 1)}
              </span>
              <span className="truncate text-[15px] font-semibold tracking-tight text-ink">{workspace.companyName}</span>
              <TierChip tier={workspace.tier} />
            </>
          ) : null}
        </div>
        {workspace ? (
          <div className="flex items-center gap-2 rounded-full border border-line bg-surface py-1 pr-3 pl-3 text-[13px] shadow-card">
            <span className="text-muted">Prepaid credits</span>
            {billing ? (
              <span className="font-mono font-semibold text-ink tabular">{money(billing.credits.availableCents)}</span>
            ) : billingLoading ? (
              <Skeleton className="inline-block h-3.5 w-14 align-middle" />
            ) : (
              <span className="font-mono font-semibold text-ink tabular">–</span>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
