// POST /api/workspace/stripe-retry -> { workspace } after creating the Stripe customer, test clock and quote.
// Used by onboarding when /start redirected with ?setup_error=1. Owner: Data.
import { fail, ok, route, sessionWorkspace } from "@/lib/domain/http";
import { setupStripe, toWorkspaceView } from "@/lib/db/workspaces";

export const POST = route(async () => {
  const ws = await sessionWorkspace();
  if (ws.stripe_customer_id) return ok({ workspace: toWorkspaceView(ws), alreadySetUp: true });
  const res = await setupStripe(ws);
  if (!res.ok) {
    return fail(502, "Billing setup with Stripe failed again. Try once more in a minute.", {
      code: "stripe_setup_failed",
      detail: res.error,
      workspace: toWorkspaceView(res.ws),
    });
  }
  return ok({ workspace: toWorkspaceView(res.ws), alreadySetUp: false });
});
