// GET /api/sheets/[id] (estimator desk, no customer session needed)
//   -> { sheet: DeskSheetView, assist: TakeoffSuggestion[] | null, scaleText, page: { width, height } | null,
//        setFileUrl, pageIndex, previous: DeskSheetView | null }   (previous = the version this sheet replaced)
// PATCH /api/sheets/[id] { tradeRelevant } (customer, before submit) -> { sheet }
// Owner: Data.
import { z } from "zod";
import { idParam, ok, readJson, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { deskSheetDetail, setRelevance } from "@/lib/db/sheets";

export const GET = route(async (_req, ctx: IdContext) => {
  const id = await idParam(ctx, "That sheet");
  return ok(await deskSheetDetail(id));
});

const patchSchema = z.object({ tradeRelevant: z.boolean() });

export const PATCH = route(async (req, ctx: IdContext) => {
  const id = await idParam(ctx, "That sheet");
  const ws = await sessionWorkspace();
  const body = await readJson(req, patchSchema);
  return ok({ sheet: await setRelevance(ws, id, body.tradeRelevant) });
});
