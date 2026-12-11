// Monthly sheet budget: a Stripe usage alert on the sheets_taken_off meter for one customer. Owner: Stripe.
// Kept apart from billing.ts so the webhook sync can renew alerts without importing the billing page code.
import "server-only";
import { stripe, stripeErrorMessage } from "./client";
import { catalog } from "./catalog";
import { BUDGET_RENEWED_TYPE, recordEventRow, updateWorkspace, type WorkspaceRow } from "./store";

function alertTitle(ws: WorkspaceRow, sheets: number): string {
  return `Sheetline budget: ${sheets} sheets taken off this month (${ws.company_name})`.slice(0, 100);
}

export async function archiveAlert(alertId: string | null): Promise<void> {
  if (!alertId) return;
  await stripe()
    .billing.alerts.archive(alertId)
    .catch((err) => console.warn("[stripe] alert archive failed", alertId, stripeErrorMessage(err)));
}

/** Creates the usage alert. Never throws: a Stripe failure comes back as a reason, and the app still checks the budget itself. */
export async function createAlert(ws: WorkspaceRow, sheets: number): Promise<{ id: string | null; reason: string | null }> {
  if (!ws.stripe_customer_id) return { id: null, reason: "Billing is not set up yet, so only the in-app check runs." };
  try {
    const alert = await stripe().billing.alerts.create({
      alert_type: "usage_threshold",
      title: alertTitle(ws, sheets),
      usage_threshold: {
        gte: sheets,
        meter: catalog.meters.sheets_taken_off,
        recurrence: "one_time",
        filters: [{ type: "customer", customer: ws.stripe_customer_id }],
      },
    });
    return { id: alert.id, reason: null };
  } catch (err) {
    return { id: null, reason: `Stripe did not create the usage alert (${stripeErrorMessage(err)}). The budget is still checked in the app.` };
  }
}

/**
 * Stripe usage alerts fire once ("one_time" is the only recurrence), so after a month closes the alert is replaced
 * with a fresh one for the new month.
 */
export async function renewBudgetAlert(ws: WorkspaceRow): Promise<string | null> {
  if (!ws.budget_sheets) return null;
  await archiveAlert(ws.stripe_alert_id);
  const created = await createAlert(ws, ws.budget_sheets);
  await updateWorkspace(ws.id, { stripe_alert_id: created.id });
  ws.stripe_alert_id = created.id;
  return created.id;
}

/**
 * Renews the budget alert once per closed month. The month's invoice id is the lock: the webhook and the demo console
 * can both see the new invoice, and only the first one to write the feed row renews the alert.
 */
export async function renewBudgetAlertForNewMonth(ws: WorkspaceRow, invoiceId: string): Promise<string | null> {
  if (!ws.budget_sheets || !ws.stripe_customer_id) return null;
  const { inserted } = await recordEventRow({
    id: `sl_budget_${ws.id}_${invoiceId}`,
    type: BUDGET_RENEWED_TYPE,
    workspaceId: ws.id,
    summary: `Budget alert renewed for the new month: ${ws.budget_sheets} sheets`,
    payload: { invoice: invoiceId, sheets: ws.budget_sheets },
  });
  if (!inserted) return ws.stripe_alert_id;
  return renewBudgetAlert(ws);
}
