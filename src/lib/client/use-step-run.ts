"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { errorMessage } from "./api";
import { StepTracker, type StepState } from "./steps";

export type RunPhase = "idle" | "running" | "failed" | "done";

// How many runs are in flight in this tab, so other panels (e.g. "finish processing") can stay out of the way.
let activeRuns = 0;
const runListeners = new Set<() => void>();
function setActive(delta: number) {
  activeRuns = Math.max(0, activeRuns + delta);
  runListeners.forEach((l) => l());
}
const subscribeRuns = (cb: () => void) => {
  runListeners.add(cb);
  return () => {
    runListeners.delete(cb);
  };
};

/** True while any pipeline run is working in this tab. */
export function useAnyRunActive() {
  return useSyncExternalStore(
    subscribeRuns,
    () => activeRuns > 0,
    () => false,
  );
}

/**
 * Runs a multi-step browser job with live step state. `retry()` calls the same function again with the same
 * tracker, so work functions that keep their results in a context object resume where they failed.
 */
export function useStepRun() {
  const [steps, setSteps] = useState<StepState[]>([]);
  const [phase, setPhase] = useState<RunPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const tracker = useRef<StepTracker | null>(null);
  const work = useRef<((t: StepTracker) => Promise<void>) | null>(null);

  const execute = useCallback(async () => {
    const t = tracker.current;
    const fn = work.current;
    if (!t || !fn) return false;
    setPhase("running");
    setError(null);
    setActive(1);
    try {
      await fn(t);
      setPhase("done");
      return true;
    } catch (e) {
      setError(errorMessage(e));
      setPhase("failed");
      return false;
    } finally {
      setActive(-1);
    }
  }, []);

  const start = useCallback(
    (defs: readonly { id: string; label: string }[], fn: (t: StepTracker) => Promise<void>) => {
      tracker.current = new StepTracker(defs, setSteps);
      setSteps(tracker.current.snapshot);
      work.current = fn;
      return execute();
    },
    [execute],
  );

  const reset = useCallback(() => {
    tracker.current = null;
    work.current = null;
    setSteps([]);
    setPhase("idle");
    setError(null);
  }, []);

  // Closing the tab mid-run would leave sheets without drawings; ask first.
  useEffect(() => {
    if (phase !== "running") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [phase]);

  return { steps, phase, error, start, retry: execute, reset };
}
