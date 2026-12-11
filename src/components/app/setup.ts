import type { BillingView, WorkspaceView } from "@/lib/types";

/** Which onboarding steps are finished. Address first (export rule), then the rate card, then a card or a pack. */
export function setupState(ws: WorkspaceView | undefined, billing?: BillingView) {
  const a = ws?.address ?? {};
  const addressDone = !!(ws && ws.companyName && ws.email && a.line1 && a.city && a.postal_code && a.country && a.country !== "IN");
  const quoteStatus = ws?.quote?.status ?? null;
  const quoteDone = quoteStatus === "accepted" || !!ws?.subscriptionId;
  const paymentDone = !!ws?.card?.last4 || (billing?.credits.availableCents ?? 0) > 0 || (ws?.paidInvoices ?? 0) > 0;
  return { addressDone, quoteDone, paymentDone, complete: addressDone && quoteDone && paymentDone };
}
