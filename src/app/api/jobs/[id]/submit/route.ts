// POST /api/jobs/[id]/submit { rush? } -> { job, queuedSheets, estimateCents, dueAt, clockNow, credit }
// Prepaid tier and not enough sheet credits: 402 { error, code: "insufficient_credits", needCents, haveCents }.
// Owner: Data.
import { z } from "zod";
import { idParam, ok, readJson, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { buildJobDetail } from "@/lib/db/views";
import { getJob, submitJob } from "@/lib/db/jobs";
import { kickJobTakeoffs } from "@/lib/db/auto-takeoff";

// Calls Stripe or the AI. Node.js runtime is the default; no `runtime` export, because Cache Components (next.config)
// does not allow one, not even "nodejs" (node_modules/next/dist/docs/.../route-segment-config/runtime.md).
// Submit also starts Claude's automatic takeoff of every queued sheet whose drawing is stored; it runs after the
// response is sent (after()), within this route's maxDuration.
export const maxDuration = 300;

const schema = z.object({ rush: z.boolean().optional() });

export const POST = route(async (req, ctx: IdContext) => {
  const id = await idParam(ctx, "That job");
  const ws = await sessionWorkspace();
  const body = await readJson(req, schema);
  const result = await submitJob(ws, id, body);
  const started = await kickJobTakeoffs(id);
  // Return the job as it is now, so the page shows "Claude working" at once.
  const job = started.length ? { ...(await buildJobDetail(await getJob(ws.id, id))), estimateCents: result.job.estimateCents } : result.job;
  return ok({ ...result, job, takeoffsStarted: started.length });
});
