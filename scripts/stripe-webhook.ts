// Registers (or updates) the Stripe webhook endpoint for a deployed Sheetline and stores its signing secret.
// Sandbox only. Never prints the secret: on create it is written to .env.local as STRIPE_WEBHOOK_SECRET.
//
//   npx tsx --conditions=react-server scripts/stripe-webhook.ts https://<your-domain>        create or update
//   npx tsx --conditions=react-server scripts/stripe-webhook.ts --list                       list endpoints
//
// The event list comes from src/lib/stripe/sync.ts (WEBHOOK_EVENT_TYPES), API version 2026-11-18.endive, so payloads have
// the shapes the code expects. After a create, copy the same secret into Vercel (see docs/stripe.md "Webhook").
import { config } from "dotenv";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import Stripe from "stripe";

config({ path: ".env.local", quiet: true });

async function main() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || !key.startsWith("sk_test_")) throw new Error("STRIPE_SECRET_KEY missing or not a test-mode key.");
  const stripe = new Stripe(key, { apiVersion: "2026-11-18.endive" });
  const { WEBHOOK_EVENT_TYPES } = await import("../src/lib/stripe/sync");
  const arg = process.argv[2];

  const all = await stripe.webhookEndpoints.list({ limit: 100 });
  if (!arg || arg === "--list") {
    for (const e of all.data) console.log(`${e.id} ${e.status} ${e.url} api=${e.api_version ?? "account default"} events=${e.enabled_events.length}`);
    if (!all.data.length) console.log("no webhook endpoints");
    return;
  }
  const base = arg.replace(/\/+$/, "");
  if (!/^https:\/\//.test(base)) throw new Error("Give the public https URL of the deployment, for example https://sheetline.vercel.app");
  const url = `${base}/api/stripe/webhook`;
  const events = [...WEBHOOK_EVENT_TYPES] as Stripe.WebhookEndpointCreateParams.EnabledEvent[];

  const existing = all.data.find((e) => e.url === url);
  if (existing) {
    await stripe.webhookEndpoints.update(existing.id, { enabled_events: events, disabled: false, description: "Sheetline app" });
    console.log(`updated ${existing.id} for ${url} with ${events.length} events (API version ${existing.api_version ?? "account default"}).`);
    console.log("Stripe only shows the signing secret when an endpoint is created. If it is lost, roll it in the Dashboard (Developers > Webhooks).");
    return;
  }
  const created = await stripe.webhookEndpoints.create({
    url,
    enabled_events: events,
    api_version: "2026-11-18.endive",
    description: "Sheetline app",
    metadata: { app: "sheetline" },
  });
  const envPath = resolve(process.cwd(), ".env.local");
  const lines = existsSync(envPath) ? readFileSync(envPath, "utf8").split(/\r?\n/) : [];
  const kept = lines.filter((l) => !l.startsWith("STRIPE_WEBHOOK_SECRET="));
  while (kept.length && kept[kept.length - 1] === "") kept.pop();
  kept.push(`STRIPE_WEBHOOK_SECRET=${created.secret}`, "");
  writeFileSync(envPath, kept.join("\n"));
  console.log(`created ${created.id} for ${url} with ${events.length} events, API version 2026-11-18.endive.`);
  console.log("The signing secret was written to .env.local as STRIPE_WEBHOOK_SECRET (not printed). Add the same value to Vercel and redeploy.");
}

main().catch((err) => {
  console.error("stripe-webhook failed:", (err as Error).message);
  process.exit(1);
});
