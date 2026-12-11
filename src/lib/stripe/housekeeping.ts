// Sandbox housekeeping: test clocks that no workspace uses any more. Owner: Stripe.
import "server-only";
import { db } from "../db/client";
import { stripe, stripeErrorMessage } from "./client";
import { nowSec } from "./core";

/**
 * Deletes test clocks that no workspace points at (left over from resets, scripts or failed set-ups), older than 15 minutes
 * so a clock being created right now is never touched. Deleting a clock deletes its customers and subscriptions.
 * Returns how many clocks were deleted.
 */
export async function cleanupStaleClocks(max = 25): Promise<number> {
  const s = stripe();
  const { data, error } = await db().from("workspaces").select("stripe_test_clock_id").not("stripe_test_clock_id", "is", null);
  if (error) throw new Error(`Could not read workspaces: ${error.message}`);
  const inUse = new Set(((data as { stripe_test_clock_id: string }[] | null) ?? []).map((r) => r.stripe_test_clock_id));
  let removed = 0;
  for await (const clock of s.testHelpers.testClocks.list({ limit: 100 })) {
    if (removed >= max) break;
    if (inUse.has(clock.id) || nowSec() - clock.created < 15 * 60) continue;
    try {
      await s.testHelpers.testClocks.del(clock.id);
      removed++;
    } catch (err) {
      console.warn("[stripe] could not delete test clock", clock.id, stripeErrorMessage(err));
    }
  }
  return removed;
}

/** Deletes one test clock (and with it the customer and subscription on it). Never throws. */
export async function deleteClockQuietly(clockId: string | null): Promise<boolean> {
  if (!clockId) return false;
  try {
    await stripe().testHelpers.testClocks.del(clockId);
    return true;
  } catch (err) {
    console.warn("[stripe] test clock delete failed", clockId, stripeErrorMessage(err));
    return false;
  }
}
