// POST /api/sheets/[id]/render { imagePath, thumbPath? } (or { path }) -> { sheet: SheetView }
// Registers the PNG render of a sheet the browser uploaded to the renders bucket. Owner: Data.
import { z } from "zod";
import { idParam, ok, readJson, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { storagePath } from "@/lib/domain/schemas";
import { getSheetCtx, registerRender, sheetView } from "@/lib/db/sheets";
import { scheduleTakeoffs } from "@/lib/db/auto-takeoff";

// A render registered after submit (or for a revised sheet already at the desk) starts Claude's takeoff at once.
export const maxDuration = 300;

const schema = z
  .object({ imagePath: storagePath.optional(), path: storagePath.optional(), thumbPath: storagePath.nullable().optional() })
  .refine((b) => b.imagePath || b.path, { message: "imagePath is required", path: ["imagePath"] });

export const POST = route(async (req, ctx: IdContext) => {
  const id = await idParam(ctx, "That sheet");
  const ws = await sessionWorkspace();
  const body = await readJson(req, schema);
  const sheet = await registerRender(ws, id, { imagePath: (body.imagePath ?? body.path)!, thumbPath: body.thumbPath ?? null });
  const started = await scheduleTakeoffs([id]);
  return ok({ sheet: started.length ? await sheetView(await getSheetCtx(id)) : sheet, takeoffStarted: started.length > 0 });
});
