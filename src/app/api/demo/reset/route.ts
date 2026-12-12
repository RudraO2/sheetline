// POST /api/demo/reset -> { workspace, clock, oldClockDeleted }. Owner: Stripe. Sandbox only.
// Starts this visitor's workspace over on a new Stripe test clock: new customer and rate card quote, old clock deleted
// (with its customer and subscription), jobs, usage, credits, invoices and the event feed removed. Same session cookie.
import { PERSONAS, toPersonaKey } from "@/lib/domain/demo";
import { toWorkspaceView } from "@/lib/db/workspaces";
import type { WorkspaceRow as DataWorkspaceRow } from "@/lib/db/rows";
import { resetWorkspace } from "@/lib/stripe/demo";
import { handler, ok, requireWorkspace } from "@/lib/stripe/http";

export const maxDuration = 60;

export const POST = handler(async () => {
  const ws = await requireWorkspace();
  const result = await resetWorkspace(ws, PERSONAS[toPersonaKey((ws as { persona?: string | null }).persona)].address);
  return ok({
    workspace: toWorkspaceView(result.workspace as unknown as DataWorkspaceRow),
    clock: result.clock,
    clockNow: result.clock?.frozenTime ?? null,
    oldClockDeleted: result.oldClockDeleted,
  });
});
