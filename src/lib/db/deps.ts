// Stripe and AI functions the core API calls, behind one object so tests can swap them. Owner: Data.
// Both modules are owned by other engineers and may still be stubs that throw: every call site
// wraps them in try/catch, stores the error and keeps the flow moving.
import "server-only";
import * as stripe from "../stripe";
import * as ai from "../ai";
import type { AiContracts, StripeContracts } from "../contracts";
import type { WorkspaceRow } from "./rows";
import { errorText, withTimeout } from "../domain/util";

export type Deps = { stripe: StripeContracts; ai: AiContracts };

export const defaultDeps: Deps = {
  stripe: {
    stripeCreateCustomerWithClockAndQuote: (i) => stripe.stripeCreateCustomerWithClockAndQuote(i),
    stripeUpdateCustomer: (id, i) => stripe.stripeUpdateCustomer(id, i),
    stripeClockNow: (id) => stripe.stripeClockNow(id),
    stripeRecordUsage: (i) => stripe.stripeRecordUsage(i),
    stripeAvailableCreditCents: (id) => stripe.stripeAvailableCreditCents(id),
    stripeGrantLateCredit: (i) => stripe.stripeGrantLateCredit(i),
  },
  ai: {
    aiSheetIndex: (p, o) => ai.aiSheetIndex(p, o),
    aiAddendumParse: (p, i) => ai.aiAddendumParse(p, i),
    aiChangeSummary: (i) => ai.aiChangeSummary(i),
    aiTakeoffAssist: (i) => ai.aiTakeoffAssist(i),
  },
};

/**
 * "Now" for this customer: the Stripe test clock's frozen time (the demo runs on a test clock).
 * Falls back to the real time if Stripe cannot be reached, and says so in the server log.
 */
export async function clockNow(ws: Pick<WorkspaceRow, "stripe_test_clock_id"> | null, deps: Deps = defaultDeps): Promise<Date> {
  try {
    const d = await withTimeout(Promise.resolve(deps.stripe.stripeClockNow(ws?.stripe_test_clock_id ?? null)), 8000, "Stripe test clock");
    if (d instanceof Date && !Number.isNaN(d.getTime())) return d;
    const parsed = new Date(d as unknown as string);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  } catch (err) {
    console.warn("[data] stripeClockNow failed, using real time:", errorText(err));
  }
  return new Date();
}
