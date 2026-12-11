// In-memory caches for Stripe reads (per server instance). Owner: Stripe.
// Stripe calls from this sandbox take 0.6-2.5 s each (an events.list page 4-16 s), so the read routes (/api/billing,
// /api/demo/clock, /api/workspace) keep slow-changing Stripe objects here with a stale-while-revalidate rule, and anything
// that changes billing state calls invalidateBilling so the next read is fresh. Webhooks invalidate the instance they hit;
// other instances catch up within a TTL.
import "server-only";
import { after } from "next/server";

/** Coalesces concurrent /api/billing reads (several components ask at once). */
export const BILLING_TTL_MS = 4000;
export const billingCache = new Map<string, { at: number; promise: Promise<unknown> }>();
/** When the event feed was last pulled from the Events API, per workspace (billing.refreshEventFeed). */
export const lastEventPull = new Map<string, number>();

type Slot = { at: number; has: boolean; value: unknown; loading: Promise<unknown> | null };
const slots = new Map<string, Slot>();
/** Bumped by invalidateBilling: a load that started before the bump does not write its (old) answer. */
const generations = new Map<string, number>();
const generation = (scope: string) => generations.get(scope) ?? 0;

export function invalidateBilling(workspaceId: string): void {
  billingCache.delete(workspaceId);
  lastEventPull.delete(workspaceId);
  generations.set(workspaceId, generation(workspaceId) + 1);
  const prefix = `${workspaceId}:`;
  for (const key of slots.keys()) if (key.startsWith(prefix)) slots.delete(key);
}

/** True while no invalidateBilling(scope) happened since `gen` was read. Background writers check it before writing. */
export function stillCurrent(scope: string, gen: number): boolean {
  return generation(scope) === gen;
}
export const currentGeneration = generation;

/**
 * Keeps work running after the response: inside a request, `after()` holds the function open until it settles (Vercel
 * included); outside one (scripts) it just runs. Errors are logged, never thrown.
 */
export function background(label: string, work: Promise<unknown> | (() => Promise<unknown>)): void {
  const run = () =>
    (typeof work === "function" ? work() : work).catch((err: unknown) =>
      console.warn(`[stripe] ${label} (background) failed:`, err instanceof Error ? err.message : err),
    );
  try {
    after(run);
  } catch {
    void run();
  }
}

function load<T>(scope: string, key: string, loader: () => Promise<T>): Promise<T> {
  const current = slots.get(key);
  if (current?.loading) return current.loading as Promise<T>;
  const gen = generation(scope);
  const p: Promise<T> = loader().then((value) => {
    if (generation(scope) === gen) slots.set(key, { at: Date.now(), has: true, value, loading: null });
    return value;
  });
  const clear = () => {
    const s = slots.get(key);
    if (s?.loading === p) s.loading = null;
  };
  p.then(clear, clear);
  slots.set(key, { ...(current ?? { at: 0, has: false, value: undefined }), loading: p });
  return p;
}

export type SwrOptions<T> = {
  /** Age after which the value is refreshed (in the background when a value exists). A function can look at the value. */
  ttlMs: number | ((value: T) => number);
  /** With no value yet: wait this long for the load, then answer undefined (the load keeps running and fills the cache). */
  waitMs?: number;
};

/**
 * Stale-while-revalidate read of one slow value, cached per scope (workspace id) and name.
 * - younger than ttlMs: the cached value, no call
 * - older: the cached value at once, plus one refresh in the background (the next read gets it)
 * - none yet: the load's answer; with waitMs, undefined if the load takes longer (it keeps going for the next read)
 * A failed load rejects (callers turn it into a warning) and leaves the old value in place.
 */
export async function swr<T>(scope: string, name: string, opts: SwrOptions<T>, loader: () => Promise<T>): Promise<T | undefined> {
  const key = `${scope}:${name}`;
  const slot = slots.get(key);
  if (slot?.has) {
    const value = slot.value as T;
    const ttl = typeof opts.ttlMs === "function" ? opts.ttlMs(value) : opts.ttlMs;
    if (Date.now() - slot.at >= ttl && !slot.loading) background(`refresh ${name}`, load(scope, key, loader));
    return value;
  }
  const p = load(scope, key, loader);
  if (opts.waitMs === undefined) return p;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ late: true }>((resolve) => {
    timer = setTimeout(() => resolve({ late: true }), opts.waitMs);
  });
  const settled = p.then(
    (value) => ({ late: false as const, ok: true as const, value }),
    (error: unknown) => ({ late: false as const, ok: false as const, error }),
  );
  try {
    const first = await Promise.race([settled, timeout]);
    if (first.late) {
      background(`load ${name}`, p);
      return undefined;
    }
    if (!first.ok) throw first.error;
    return first.value;
  } finally {
    clearTimeout(timer);
  }
}

/** The cached value only (no Stripe call), or undefined. */
export function peek<T>(scope: string, name: string): T | undefined {
  const slot = slots.get(`${scope}:${name}`);
  return slot?.has ? (slot.value as T) : undefined;
}
