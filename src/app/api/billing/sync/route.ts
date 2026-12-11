// POST /api/billing/sync -> { workspace, trial, subscription, invoices, errors }. Owner: Stripe.
// Pull reconciliation of this workspace with Stripe, the same rules the webhook applies: quote and subscription status,
// the default card (newest saved card if none is set) and the free trial once per card, pack purchases, invoices with the
// trust tier and spending cap, credit grants and credit notes. For when a webhook is late or missing (local dev has no public
// URL); the Checkout return page uses /api/checkout/complete instead. The event feed refreshes in the background.
import { syncWorkspaceFromStripe } from "@/lib/stripe/sync";
import { handler, ok, requireCustomer, requireWorkspace } from "@/lib/stripe/http";
import { toWorkspaceView } from "@/lib/db/workspaces";
import type { WorkspaceRow as DbWorkspaceRow } from "@/lib/db/rows";

export const maxDuration = 60;

export const POST = handler(async () => {
  const ws = await requireWorkspace();
  requireCustomer(ws);
  const r = await syncWorkspaceFromStripe(ws.id);
  const fresh = r.workspace ?? ws;
  return ok({
    workspace: toWorkspaceView(fresh as unknown as DbWorkspaceRow), // same table row; the Stripe layer types fewer columns
    trial: r.trial,
    subscription: r.subscription ? { id: r.subscription.id, status: r.subscription.status } : null,
    invoices: r.invoices.length,
    grants: r.grants.length,
    errors: r.errors,
  });
});
