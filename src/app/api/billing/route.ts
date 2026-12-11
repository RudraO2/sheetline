// GET /api/billing[?fresh=1] -> { ok: true, ...BillingView, clockNow, trust, warnings, ... }. Owner: Stripe.
// Usage this month (our ledger and Stripe's meter summaries), prepaid sheet credits, Stripe's invoice preview, invoices with
// credit notes, budget alert, trust tier and spending cap, and the Stripe event feed. Reading it also copies new invoices and
// events from Stripe, so the page is right before the webhook endpoint exists.
import { getBillingView } from "@/lib/stripe/billing";
import { handler, ok, requireWorkspace } from "@/lib/stripe/http";

export const maxDuration = 30;

export const GET = handler(async (req) => {
  const ws = await requireWorkspace();
  const fresh = new URL(req.url).searchParams.get("fresh") === "1";
  const view = await getBillingView(ws, { fresh });
  return ok({ ...view });
});
