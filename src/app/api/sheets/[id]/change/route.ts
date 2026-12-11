// POST /api/sheets/[id]/change { boxes, ratio, width, height, visiblyChanged, oldCropPath?, newCropPath? }
//   -> { sheet: SheetView, summarySource: "ai" | "fallback" }
// Stores the pixel diff of a replaced sheet and the AI's description of the change. A replaced sheet with no
// visible change becomes "unchanged": not billed, shown as a $0 bill line. Owner: Data.
import { z } from "zod";
import { idParam, ok, readJson, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { diffBoxSchema, storagePath } from "@/lib/domain/schemas";
import { registerChange } from "@/lib/db/sheets";

// Calls Stripe or the AI. Node.js runtime is the default; no `runtime` export, because Cache Components (next.config)
// does not allow one, not even "nodejs" (node_modules/next/dist/docs/.../route-segment-config/runtime.md).
export const maxDuration = 120;

const schema = z.object({
  boxes: z.array(diffBoxSchema).max(5000), // the server keeps the 300 largest
  ratio: z.number().finite().min(0).max(1),
  width: z.number().finite().min(0),
  height: z.number().finite().min(0),
  visiblyChanged: z.boolean(),
  oldCropPath: storagePath.nullable().optional(),
  newCropPath: storagePath.nullable().optional(),
});

export const POST = route(async (req, ctx: IdContext) => {
  const id = await idParam(ctx, "That sheet");
  const ws = await sessionWorkspace();
  const body = await readJson(req, schema);
  return ok(await registerChange(ws, id, body));
});
