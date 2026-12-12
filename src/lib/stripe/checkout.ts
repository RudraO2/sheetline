// Stripe-hosted Checkout (save a card, buy a 50-sheet pack), the return page sync, and the customer portal. Owner: Stripe.
// Cards only, in the workspace currency, on the workspace's own Stripe customer (US address set at onboarding). Checkout runs 3D Secure in the browser.
import "server-only";
import type Stripe from "stripe";
import { PACK_SHEETS, formatMoney, rateCard, toCurrency } from "../domain/pricing";
import { postalOptional } from "../domain/locale";
import { stripe, stripeErrorCode } from "./client";
import { catalog, packPriceId } from "./catalog";
import { invalidateBilling } from "./cache";
import { RouteError } from "./http";
import { processCheckoutSession, type CheckoutOutcome } from "./sync";
import type { WorkspaceRow } from "./store";

export const MAX_PACKS = 10;

/**
 * Export rule (docs/SPEC.md): name, email and a full billing address outside India before any payment. The address on the
 * Stripe customer is the one from onboarding; Checkout does not overwrite it (no customer_update).
 */
export function assertReadyToPay(ws: WorkspaceRow): string {
  if (!ws.stripe_customer_id) {
    throw new RouteError(409, "Billing is not set up for this workspace yet. Retry billing setup on the onboarding page.", { code: "no_customer" });
  }
  const a = ws.address ?? {};
  if (!ws.company_name || !ws.email || !a.line1 || !a.city || !a.country || (!a.postal_code && !postalOptional(a.country))) {
    throw new RouteError(409, "Add the company name, billing email and full billing address first. Stripe needs them on every export payment.", {
      code: "address_required",
    });
  }
  if (a.country.toUpperCase() === "IN") {
    throw new RouteError(409, "Sheetline bills customers outside India only. Change the billing address to one outside India.", { code: "india_not_supported" });
  }
  return ws.stripe_customer_id;
}

/** Cards only: the sandbox's "cards only" payment method configuration (no Apple Pay, Google Pay or Link), else a card filter. */
function cardsOnly(): Pick<Stripe.Checkout.SessionCreateParams, "payment_method_configuration" | "allowed_payment_method_types"> {
  return catalog.paymentMethodConfigurationId
    ? { payment_method_configuration: catalog.paymentMethodConfigurationId }
    : { allowed_payment_method_types: ["card"] };
}

function urls(baseUrl: string, path: string) {
  return {
    success_url: `${baseUrl}${path}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl}${path}?checkout=cancel`,
  };
}

export type CheckoutStart = { url: string; sessionId: string };

/** Setup mode: saves a card for the monthly invoices. Nothing is charged. The trial is added when the session completes. */
export async function createSetupCheckout(ws: WorkspaceRow, opts: { baseUrl: string; path: string; visitorId: string }): Promise<CheckoutStart> {
  const customer = assertReadyToPay(ws);
  const metadata = { workspace_id: ws.id, kind: "setup", visitor_id: opts.visitorId, app: "sheetline" };
  const session = await stripe().checkout.sessions.create({
    mode: "setup",
    customer,
    currency: toCurrency(ws.currency),
    client_reference_id: ws.id,
    ...urls(opts.baseUrl, opts.path),
    billing_address_collection: "required",
    locale: "en",
    custom_text: {
      submit: { message: "Your card is saved for Sheetline's monthly takeoff invoices. Nothing is charged today." },
    },
    setup_intent_data: { description: "Card for Sheetline takeoff invoices", metadata },
    metadata,
    ...cardsOnly(),
  });
  if (!session.url) throw new Error("Stripe did not return a Checkout page URL.");
  return { url: session.url, sessionId: session.id };
}

/**
 * Payment mode: buys 50-sheet packs ($250 each). The card is saved for later invoices (setup_future_usage) and Stripe
 * emails a paid invoice as the receipt. The pack becomes a paid credit grant when the session completes.
 */
export async function createPackCheckout(
  ws: WorkspaceRow,
  opts: { baseUrl: string; path: string; visitorId: string; packs: number },
): Promise<CheckoutStart & { packs: number; amountCents: number }> {
  const customer = assertReadyToPay(ws);
  const packs = Math.min(MAX_PACKS, Math.max(1, Math.floor(opts.packs)));
  const currency = toCurrency(ws.currency);
  const amountCents = packs * rateCard(currency).packCents;
  const what = packs > 1 ? `${packs} x ${PACK_SHEETS}-sheet packs` : `${PACK_SHEETS}-sheet pack`;
  const description = `Sheetline: ${what} of prepaid sheet credits`;
  const metadata = { workspace_id: ws.id, kind: "pack", packs: String(packs), currency, visitor_id: opts.visitorId, app: "sheetline" };
  const session = await stripe().checkout.sessions.create({
    mode: "payment",
    customer,
    client_reference_id: ws.id,
    // The pack price in the workspace's currency (one price per currency, lookup key sl_pack_50[_gbp]).
    line_items: [{ price: packPriceId(currency), quantity: packs }],
    ...urls(opts.baseUrl, opts.path),
    billing_address_collection: "required",
    adaptive_pricing: { enabled: false },
    locale: "en",
    custom_text: {
      submit: {
        message: `${formatMoney(amountCents, currency)} becomes prepaid sheet credits for Sheetline takeoff work. They are used on your monthly invoices before your card is charged.`,
      },
    },
    invoice_creation: {
      enabled: true,
      invoice_data: {
        description: `Prepaid sheet credits for Sheetline drywall and paint takeoffs: ${what}.`,
        footer: "Credits apply only to Sheetline takeoff charges on your monthly invoices.",
        metadata,
      },
    },
    payment_intent_data: { setup_future_usage: "off_session", description, metadata },
    metadata,
    ...cardsOnly(),
  });
  if (!session.url) throw new Error("Stripe did not return a Checkout page URL.");
  return { url: session.url, sessionId: session.id, packs, amountCents };
}

/**
 * The return page: applies the finished session (card as invoice default, trial, pack credits) without waiting for the
 * webhook. Idempotent with the webhook. 404 when the session belongs to someone else.
 */
export async function completeCheckout(ws: WorkspaceRow, sessionId: string): Promise<CheckoutOutcome> {
  if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(sessionId)) {
    throw new RouteError(400, "That is not a Stripe Checkout session id.", { code: "bad_session_id" });
  }
  let outcome: CheckoutOutcome;
  try {
    outcome = await processCheckoutSession(sessionId, ws);
  } catch (err) {
    if (stripeErrorCode(err) === "resource_missing") throw new RouteError(404, "Stripe has no Checkout session with that id.", { code: "not_found" });
    throw err;
  }
  if (!outcome.owned) throw new RouteError(404, "This Checkout session does not belong to your workspace.", { code: "not_yours" });
  invalidateBilling(ws.id);
  return outcome;
}

/** Stripe customer portal: invoice history and card update (no plan changes; usage prices cannot be changed there). */
export async function createPortalSession(ws: WorkspaceRow, baseUrl: string): Promise<{ url: string }> {
  if (!ws.stripe_customer_id) {
    throw new RouteError(409, "Billing is not set up for this workspace yet. Retry billing setup on the onboarding page.", { code: "no_customer" });
  }
  const session = await stripe().billingPortal.sessions.create({
    customer: ws.stripe_customer_id,
    return_url: `${baseUrl}/app/billing`,
    locale: "en",
    ...(catalog.portalConfigurationId ? { configuration: catalog.portalConfigurationId } : {}),
  });
  return { url: session.url };
}
