// POST /api/sheets/[id]/render { imagePath, thumbPath? } (or { path }) -> { sheet: SheetView }
// Registers the PNG render of a sheet the browser uploaded to the renders bucket. Owner: Data.
import { z } from "zod";
import { idParam, ok, readJson, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { storagePath } from "@/lib/domain/schemas";
import { registerRender } from "@/lib/db/sheets";

const schema = z
  .object({ imagePath: storagePath.optional(), path: storagePath.optional(), thumbPath: storagePath.nullable().optional() })
  .refine((b) => b.imagePath || b.path, { message: "imagePath is required", path: ["imagePath"] });

export const POST = route(async (req, ctx: IdContext) => {
  const id = await idParam(ctx, "That sheet");
  const ws = await sessionWorkspace();
  const body = await readJson(req, schema);
  return ok({ sheet: await registerRender(ws, id, { imagePath: (body.imagePath ?? body.path)!, thumbPath: body.thumbPath ?? null }) });
});
