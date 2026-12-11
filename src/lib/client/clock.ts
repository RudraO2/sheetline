// Sandbox time. Each demo customer runs on a Stripe test clock, so "now" for due times and late credits is the clock's
// time, not the wall clock. Any API answer that carries clockNow (workspace, submit, expire, demo clock) updates the
// offset here, and countdowns add it to the browser's time. Browser only.
//
// A test clock is frozen: every request returns the same time until the clock is advanced. We keep the offset from the
// first time we saw a frozen value, so sandbox time ticks forward with real time instead of jumping back on each fetch.

let offsetMs = 0;
let known = false;
let lastSeen: number | null = null;
const listeners = new Set<() => void>();

/** Records the sandbox time the server reported at `receivedAt` (browser ms). */
export function noteClockNow(iso: unknown, receivedAt = Date.now()) {
  if (typeof iso !== "string" || !iso) return;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return;
  if (known && lastSeen === t) return; // same frozen time as before: keep ticking from the first sighting
  lastSeen = t;
  const next = t - receivedAt;
  // Ignore jitter from request latency and real-time fallbacks (no test clock: the server answers with its own now).
  if (known && Math.abs(next - offsetMs) < 90_000) return;
  offsetMs = next;
  known = true;
  listeners.forEach((l) => l());
}

export function subscribeClockOffset(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export const getClockOffset = () => offsetMs;
export const clockKnown = () => known;
