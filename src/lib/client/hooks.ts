"use client";
import { useMemo, useSyncExternalStore } from "react";
import type { BillingView, JobDetailView, JobView, WorkspaceView } from "@/lib/types";
import { normalizeBilling, normalizeClock, type DemoClock, type DeskQueueResponse, type DeskSheetDetail } from "./api";
import { getClockOffset, subscribeClockOffset } from "./clock";
import { useGet } from "./use-get";
import { setDisplayBoard, setDisplayCurrency } from "./format";
import { tradeWords } from "@/lib/domain/locale";

// ---------- Clock: one shared ticking "now" for every countdown on the page ----------

let nowValue = 0;
const nowListeners = new Set<() => void>();
let nowTimer: number | null = null;

function subscribeNow(cb: () => void) {
  nowListeners.add(cb);
  if (nowTimer == null) {
    nowValue = Date.now();
    nowTimer = window.setInterval(() => {
      nowValue = Date.now();
      nowListeners.forEach((l) => l());
    }, 1000);
  }
  return () => {
    nowListeners.delete(cb);
    if (nowListeners.size === 0 && nowTimer != null) {
      window.clearInterval(nowTimer);
      nowTimer = null;
    }
  };
}

const getNow = () => (nowValue === 0 ? (nowValue = Date.now()) : nowValue);
const getServerNow = () => null;

/** Current time in ms, ticking every second. Null during server rendering, so prerendered HTML stays stable. */
export function useNow(): number | null {
  return useSyncExternalStore(subscribeNow, getNow, getServerNow);
}

const getServerOffset = () => 0;

/**
 * "Now" on this customer's Stripe test clock, ticking every second: the browser's time plus the offset of the sandbox
 * clock (see clock.ts). Due times and late credits are decided on this clock, so countdowns use it.
 */
export function useSandboxNow(): number | null {
  const now = useNow();
  const offset = useSyncExternalStore(subscribeClockOffset, getClockOffset, getServerOffset);
  return now == null ? null : now + offset;
}

// ---------- Typed data hooks ----------

export function useWorkspace() {
  const q = useGet<{ workspace: WorkspaceView }>("/api/workspace");
  // Money on every screen follows the workspace's billing currency.
  if (q.data?.workspace) {
    setDisplayCurrency(q.data.workspace.currency);
    setDisplayBoard(tradeWords(q.data.workspace.country).board);
  }
  return { ...q, workspace: q.data?.workspace };
}

export function useBilling(pollMs?: number) {
  const q = useGet<unknown>("/api/billing", { pollMs });
  const billing = useMemo<BillingView | undefined>(() => (q.data ? normalizeBilling(q.data) : undefined), [q.data]);
  return { ...q, billing };
}

export function useJobs(pollMs?: number) {
  const q = useGet<{ jobs: JobView[] }>("/api/jobs", { pollMs });
  return { ...q, jobs: q.data?.jobs };
}

export function useJob(id: string | null, pollMs?: number) {
  const q = useGet<{ job: JobDetailView }>(id ? `/api/jobs/${id}` : null, { pollMs });
  return { ...q, job: q.data?.job };
}

export function useDeskQueue(scope: "mine" | "all" = "mine", pollMs?: number) {
  const q = useGet<DeskQueueResponse>(scope === "all" ? "/api/desk/queue?scope=all" : "/api/desk/queue", { pollMs });
  return { ...q, sheets: q.data?.sheets, recent: q.data?.recent ?? [], scope: q.data?.scope ?? scope };
}

/** Everything the takeoff workspace needs for one sheet (GET /api/sheets/[id]). */
export function useDeskSheet(id: string | null, pollMs?: number) {
  const q = useGet<DeskSheetDetail>(id ? `/api/sheets/${id}` : null, { pollMs });
  return { ...q, detail: q.data };
}

/** GET /api/demo/clock, typed as the Stripe route sends it. */
export function useDemoClock(pollMs?: number) {
  const q = useGet<DemoClock>("/api/demo/clock", { pollMs });
  return { ...q, demo: q.data };
}

export function useClock(pollMs?: number) {
  const q = useGet<unknown>("/api/demo/clock", { pollMs });
  const clock = useMemo(() => (q.data ? normalizeClock(q.data) : undefined), [q.data]);
  return { ...q, clock };
}
