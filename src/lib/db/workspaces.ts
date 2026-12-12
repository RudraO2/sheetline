// Workspaces: demo creation with Stripe setup, profile updates, WorkspaceView mapping. Owner: Data. Server only.
import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "./client";
import { defaultDeps, type Deps } from "./deps";
import type { WorkspaceRow } from "./rows";
import type { Address, WorkspaceView } from "../types";
import { PERSONAS, demoEmail, type PersonaKey } from "../domain/demo";
import { addressFormat, currencyForCountry, isAllowedCountry, postalOptional, unitSystemForCountry, type UnitSystem } from "../domain/locale";
import { stripeRateCardForCurrency } from "../stripe";
import { HttpError, errorText, withTimeout } from "../domain/util";

export async function getWorkspace(id: string | null | undefined): Promise<WorkspaceRow | null> {
  if (!id) return null;
  const { data, error } = await db().from("workspaces").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(`workspace lookup failed: ${error.message}`);
  return (data as WorkspaceRow | null) ?? null;
}

/** The workspace of this session, or 401 with a message that tells the visitor how to start again. */
export async function requireWorkspace(id: string | null | undefined): Promise<WorkspaceRow> {
  const ws = await getWorkspace(id);
  if (!ws) {
    throw new HttpError(401, "Your demo session has ended. Open the home page and pick a demo company to start again.", {
      code: "no_session",
    });
  }
  return ws;
}

export function toWorkspaceView(ws: WorkspaceRow): WorkspaceView {
  return {
    id: ws.id,
    companyName: ws.company_name,
    contactName: ws.contact_name,
    email: ws.email,
    address: ws.address ?? {},
    status: ws.status,
    tier: ws.tier,
    thresholdCapCents: ws.threshold_cap_cents,
    budgetSheets: ws.budget_sheets,
    stripeCustomerId: ws.stripe_customer_id,
    stripeTestClockId: ws.stripe_test_clock_id,
    quote: { id: ws.stripe_quote_id, status: ws.quote_status, pdfUrl: ws.quote_pdf_url },
    subscriptionId: ws.stripe_subscription_id,
    card: ws.card_brand || ws.card_last4 ? { brand: ws.card_brand, last4: ws.card_last4 } : null,
    trialGranted: ws.trial_granted,
    paidInvoices: ws.paid_invoices,
    country: (ws.address?.country ?? "US").toUpperCase(),
    currency: (ws.currency ?? "usd").toLowerCase(),
    unitSystem: ws.unit_system === "metric" ? "metric" : "imperial",
    persona: ws.persona ?? null,
  };
}

/**
 * A full address Stripe can use for an export invoice: street, city, 2-letter country outside India, and a postal code
 * where the country uses one (the UAE, Hong Kong, Qatar and others have none: postal_code is then "").
 */
export function completeAddress(a: Partial<Address> | null | undefined): Address | null {
  if (!a?.line1 || !a.city || !a.country || !isAllowedCountry(a.country)) return null;
  if (!a.postal_code && !postalOptional(a.country)) return null;
  return {
    line1: a.line1,
    ...(a.line2 ? { line2: a.line2 } : {}),
    city: a.city,
    state: a.state ?? "",
    postal_code: a.postal_code ?? "",
    country: a.country.toUpperCase(),
  };
}

/** Creates the Stripe customer, test clock and rate card quote for a workspace. Stores the ids, or the error. */
export async function setupStripe(ws: WorkspaceRow, deps: Deps = defaultDeps): Promise<{ ok: true; ws: WorkspaceRow } | { ok: false; ws: WorkspaceRow; error: string }> {
  const address = completeAddress(ws.address);
  if (!address) {
    const msg = "Add a full billing address (street, city, postal code, country) before we set up billing.";
    const updated = await patchWorkspace(ws.id, { stripe_setup_error: msg });
    return { ok: false, ws: updated, error: msg };
  }
  try {
    const res = await withTimeout(
      deps.stripe.stripeCreateCustomerWithClockAndQuote({
        workspaceId: ws.id,
        companyName: ws.company_name,
        contactName: ws.contact_name,
        email: ws.email,
        address,
        currency: ws.currency,
      }),
      45_000,
      "Stripe setup",
    );
    if (!res?.customerId) throw new Error("Stripe setup returned no customer id");
    const updated = await patchWorkspace(ws.id, {
      stripe_customer_id: res.customerId,
      stripe_test_clock_id: res.testClockId ?? null,
      stripe_quote_id: res.quoteId ?? null,
      quote_pdf_url: res.quotePdfUrl ?? null,
      // The Stripe engineer's quote flow may have already moved these on (webhooks); only fill gaps.
      quote_status: ws.quote_status ?? (res.quoteId ? "open" : null),
      status: ws.status === "new" && res.quoteId ? "quoted" : ws.status,
      stripe_setup_error: null,
    });
    return { ok: true, ws: updated };
  } catch (err) {
    const msg = errorText(err);
    console.error("[data] Stripe setup failed for workspace", ws.id, msg);
    const updated = await patchWorkspace(ws.id, { stripe_setup_error: msg });
    return { ok: false, ws: updated, error: msg };
  }
}

export async function patchWorkspace(id: string, patch: Partial<WorkspaceRow>): Promise<WorkspaceRow> {
  const { data, error } = await db().from("workspaces").update(patch).eq("id", id).select("*").single();
  if (error) throw new Error(`workspace update failed: ${error.message}`);
  return data as WorkspaceRow;
}

/**
 * New demo workspace for a visitor, then Stripe setup. Persona "us" (default): fictional Lone Star Drywall in Austin, TX,
 * US dollars, imperial. Persona "uk": fictional Northgate Plasterboard Ltd in Manchester, British pounds, metric.
 */
export async function createDemoWorkspace(persona: PersonaKey = "us", deps: Deps = defaultDeps) {
  const p = PERSONAS[persona];
  const id = randomUUID();
  const { data, error } = await db()
    .from("workspaces")
    .insert({
      id,
      company_name: p.company,
      contact_name: p.contact,
      email: demoEmail(id, persona),
      address: p.address,
      currency: p.currency,
      unit_system: p.unitSystem,
      persona: p.key,
      demo: true,
      last_seen_at: new Date().toISOString(),
    })
    .select("*")
    .single();
  if (error) throw new Error(`workspace insert failed: ${error.message}`);
  return setupStripe(data as WorkspaceRow, deps);
}

export async function touchWorkspace(id: string) {
  await db().from("workspaces").update({ last_seen_at: new Date().toISOString() }).eq("id", id);
}

export type ProfilePatch = {
  companyName?: string;
  contactName?: string | null;
  email?: string | null;
  address?: Address;
  unitSystem?: UnitSystem;
};

/** Server-side address rules by country (the form checks the same rules). Throws a 400 with a plain message. */
export function checkAddressForCountry(a: Address) {
  const country = a.country.toUpperCase();
  if (country === "IN") {
    throw new HttpError(400, "Sheetline bills customers outside India only. Enter a billing address outside India.", {
      code: "india_not_supported",
    });
  }
  if (!isAllowedCountry(country)) {
    throw new HttpError(400, `${country} is not a country we can bill. Pick your country from the list.`, { code: "bad_country" });
  }
  const f = addressFormat(country);
  if (f.stateRequired && !a.state?.trim()) {
    throw new HttpError(400, `Enter the ${f.stateLabel.toLowerCase()} for a billing address in this country.`, { code: "state_required" });
  }
  if (!a.postal_code?.trim() && !postalOptional(country)) {
    throw new HttpError(400, `Enter the ${f.postalLabel.toLowerCase()}. Stripe needs it for a billing address in this country.`, {
      code: "postal_required",
    });
  }
}

/** Updates the profile in our database, then the Stripe customer. Stripe failure is reported, not thrown. */
export async function updateProfile(ws: WorkspaceRow, patch: ProfilePatch, deps: Deps = defaultDeps) {
  if (patch.address) {
    patch = { ...patch, address: { ...patch.address, country: patch.address.country.toUpperCase(), postal_code: patch.address.postal_code ?? "" } };
    checkAddressForCountry(patch.address!);
  }
  const row: Partial<WorkspaceRow> = {};
  if (patch.companyName !== undefined) row.company_name = patch.companyName;
  if (patch.contactName !== undefined) row.contact_name = patch.contactName;
  if (patch.email !== undefined) row.email = patch.email;
  if (patch.address !== undefined) row.address = patch.address;
  if (patch.unitSystem !== undefined) row.unit_system = patch.unitSystem;

  // A new country moves the billing currency and the default takeoff units, but only before the rate card is accepted:
  // Stripe fixes a customer's currency at the first subscription, so afterwards the currency stays as it is.
  const oldCountry = (ws.address?.country ?? "").toUpperCase();
  const currencyLocked = !!ws.stripe_subscription_id;
  let currencyChanged = false;
  if (patch.address && patch.address.country !== oldCountry && !currencyLocked) {
    const nextCurrency = currencyForCountry(patch.address.country);
    if (nextCurrency !== (ws.currency ?? "usd").toLowerCase()) {
      row.currency = nextCurrency;
      currencyChanged = true;
    }
    if (patch.unitSystem === undefined) row.unit_system = unitSystemForCountry(patch.address.country);
  }
  let updated = Object.keys(row).length ? await patchWorkspace(ws.id, row) : ws;

  let stripeSynced = false;
  let stripeError: string | null = null;
  const stripePatch: { companyName?: string; email?: string | null; address?: Address } = {};
  if (patch.companyName !== undefined) stripePatch.companyName = patch.companyName;
  if (patch.email !== undefined) stripePatch.email = patch.email;
  if (patch.address !== undefined) stripePatch.address = patch.address;
  if (!updated.stripe_customer_id) {
    stripeError = "Billing is not set up yet. Use Retry billing setup.";
  } else if (Object.keys(stripePatch).length) {
    try {
      await withTimeout(deps.stripe.stripeUpdateCustomer(updated.stripe_customer_id, stripePatch), 20_000, "Stripe customer update");
      stripeSynced = true;
    } catch (err) {
      stripeError = errorText(err);
      console.error("[data] stripeUpdateCustomer failed", ws.id, stripeError);
    }
  } else {
    stripeSynced = true;
  }

  // The open rate card quote was priced in the old currency: replace it with one in the new currency.
  let quoteError: string | null = null;
  if (currencyChanged && updated.stripe_customer_id) {
    try {
      await withTimeout(stripeRateCardForCurrency(updated.id), 45_000, "Stripe rate card quote");
      updated = (await getWorkspace(updated.id)) ?? updated;
    } catch (err) {
      quoteError = errorText(err);
      console.error("[data] stripeRateCardForCurrency failed", ws.id, quoteError);
      stripeSynced = false;
      stripeError = [stripeError, `The rate card quote in ${updated.currency.toUpperCase()} was not created: ${quoteError}`]
        .filter(Boolean)
        .join(" ");
    }
  }
  return { ws: updated, stripeSynced, stripeError, currencyChanged, currencyLocked };
}
