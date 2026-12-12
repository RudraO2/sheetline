// GET /api/workspace -> { workspace, setupError, clockNow }
// PATCH /api/workspace { companyName?, contactName?, email?, address?, unitSystem? }
//   -> { workspace, stripeSynced, stripeError, currencyChanged, currencyLocked }
// Owner: Data. The billing address must be outside India (Indian export rule). A new country changes the billing currency
// (and the default takeoff units) only until the rate card is accepted; then the currency is fixed.
import { z } from "zod";
import { ok, readJson, route, sessionWorkspace } from "@/lib/domain/http";
import { addressSchema } from "@/lib/domain/schemas";
import { toWorkspaceView, updateProfile } from "@/lib/db/workspaces";
import { cachedClockNow } from "@/lib/stripe/reads";

// Calls Stripe or the AI. Node.js runtime is the default; no `runtime` export, because Cache Components (next.config)
// does not allow one, not even "nodejs" (node_modules/next/dist/docs/.../route-segment-config/runtime.md).
export const maxDuration = 120;

export const GET = route(async () => {
  const ws = await sessionWorkspace();
  // Display only (the UI's countdown offset): the cached test clock, refreshed in the background. Deliver, submit and expire
  // read the clock from Stripe themselves.
  const now = ws.stripe_test_clock_id ? await cachedClockNow(ws) : new Date();
  return ok({ workspace: toWorkspaceView(ws), setupError: ws.stripe_setup_error, clockNow: now.toISOString() });
});

const patchSchema = z.object({
  companyName: z.string().trim().min(1, "Company name is required").max(120).optional(),
  contactName: z.string().trim().max(120).nullable().optional(),
  email: z.email("Enter a valid email address").max(200).nullable().optional(),
  address: addressSchema.optional(),
  unitSystem: z.enum(["imperial", "metric"]).optional(),
});

export const PATCH = route(async (req) => {
  const ws = await sessionWorkspace();
  const body = await readJson(req, patchSchema);
  const res = await updateProfile(ws, body);
  return ok({
    workspace: toWorkspaceView(res.ws),
    stripeSynced: res.stripeSynced,
    stripeError: res.stripeError,
    currencyChanged: res.currencyChanged,
    currencyLocked: res.currencyLocked,
  });
});
