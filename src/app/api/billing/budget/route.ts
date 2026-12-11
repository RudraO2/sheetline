// POST /api/billing/budget { sheets } -> { alertId, sheets, reason }. Owner: Stripe.
// Monthly sheet budget: a Stripe usage alert (billing.alert.triggered) on the sheets-taken-off meter for this customer,
// also checked in the app. 0 clears the budget. reason explains when Stripe did not create the alert.
import { setBudget } from "@/lib/stripe/billing";
import { handler, ok, readBody, requireWorkspace, RouteError } from "@/lib/stripe/http";

export const maxDuration = 30;

export const POST = handler(async (req) => {
  const ws = await requireWorkspace();
  const body = await readBody(req);
  const sheets = body.sheets === null ? 0 : Number(body.sheets);
  if (!Number.isInteger(sheets) || sheets < 0 || sheets > 100_000) {
    throw new RouteError(400, "sheets must be a whole number from 0 to 100000 (0 removes the budget).", { code: "invalid" });
  }
  const result = await setBudget(ws, sheets);
  return ok({ ...result });
});
