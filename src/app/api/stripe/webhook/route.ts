// POST /api/stripe/webhook: Stripe events for this app. Owner: Stripe.
// Raw body + Stripe-Signature, verified with STRIPE_WEBHOOK_SECRET (never skipped). Each event is written to stripe_events
// with a one-line summary and its effects applied (quote accepted, card saved + trial, pack credits, invoices + trust tier,
// credit grants and notes, budget alerts). applyStripeEvent is idempotent, so Stripe's retries are safe.
// Answers within about 8 s: slower work finishes after the response; an error inside that window returns 500 so Stripe retries.
import { after, connection } from "next/server";
import type Stripe from "stripe";
import { stripe, stripeErrorMessage } from "@/lib/stripe/client";
import { sleep } from "@/lib/stripe/core";
import { applyStripeEvent } from "@/lib/stripe/sync";

export const maxDuration = 60;

const RESPONSE_BUDGET_MS = 8000;

const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request): Promise<Response> {
  await connection();
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret) {
    console.error("[stripe webhook] STRIPE_WEBHOOK_SECRET is not set: refusing the event");
    return json(500, {
      ok: false,
      error:
        "STRIPE_WEBHOOK_SECRET is not set on this server, so Stripe's signature cannot be checked and the event was not applied. " +
        "Copy the endpoint's signing secret (whsec_...) into the environment and redeploy.",
      code: "webhook_secret_missing",
    });
  }
  const signature = req.headers.get("stripe-signature");
  if (!signature) return json(400, { ok: false, error: "Missing Stripe-Signature header.", code: "no_signature" });

  const payload = await req.text();
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(payload, signature, secret);
  } catch (err) {
    return json(400, { ok: false, error: `Stripe signature check failed: ${stripeErrorMessage(err)}`, code: "bad_signature" });
  }

  const work = applyStripeEvent(event, { source: "webhook" });
  const outcome = await Promise.race([
    work.then(
      (r) => ({ state: "done" as const, r }),
      (e: unknown) => ({ state: "error" as const, e }),
    ),
    sleep(RESPONSE_BUDGET_MS).then(() => ({ state: "slow" as const })),
  ]);

  if (outcome.state === "error") {
    console.error("[stripe webhook]", event.type, event.id, stripeErrorMessage(outcome.e));
    return json(500, { ok: false, error: `Could not apply ${event.type}: ${stripeErrorMessage(outcome.e)}. Stripe will retry.`, code: "apply_failed" });
  }
  if (outcome.state === "slow") {
    after(() => work.catch((e: unknown) => console.error("[stripe webhook] deferred", event.type, event.id, stripeErrorMessage(e))));
    return json(200, { ok: true, received: true, id: event.id, type: event.type, deferred: true });
  }
  return json(200, {
    ok: true,
    received: true,
    id: event.id,
    type: event.type,
    workspaceId: outcome.r.workspaceId,
    ignored: !outcome.r.workspaceId,
    duplicate: !!outcome.r.workspaceId && !outcome.r.inserted,
  });
}
