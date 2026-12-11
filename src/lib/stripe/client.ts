// Stripe client for the server. Owner: Stripe. Sandbox only.
import "server-only";
import Stripe from "stripe";

/** The sandbox account's API version. stripe@23 pins the same version, so the typed fields match what the API returns. */
export const STRIPE_API_VERSION = "2026-11-18.endive" as const;

let cached: Stripe | null = null;

/** Lazily created Stripe client (the key is read at call time, so scripts can load .env.local first). */
export function stripe(): Stripe {
  if (cached) return cached;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  if (!key.startsWith("sk_test_") && !key.startsWith("rk_test_")) {
    throw new Error("Sheetline only runs against the Stripe sandbox: STRIPE_SECRET_KEY must be a test-mode key");
  }
  cached = new Stripe(key, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: 40_000,
    appInfo: { name: "Sheetline", version: "0.1.0" },
  });
  return cached;
}

export type { Stripe };

/** Stripe error helpers. Stripe errors carry `type`, `code`, `statusCode` and a human message. */
export function stripeErrorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err && typeof (err as { message: unknown }).message === "string") {
    return (err as { message: string }).message;
  }
  return String(err);
}

export function stripeErrorCode(err: unknown): string | null {
  if (err && typeof err === "object") {
    const e = err as { code?: unknown; raw?: { code?: unknown } };
    if (typeof e.code === "string") return e.code;
    if (e.raw && typeof e.raw.code === "string") return e.raw.code;
  }
  return null;
}
