// POST /api/sheets/[id]/takeoff (estimator desk) -> { sheet: DeskSheetView, started }
// Runs Claude Sonnet 5.5's automatic takeoff of this sheet again: after a failure, or when the reviewer wants a fresh
// pass. It replaces the sheet's proposed quantities (nothing is billed until the reviewer approves and delivers).
// 409 already_running while a run is going; 409 not_open when the sheet was already delivered or is not at the desk.
// The run continues in the background after the response (Next after()). Owner: Data.
import { HttpError, idParam, ok, route, type IdContext } from "@/lib/domain/http";
import { claimTakeoff, runInBackground } from "@/lib/db/auto-takeoff";
import { deskSheetDetail, getSheetCtx } from "@/lib/db/sheets";
import { claudeVisionAvailable } from "@/lib/ai/claude";
import { isOpenStatus } from "@/lib/domain/jobs";

export const maxDuration = 300;

export const POST = route(async (_req, ctx: IdContext) => {
  const id = await idParam(ctx, "That sheet");
  const s = await getSheetCtx(id);
  if (!claudeVisionAvailable()) throw new HttpError(503, "Claude is not configured on this server.", { code: "ai_unavailable" });
  if (!s.trade_relevant || !s.due_at || !isOpenStatus(s.status)) {
    throw new HttpError(409, "This sheet is not waiting at the desk, so there is nothing to take off.", { code: "not_open" });
  }
  if (!s.image_path) throw new HttpError(409, "The drawing image of this sheet is not stored yet. Open the job page to render it.", { code: "no_image" });
  const won = await claimTakeoff(id, { retry: true });
  if (!won) throw new HttpError(409, "Claude is already working on this sheet.", { code: "already_running" });
  runInBackground([id]);
  return ok({ ...(await deskSheetDetail(id)), started: true });
});
