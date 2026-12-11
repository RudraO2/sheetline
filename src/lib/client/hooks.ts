"use client";
import { useMemo, useSyncExternalStore } from "react";
import type { BillingView, DeskSheetView, JobDetailView, JobView, WorkspaceView } from "@/lib/types";
import { normalizeBilling, normalizeClock } from "./api";
import { useGet } from "./use-get";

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

// ---------- Typed data hooks ----------

export function useWorkspace() {
  const q = useGet<{ workspace: WorkspaceView }>("/api/workspace");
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

export function useDeskQueue(pollMs?: number) {
  const q = useGet<{ sheets: DeskSheetView[] }>("/api/desk/queue", { pollMs });
  return { ...q, sheets: q.data?.sheets };
}

export function useClock(pollMs?: number) {
  const q = useGet<unknown>("/api/demo/clock", { pollMs });
  const clock = useMemo(() => (q.data ? normalizeClock(q.data) : undefined), [q.data]);
  return { ...q, clock };
}
