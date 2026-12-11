// Demo console: the customer's Stripe test clock. Owner: Stripe. Sandbox only (the Stripe client refuses live keys).
// GET  /api/demo/clock -> { clock: { id, status, frozenTime }, period: { start, end }, clockNow, subscription, lastInvoice,
//                          canCloseMonth, reason }
// POST /api/demo/clock { action: "close_month" } -> the same, plus { closedPeriod, invoice, trust, steps, warnings, seconds,
//                          finished }. Moves the clock past the billing period end so Stripe invoices the month, applies the
//                          credits and charges the saved card (60-120 s), then updates the app from Stripe.
import { closeMonth, clockStatus } from "@/lib/stripe/demo";
import { handler, ok, readBody, requireWorkspace, RouteError } from "@/lib/stripe/http";

export const maxDuration = 300;

/** Stop waiting a little before maxDuration so the answer always gets out. */
const CLOSE_BUDGET_MS = 270_000;

export const GET = handler(async () => {
  const ws = await requireWorkspace();
  return ok({ ...(await clockStatus(ws)) });
});

export const POST = handler(async (req) => {
  const ws = await requireWorkspace();
  const body = await readBody(req);
  if (body.action !== "close_month") {
    throw new RouteError(400, 'Unknown action. Send { "action": "close_month" }.', { code: "invalid" });
  }
  const result = await closeMonth(ws, { budgetMs: CLOSE_BUDGET_MS });
  return ok({ ...result });
});
