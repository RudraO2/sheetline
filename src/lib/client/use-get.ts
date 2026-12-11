"use client";
// Tiny shared cache for GET routes: every component that reads the same path shares one request and one result.
// Keeps the last good data while refreshing (no flicker), supports polling and manual revalidation after a mutation.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { ApiError, call } from "./api";
import { stabilizeSignedUrls } from "./signed-urls";

export type Snapshot<T> = {
  data: T | undefined;
  error: ApiError | undefined;
  loading: boolean; // true until the first answer (data or error)
  validating: boolean; // a request is in flight
  updatedAt: number;
};

type Entry = { snap: Snapshot<unknown>; listeners: Set<() => void>; inflight: Promise<void> | null };

const store = new Map<string, Entry>();
const EMPTY: Snapshot<never> = { data: undefined, error: undefined, loading: true, validating: false, updatedAt: 0 };
const IDLE: Snapshot<never> = { data: undefined, error: undefined, loading: false, validating: false, updatedAt: 0 };

function entry(key: string): Entry {
  let e = store.get(key);
  if (!e) {
    e = { snap: EMPTY, listeners: new Set(), inflight: null };
    store.set(key, e);
  }
  return e;
}

function patch(key: string, next: Partial<Snapshot<unknown>>) {
  const e = entry(key);
  e.snap = { ...e.snap, ...next };
  e.listeners.forEach((l) => l());
}

/** Fetches a GET path again and updates everyone reading it. Concurrent calls share one request. */
export function revalidate(key: string): Promise<void> {
  const e = entry(key);
  if (e.inflight) return e.inflight;
  patch(key, { validating: true });
  e.inflight = call("GET", key)
    .then(
      (data) => patch(key, { data: stabilizeSignedUrls(data), error: undefined, loading: false, validating: false, updatedAt: Date.now() }),
      (err: unknown) =>
        patch(key, {
          error: err instanceof ApiError ? err : new ApiError(err instanceof Error ? err.message : String(err), 0, null),
          loading: false,
          validating: false,
        }),
    )
    .finally(() => {
      e.inflight = null;
    });
  return e.inflight;
}

/** Revalidates every cached path that starts with the prefix, e.g. "/api/jobs". */
export function revalidatePrefix(prefix: string) {
  const keys = [...store.keys()].filter((k) => k.startsWith(prefix));
  return Promise.all(keys.map((k) => revalidate(k)));
}

/** Replaces cached data without a request (after a mutation that returned the fresh object). */
export function setCache(key: string, data: unknown) {
  patch(key, { data, error: undefined, loading: false, updatedAt: Date.now() });
}

export function useGet<T>(key: string | null, opts: { pollMs?: number } = {}) {
  const { pollMs } = opts;
  const subscribe = useCallback(
    (cb: () => void) => {
      if (!key) return () => {};
      const e = entry(key);
      e.listeners.add(cb);
      return () => {
        e.listeners.delete(cb);
      };
    },
    [key],
  );
  const getSnapshot = useCallback(() => (key ? entry(key).snap : IDLE), [key]);
  const getServerSnapshot = useCallback(() => (key ? EMPTY : IDLE), [key]);
  const snap = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot) as Snapshot<T>;

  useEffect(() => {
    if (!key) return;
    void revalidate(key);
    if (!pollMs) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void revalidate(key);
    }, pollMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") void revalidate(key);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key, pollMs]);

  const refresh = useCallback(() => (key ? revalidate(key) : Promise.resolve()), [key]);
  return { ...snap, refresh };
}
