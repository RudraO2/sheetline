// POST /api/jobs/[id]/submit { rush? } -> { job, queuedSheets, estimateCents, dueAt, clockNow, credit }
// Prepaid tier and not enough sheet credits: 402 { error, code: "insufficient_credits", needCents, haveCents }.
// Owner: Data.
import { z } from "zod";
import { idParam, ok, readJson, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { submitJob } from "@/lib/db/jobs";

const schema = z.object({ rush: z.boolean().optional() });

export const POST = route(async (req, ctx: IdContext) => {
  const id = await idParam(ctx, "That job");
  const ws = await sessionWorkspace();
  const body = await readJson(req, schema);
  return ok(await submitJob(ws, id, body));
});
