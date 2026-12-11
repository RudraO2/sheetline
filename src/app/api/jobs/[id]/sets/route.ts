// POST /api/jobs/[id]/sets -> 201 { set, sheets: SheetView[], job, indexSource, narrativeSource, warnings }
// Body: { kind: "base" | "addendum", path, fileName, pages, pagesText?: PageText[], pagesTextPath?: string }
// Send pagesText inline for small sets. For big sets (Vercel caps request bodies at 4.5 MB) upload the JSON
// with /api/uploads/sign kind "pagetext" and send pagesTextPath instead.
// path: the PDF's storage path in the plans bucket, or "sample:maine-3843/drawings.pdf" for the public sample.
// Owner: Data.
import { z } from "zod";
import { HttpError, idParam, ok, parseWith, readJson, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { SAMPLE_PATH_RE, pagesTextSchema, storagePath } from "@/lib/domain/schemas";
import { getJob } from "@/lib/db/jobs";
import { registerSet } from "@/lib/db/sets";
import { assertOwnPath, downloadText } from "@/lib/db/storage";
import type { PageText } from "@/lib/types";

// Calls Stripe or the AI. Node.js runtime is the default; no `runtime` export, because Cache Components (next.config)
// does not allow one, not even "nodejs" (node_modules/next/dist/docs/.../route-segment-config/runtime.md).
export const maxDuration = 120;

const schema = z
  .object({
    kind: z.enum(["base", "addendum"]),
    path: storagePath,
    fileName: z.string().trim().min(1).max(200),
    pages: z.number().int().min(1).max(2000),
    pagesText: pagesTextSchema.optional(),
    pagesTextPath: storagePath.optional(),
  })
  .refine((b) => b.pagesText || b.pagesTextPath, { message: "Send pagesText or pagesTextPath", path: ["pagesText"] });

export const POST = route(async (req, ctx: IdContext) => {
  const id = await idParam(ctx, "That job");
  const ws = await sessionWorkspace();
  const body = await readJson(req, schema, 25_000_000);
  const job = await getJob(ws.id, id);

  if (body.path.startsWith("sample:")) {
    if (!SAMPLE_PATH_RE.test(body.path)) throw new HttpError(400, "Unknown sample file.", { code: "bad_sample" });
  } else {
    assertOwnPath(body.path, ws.id, job.id, "PDF");
  }

  let pagesText: PageText[];
  if (body.pagesTextPath) {
    assertOwnPath(body.pagesTextPath, ws.id, job.id, "page text file");
    const raw = await downloadText("plans", body.pagesTextPath);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new HttpError(400, "The uploaded page text is not valid JSON.", { code: "bad_pagetext" });
    }
    pagesText = parseWith(pagesTextSchema, parsed);
  } else {
    pagesText = body.pagesText!;
  }

  const res = await registerSet(ws, job, {
    kind: body.kind,
    path: body.path,
    fileName: body.fileName,
    pages: body.pages,
    pagesText,
    textPath: body.pagesTextPath ?? null,
  });
  return ok(res, 201);
});
