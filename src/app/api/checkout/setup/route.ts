// POST /api/checkout/setup { returnTo? } -> { url, sessionId }. Owner: Stripe.
// Stripe-hosted Checkout in setup mode: saves a card for the monthly invoices (3D Secure runs in the browser), nothing is
// charged. Back on the app (?checkout=success&session_id=...) the page calls /api/checkout/complete.
import { createSetupCheckout } from "@/lib/stripe/checkout";
import { baseUrl, handler, ok, readBody, requireWorkspace, returnPath, visitorId } from "@/lib/stripe/http";

export const maxDuration = 30;

export const POST = handler(async (req) => {
  const ws = await requireWorkspace();
  const body = await readBody(req);
  const session = await createSetupCheckout(ws, {
    baseUrl: baseUrl(req),
    path: returnPath(req, body, "/app/billing"),
    visitorId: await visitorId(),
  });
  return ok({ ...session });
});
