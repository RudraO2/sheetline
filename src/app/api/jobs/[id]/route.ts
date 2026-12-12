// GET /api/jobs/[id] -> { job: JobDetailView } (sets with file URLs, sheets with image URLs, bill lines)
// PATCH /api/jobs/[id] { name?, location?, bidDueAt?, rush? } -> { job }. Rush only changes sheets not yet submitted.
// Owner: Data.
import { z } from "zod";
import { idParam, ok, readJson, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { isoDate } from "@/lib/domain/schemas";
import { getJob, jobDetail, updateJob } from "@/lib/db/jobs";
import { kickJobTakeoffs } from "@/lib/db/auto-takeoff";

// The job page polls this while Claude works; each poll also restarts any automatic takeoff that should be running
// and is not (render arrived late, or a run was cut off), which runs in the background for up to 300 s.
export const maxDuration = 300;

export const GET = route(async (_req, ctx: IdContext) => {
  const id = await idParam(ctx, "That job");
  const ws = await sessionWorkspace();
  await getJob(ws.id, id);
  await kickJobTakeoffs(id);
  return ok({ job: await jobDetail(ws, id) });
});

const patchSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  location: z.string().trim().max(200).nullable().optional(),
  bidDueAt: isoDate.nullable().optional(),
  rush: z.boolean().optional(),
});

export const PATCH = route(async (req, ctx: IdContext) => {
  const id = await idParam(ctx, "That job");
  const ws = await sessionWorkspace();
  const body = await readJson(req, patchSchema);
  await updateJob(ws, id, body);
  return ok({ job: await jobDetail(ws, id) });
});
