// POST /api/checkout/pack { packs?: number, returnTo? } -> { url, sessionId, packs, amountCents }. Owner: Stripe.
// Stripe-hosted Checkout in payment mode for 50-sheet packs ($250 each, 1-10 per purchase). On completion each pack becomes
// a paid credit grant (prepaid sheet credits) and the card is saved for later invoices.
import { createPackCheckout, MAX_PACKS } from "@/lib/stripe/checkout";
import { baseUrl, handler, ok, readBody, requireWorkspace, returnPath, RouteError, visitorId } from "@/lib/stripe/http";

export const maxDuration = 30;

export const POST = handler(async (req) => {
  const ws = await requireWorkspace();
  const body = await readBody(req);
  const packs = body.packs === undefined || body.packs === null ? 1 : Number(body.packs);
  if (!Number.isInteger(packs) || packs < 1 || packs > MAX_PACKS) {
    throw new RouteError(400, `packs must be a whole number from 1 to ${MAX_PACKS}.`, { code: "invalid" });
  }
  const session = await createPackCheckout(ws, {
    baseUrl: baseUrl(req),
    path: returnPath(req, body, "/app/billing"),
    visitorId: await visitorId(),
    packs,
  });
  return ok({ ...session });
});
