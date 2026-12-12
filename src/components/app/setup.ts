import type { BillingView, WorkspaceView } from "@/lib/types";
import { postalOptional } from "@/lib/domain/locale";

/** Which onboarding steps are finished. Address first (export rule), then the rate card, then a card or a pack. */
export function setupState(ws: WorkspaceView | undefined, billing?: BillingView) {
  const a = ws?.address ?? {};
  // Countries without postcodes (the UAE, Hong Kong, ...) are complete without one.
  const addressDone = !!(
    ws && ws.companyName && ws.email && a.line1 && a.city && (a.postal_code || postalOptional(a.country)) && a.country && a.country !== "IN"
  );
  const quoteStatus = ws?.quote?.status ?? null;
  const quoteDone = quoteStatus === "accepted" || !!ws?.subscriptionId;
  const paymentDone = !!ws?.card?.last4 || (billing?.credits.availableCents ?? 0) > 0 || (ws?.paidInvoices ?? 0) > 0;
  return { addressDone, quoteDone, paymentDone, complete: addressDone && quoteDone && paymentDone };
}
