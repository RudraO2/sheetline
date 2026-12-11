// GET /api/desk/queue?scope=mine|all -> { sheets: DeskSheetView[], recent: DeskSheetView[], scope }
// Estimator desk queue: submitted trade-relevant sheets that are queued or in progress, soonest due first.
// scope=mine (default when the visitor has a session) shows only that demo workspace's work, so visitors
// testing at the same time do not see each other's sheets; scope=all shows every customer. Owner: Data.
import { ok, route } from "@/lib/domain/http";
import { currentWorkspaceId } from "@/lib/session";
import { deskQueue } from "@/lib/db/sheets";
import { getWorkspace } from "@/lib/db/workspaces";

export const GET = route(async (req) => {
  const wanted = req.nextUrl.searchParams.get("scope");
  const ws = wanted === "all" ? null : await getWorkspace(await currentWorkspaceId());
  const scope = ws ? "mine" : "all";
  const { sheets, recent } = await deskQueue(ws?.id ?? null);
  return ok({ sheets, recent, scope });
});
