// POST /api/portal -> { url }. Owner: Stripe.
// Stripe customer portal for this customer: invoice history and the card used for invoices. Returns to /app/billing.
import { createPortalSession } from "@/lib/stripe/checkout";
import { baseUrl, handler, ok, requireWorkspace } from "@/lib/stripe/http";

export const maxDuration = 30;

export const POST = handler(async (req) => {
  const ws = await requireWorkspace();
  const session = await createPortalSession(ws, baseUrl(req));
  return ok({ ...session });
});
