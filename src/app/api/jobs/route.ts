// GET /api/jobs -> { jobs: JobView[] }
// POST /api/jobs { name, location?, bidDueAt?, rush? } -> 201 { job: JobView }
// Owner: Data.
import { z } from "zod";
import { ok, readJson, route, sessionWorkspace } from "@/lib/domain/http";
import { isoDate } from "@/lib/domain/schemas";
import { createJob, jobDetail } from "@/lib/db/jobs";
import { listJobViews } from "@/lib/db/views";

export const GET = route(async () => {
  const ws = await sessionWorkspace();
  return ok({ jobs: await listJobViews(ws.id) });
});

const createSchema = z.object({
  name: z.string().trim().min(1, "Give the job a name").max(160),
  location: z.string().trim().max(200).nullable().optional(),
  bidDueAt: isoDate.nullable().optional(),
  rush: z.boolean().optional(),
});

export const POST = route(async (req) => {
  const ws = await sessionWorkspace();
  const body = await readJson(req, createSchema);
  const job = await createJob(ws, { name: body.name, location: body.location || null, bidDueAt: body.bidDueAt ?? null, rush: body.rush ?? false });
  const detail = await jobDetail(ws, job.id);
  return ok({ job: detail }, 201);
});
