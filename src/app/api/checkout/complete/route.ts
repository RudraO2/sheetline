// POST /api/checkout/complete { sessionId } -> { mode, kind, status, paymentStatus, card, trial, pack }. Owner: Stripe.
// Called by the return page after Stripe Checkout. Applies the session without waiting for the webhook: the card becomes the
// invoice default, the free trial is added once per card, a pack becomes prepaid sheet credits. Safe to call twice.
import { completeCheckout } from "@/lib/stripe/checkout";
import { handler, ok, readBody, requireWorkspace, RouteError } from "@/lib/stripe/http";

export const maxDuration = 30;

export const POST = handler(async (req) => {
  const ws = await requireWorkspace();
  const body = await readBody(req);
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  if (!sessionId) throw new RouteError(400, "sessionId is required.", { code: "invalid" });
  const outcome = await completeCheckout(ws, sessionId);
  return ok({ ...outcome });
});
