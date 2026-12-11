// POST /api/jobs/[id]/submit { rush? } -> { job, queuedSheets, estimateCents, dueAt, clockNow, credit }
// Prepaid tier and not enough sheet credits: 402 { error, code: "insufficient_credits", needCents, haveCents }.
// Owner: Data.
import { z } from "zod";
import { idParam, ok, readJson, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { submitJob } from "@/lib/db/jobs";

// Calls Stripe or the AI. Node.js runtime is the default; no `runtime` export, because Cache Components (next.config)
// does not allow one, not even "nodejs" (node_modules/next/dist/docs/.../route-segment-config/runtime.md).
export const maxDuration = 120;

const schema = z.object({ rush: z.boolean().optional() });

export const POST = route(async (req, ctx: IdContext) => {
  const id = await idParam(ctx, "That job");
  const ws = await sessionWorkspace();
  const body = await readJson(req, schema);
  return ok(await submitJob(ws, id, body));
});
