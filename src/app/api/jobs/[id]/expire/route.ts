// POST /api/jobs/[id]/expire -> { job, expiredSheets, dueAt, clockNow }
// Demo control: moves the due time of this job's sheets still at the desk to clock now minus 1 minute,
// so the next delivery is late and the automatic credit can be shown. Owner: Data.
import { idParam, ok, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { expireJob } from "@/lib/db/jobs";

// Calls Stripe or the AI. Node.js runtime is the default; no `runtime` export, because Cache Components (next.config)
// does not allow one, not even "nodejs" (node_modules/next/dist/docs/.../route-segment-config/runtime.md).
export const maxDuration = 120;

export const POST = route(async (_req, ctx: IdContext) => {
  const id = await idParam(ctx, "That job");
  const ws = await sessionWorkspace();
  return ok(await expireJob(ws, id));
});
