// Route handler helpers for the Stripe-owned routes. Owner: Stripe.
// Every route answers { ok: true, ...data } or { ok: false, error } with a proper status code.
import "server-only";
import { connection } from "next/server";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { currentWorkspaceId } from "../session";
import { stripeErrorMessage } from "./client";
import { loadWorkspace, type WorkspaceRow } from "./store";

export class RouteError extends Error {
  readonly status: number;
  readonly extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const noStore = { "Cache-Control": "no-store" };

export const ok = (data: Record<string, unknown> = {}, status = 200) => Response.json({ ok: true, ...data }, { status, headers: noStore });

export const fail = (status: number, error: string, extra: Record<string, unknown> = {}) =>
  Response.json({ ok: false, error, ...extra }, { status, headers: noStore });

/** Wraps a handler: waits for the real request (never prerendered with Cache Components), maps errors to JSON. */
export function handler(fn: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    await connection();
    try {
      return await fn(req);
    } catch (err) {
      unstable_rethrow(err);
      if (err instanceof RouteError) return fail(err.status, err.message, err.extra);
      const message = stripeErrorMessage(err).replace(/^\[req_[A-Za-z0-9]+\]\s*/, "");
      console.error("[stripe route]", new URL(req.url).pathname, message);
      const type = (err as { type?: string })?.type;
      const status = type === "StripeCardError" ? 402 : typeof type === "string" && type.startsWith("Stripe") ? 502 : 500;
      return fail(status, status === 500 ? `Something went wrong: ${message}` : `Stripe said: ${message}`, {
        code: status === 402 ? "card_error" : status === 502 ? "stripe_error" : "server_error",
      });
    }
  };
}

/** The visitor's workspace, or a 401 when the browser has no session. */
export async function requireWorkspace(): Promise<WorkspaceRow> {
  const id = await currentWorkspaceId();
  if (!id) throw new RouteError(401, "No workspace in this browser yet. Start from the home page.", { code: "no_session" });
  const ws = await loadWorkspace(id);
  if (!ws) throw new RouteError(401, "This workspace no longer exists. Start again from the home page.", { code: "no_workspace" });
  return ws;
}

export function requireCustomer(ws: WorkspaceRow): string {
  if (!ws.stripe_customer_id) {
    throw new RouteError(409, "Billing is not set up for this workspace yet. Finish onboarding first.", { code: "no_customer" });
  }
  return ws.stripe_customer_id;
}

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new RouteError(400, "Request body is not valid JSON.", { code: "bad_json" });
  }
}

/**
 * Public base URL for Stripe redirects: APP_URL, unless it is missing or points at localhost while this request came in
 * on a real host (a deployed copy with a dev APP_URL); then the request's own origin.
 */
export function baseUrl(req: Request): string {
  const env = (process.env.APP_URL ?? "").trim().replace(/\/+$/, "");
  const fwdHost = req.headers.get("x-forwarded-host");
  const fwdProto = req.headers.get("x-forwarded-proto");
  const url = new URL(req.url);
  const origin = fwdHost ? `${fwdProto ?? "https"}://${fwdHost.split(",")[0].trim()}` : url.origin;
  const requestIsLocal = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin);
  // A real host always gets its own origin back: the session cookie belongs to that domain, so Checkout must return there
  // (the app is served on more than one vercel.app alias).
  if (!requestIsLocal || !env) return origin;
  return env;
}

/** Only same-site app paths are allowed as Checkout return paths. */
export function safeAppPath(input: unknown, fallback: string): string {
  if (typeof input !== "string") return fallback;
  if (!input.startsWith("/app") || input.includes("//") || input.includes("..") || input.length > 200) return fallback;
  return input.split("#")[0];
}

/**
 * Where Stripe Checkout sends the customer back: body.returnTo, else the /app page the request came from (Referer),
 * else the fallback. Path only, no query: the success URL adds its own ?checkout=... parameters.
 */
export function returnPath(req: Request, body: Record<string, unknown>, fallback: string): string {
  const explicit = safeAppPath(body.returnTo, "");
  if (explicit) return explicit.split("?")[0];
  const ref = req.headers.get("referer");
  if (ref) {
    try {
      const fromRef = safeAppPath(new URL(ref).pathname, "");
      if (fromRef) return fromRef;
    } catch {
      /* not a URL */
    }
  }
  return fallback;
}

/**
 * Browser id for the trial rule (one free trial per card among accounts opened in this browser, see sync.ensureTrial).
 * A random id in its own cookie, separate from the session, so starting a second account keeps it.
 */
export const VISITOR_COOKIE = "sl_visitor";

export async function visitorId(): Promise<string> {
  const jar = await cookies();
  const current = jar.get(VISITOR_COOKIE)?.value;
  if (current && /^[0-9a-f-]{36}$/i.test(current)) return current;
  const id = crypto.randomUUID();
  jar.set(VISITOR_COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  return id;
}
