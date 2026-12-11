// Cached Stripe reads shared by the read routes (/api/billing, /api/demo/clock, /api/workspace). Owner: Stripe.
// Money decisions (submit's prepaid check, deliver, late credits, month close) keep calling Stripe directly; these caches
// only feed what the pages show. Everything here is dropped by invalidateBilling(workspaceId).
import "server-only";
import type Stripe from "stripe";
import { swr } from "./cache";
import { retrieveClock, retrieveSubscription, subscriptionPeriod, type Period } from "./core";
import type { WorkspaceRow } from "./store";

type WsRef = Pick<WorkspaceRow, "id" | "stripe_test_clock_id" | "stripe_subscription_id">;

/** A frozen test clock only moves when the app advances it (close month, which invalidates), so it is safe to keep a while. */
const CLOCK_TTL_MS = 20_000;
/** While Stripe moves the clock, re-read it often so the demo console sees it finish. */
const CLOCK_MOVING_TTL_MS = 2_000;
/** The subscription's status and period change at month close (invalidated) or by webhook (invalidated). */
const SUBSCRIPTION_TTL_MS = 30_000;

export const LIVE_SUBSCRIPTION = new Set(["active", "trialing", "past_due", "unpaid", "incomplete"]);

/** The workspace's test clock: null when it has none (or it was deleted); undefined when waitMs passed before Stripe answered. */
export async function cachedClock(ws: WsRef, waitMs?: number): Promise<Stripe.TestHelpers.TestClock | null | undefined> {
  const clockId = ws.stripe_test_clock_id;
  if (!clockId) return null;
  return swr<Stripe.TestHelpers.TestClock | null>(
    ws.id,
    `clock:${clockId}`,
    { ttlMs: (c) => (c?.status === "advancing" ? CLOCK_MOVING_TTL_MS : CLOCK_TTL_MS), waitMs },
    () => retrieveClock(clockId),
  );
}

/**
 * "Now" for this workspace for display: the test clock's frozen time, else real time (also when Stripe is down or takes longer
 * than waitMs on a cold read; the same 8 s limit db/deps.clockNow uses).
 */
export async function cachedClockNow(ws: WsRef, waitMs = 8000): Promise<Date> {
  const clock = await cachedClock(ws, waitMs).catch(() => undefined);
  return clock ? new Date(clock.frozen_time * 1000) : new Date();
}

export async function cachedSubscription(ws: WsRef, waitMs?: number): Promise<Stripe.Subscription | null | undefined> {
  const subId = ws.stripe_subscription_id;
  if (!subId) return null;
  return swr<Stripe.Subscription | null>(ws.id, `sub:${subId}`, { ttlMs: SUBSCRIPTION_TTL_MS, waitMs }, () => retrieveSubscription(subId));
}

export function livePeriod(sub: Stripe.Subscription | null | undefined): Period | null {
  return sub && LIVE_SUBSCRIPTION.has(sub.status) ? subscriptionPeriod(sub) : null;
}
