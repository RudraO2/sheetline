// Short in-memory cache for the billing view (several components ask for /api/billing at once). Owner: Stripe.
// Per server instance only; anything that changes billing state calls invalidateBilling so the next read is fresh.
import "server-only";

export const BILLING_TTL_MS = 4000;

export const billingCache = new Map<string, { at: number; promise: Promise<unknown> }>();
export const lastEventPull = new Map<string, number>();

export function invalidateBilling(workspaceId: string): void {
  billingCache.delete(workspaceId);
  lastEventPull.delete(workspaceId);
}
