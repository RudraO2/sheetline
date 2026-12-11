// GET /api/billing[?fresh=1] -> { ok: true, ...BillingView, clockNow, trust, warnings, pending, ... }. Owner: Stripe.
// Usage this month (our ledger and Stripe's meter summaries), prepaid sheet credits, Stripe's invoice preview, invoices with
// credit notes, budget alert, trust tier and spending cap, and the Stripe event feed (from our stripe_events table).
// Fast: Stripe reads are cached per workspace (src/lib/stripe/cache.ts) and refreshed in the background; on a cold read the
// optional pieces (preview, meter totals, Stripe's invoice list) wait at most 1.2 s, then come in `pending` and arrive on the
// next poll. ?fresh=1 drops the cache and waits for everything. Reading it also copies new invoices (and, in the background,
// events) from Stripe, so the page is right before the webhook endpoint exists.
import { getBillingView } from "@/lib/stripe/billing";
import { handler, ok, requireWorkspace } from "@/lib/stripe/http";

export const maxDuration = 60; // background refreshes (after()) run within this

export const GET = handler(async (req) => {
  const ws = await requireWorkspace();
  const fresh = new URL(req.url).searchParams.get("fresh") === "1";
  const view = await getBillingView(ws, { fresh });
  return ok({ ...view });
});
