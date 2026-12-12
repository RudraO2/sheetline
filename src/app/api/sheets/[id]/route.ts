// GET /api/sheets/[id] (estimator desk, no customer session needed)
//   -> { sheet: DeskSheetView, assist: TakeoffSuggestion[] | null, scaleText, page: { width, height } | null,
//        setFileUrl, pageIndex, previous: DeskSheetView | null }   (previous = the version this sheet replaced)
// PATCH /api/sheets/[id] { tradeRelevant } (customer, before submit) -> { sheet }
// Owner: Data.
import { z } from "zod";
import { idParam, ok, readJson, route, sessionWorkspace, type IdContext } from "@/lib/domain/http";
import { deskSheetDetail, setRelevance } from "@/lib/db/sheets";
import { scheduleTakeoffs } from "@/lib/db/auto-takeoff";

// The review page polls this while Claude works on the sheet; a poll restarts a run that should be going and is not.
export const maxDuration = 300;

export const GET = route(async (_req, ctx: IdContext) => {
  const id = await idParam(ctx, "That sheet");
  await scheduleTakeoffs([id]);
  return ok(await deskSheetDetail(id));
});

const patchSchema = z.object({ tradeRelevant: z.boolean() });

export const PATCH = route(async (req, ctx: IdContext) => {
  const id = await idParam(ctx, "That sheet");
  const ws = await sessionWorkspace();
  const body = await readJson(req, patchSchema);
  return ok({ sheet: await setRelevance(ws, id, body.tradeRelevant) });
});
