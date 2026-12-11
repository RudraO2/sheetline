// POST /api/uploads/sign { jobId, fileName, kind: "plan" | "render" | "pagetext", sheetId? }
//   -> { bucket, path, signedUrl, token }
// The browser then uploads straight to Supabase Storage (no file bytes pass through our server):
//   supabase.storage.from(bucket).uploadToSignedUrl(path, token, file)  or  PUT signedUrl with the file body.
// plan -> plans/{workspaceId}/{jobId}/sets/..., pagetext -> plans/{workspaceId}/{jobId}/text/....json,
// render -> renders/{workspaceId}/{jobId}/{sheetId|misc}/... Owner: Data.
import { z } from "zod";
import { HttpError, ok, readJson, route, sessionWorkspace } from "@/lib/domain/http";
import { db } from "@/lib/db/client";
import { getJob } from "@/lib/db/jobs";
import { safeFileName } from "@/lib/domain/util";

const schema = z.object({
  jobId: z.guid(),
  fileName: z.string().trim().min(1).max(200),
  kind: z.enum(["plan", "render", "pagetext"]),
  sheetId: z.guid().optional(),
});

export const POST = route(async (req) => {
  const ws = await sessionWorkspace();
  const body = await readJson(req, schema);
  const job = await getJob(ws.id, body.jobId);

  if (body.sheetId) {
    const { data } = await db().from("sheets").select("id").eq("id", body.sheetId).eq("job_id", job.id).maybeSingle();
    if (!data) throw new HttpError(404, "That sheet was not found on this job.", { code: "not_found" });
  }

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let bucket: "plans" | "renders";
  let path: string;
  if (body.kind === "plan") {
    bucket = "plans";
    path = `${ws.id}/${job.id}/sets/${stamp}-${safeFileName(body.fileName, "plans.pdf")}`;
  } else if (body.kind === "pagetext") {
    bucket = "plans";
    path = `${ws.id}/${job.id}/text/${stamp}-${safeFileName(body.fileName, "pages").replace(/\.json$/i, "")}.json`;
  } else {
    bucket = "renders";
    path = `${ws.id}/${job.id}/${body.sheetId ?? "misc"}/${stamp}-${safeFileName(body.fileName, "render.png")}`;
  }

  const { data, error } = await db().storage.from(bucket).createSignedUploadUrl(path, { upsert: true });
  if (error || !data) {
    console.error("[uploads] createSignedUploadUrl failed:", error?.message);
    throw new HttpError(502, "Could not prepare the upload. Try again.", { code: "sign_failed" });
  }
  return ok({ bucket, path: data.path, signedUrl: data.signedUrl, token: data.token });
});
