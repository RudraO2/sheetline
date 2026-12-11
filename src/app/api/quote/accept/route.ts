// POST /api/quote/accept -> { subscriptionId, quoteId, quoteStatus, alreadyAccepted, via }. Owner: Stripe.
// Accepts the workspace's rate card quote; Stripe turns it into the monthly subscription with the three metered prices.
// Idempotent: a second call returns the existing subscription. Nothing is charged.
import { invalidateBilling } from "@/lib/stripe/cache";
import { handler, ok, requireCustomer, requireWorkspace } from "@/lib/stripe/http";
import { acceptRateCard } from "@/lib/stripe/quote";

export const maxDuration = 60;

export const POST = handler(async () => {
  const ws = await requireWorkspace();
  requireCustomer(ws);
  const result = await acceptRateCard(ws);
  invalidateBilling(ws.id);
  return ok({ ...result });
});
