// GET /start: one click from the landing page into a demo workspace. Owner: Data.
// Existing session with a live workspace -> /app (unless ?fresh=1, or ?persona= names a different persona than the
// session's workspace). Otherwise a new fictional workspace with a Stripe customer on a fresh test clock and a rate card
// quote, session cookie set, -> /app/onboarding. Stripe failure still creates the workspace: -> ?setup_error=1.
// Personas: default "us" (Lone Star Drywall, Austin TX, US dollars, imperial); ?persona=uk (Northgate Plasterboard Ltd,
// Manchester, British pounds, metric).
import { NextResponse, connection, type NextRequest } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { createSessionToken, currentWorkspaceId, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";
import { createDemoWorkspace, getWorkspace, setupStripe, touchWorkspace } from "@/lib/db/workspaces";
import { toPersonaKey } from "@/lib/domain/demo";

function go(req: NextRequest, path: string) {
  const res = NextResponse.redirect(new URL(path, req.url), 303);
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("X-Robots-Tag", "noindex");
  return res;
}

const isPrefetch = (req: NextRequest) =>
  req.headers.has("next-router-prefetch") ||
  req.headers.get("purpose") === "prefetch" ||
  /prefetch|prerender/i.test(req.headers.get("sec-purpose") ?? "");

// Calls Stripe or the AI. Node.js runtime is the default; no `runtime` export, because Cache Components (next.config)
// does not allow one, not even "nodejs" (node_modules/next/dist/docs/.../route-segment-config/runtime.md).
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  await connection();
  // A link prefetch must never create a Stripe customer.
  if (isPrefetch(req)) return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });

  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
  const personaParam = req.nextUrl.searchParams.get("persona");
  const persona = toPersonaKey(personaParam);
  try {
    if (!fresh) {
      const ws = await getWorkspace(await currentWorkspaceId());
      // A visitor in the US workspace who clicks the UK button gets a fresh UK workspace (and the other way round).
      // Workspaces made before personas existed have persona null: they are the US one.
      const samePersona = !personaParam || toPersonaKey(ws?.persona) === persona;
      if (ws && samePersona) {
        await touchWorkspace(ws.id);
        if (ws.stripe_customer_id) return go(req, "/app");
        const retried = await setupStripe(ws);
        return go(req, retried.ok ? "/app/onboarding" : "/app/onboarding?setup_error=1");
      }
    }
    const created = await createDemoWorkspace(persona);
    const res = go(req, created.ok ? "/app/onboarding" : "/app/onboarding?setup_error=1");
    res.cookies.set(SESSION_COOKIE, await createSessionToken(created.ws.id), sessionCookieOptions);
    return res;
  } catch (err) {
    unstable_rethrow(err);
    console.error("[start] could not create a demo workspace:", err instanceof Error ? err.message : err);
    return go(req, "/?start_error=1");
  }
}
