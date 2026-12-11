// POST /api/jobs/[id]/expire -> { job, expiredSheets, dueAt, clockNow }
// Demo control: moves the due time of this job's sheets still at the desk to clock now minus 1 minute,
// so the next delivery is late and the automatic credit can be shown. Owner: Data.
import { idParam, ok, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { expireJob } from "@/lib/db/jobs";

export const POST = route(async (_req, ctx: IdContext) => {
  const id = await idParam(ctx, "That job");
  const ws = await sessionWorkspace();
  return ok(await expireJob(ws, id));
});
