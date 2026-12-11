// POST /api/sheets/[id]/start (estimator desk) -> { sheet: DeskSheetView }. queued -> in_progress, idempotent.
// Owner: Data.
import { idParam, ok, route, type IdContext } from "@/lib/domain/http";
import { startSheet } from "@/lib/db/sheets";

export const POST = route(async (_req, ctx: IdContext) => {
  const id = await idParam(ctx, "That sheet");
  return ok({ sheet: await startSheet(id) });
});
