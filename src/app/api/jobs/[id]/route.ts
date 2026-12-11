// GET /api/jobs/[id] -> { job: JobDetailView } (sets with file URLs, sheets with image URLs, bill lines)
// PATCH /api/jobs/[id] { name?, location?, bidDueAt?, rush? } -> { job }. Rush only changes sheets not yet submitted.
// Owner: Data.
import { z } from "zod";
import { idParam, ok, readJson, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { isoDate } from "@/lib/domain/schemas";
import { jobDetail, updateJob } from "@/lib/db/jobs";

export const GET = route(async (_req, ctx: IdContext) => {
  const id = await idParam(ctx, "That job");
  const ws = await sessionWorkspace();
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
