// POST /api/sheets/[id]/deliver { quantities: QuantityInput[] } (estimator desk) -> { delivery, sheet, job }
// The billable moment: ledger row, quantities, Stripe meter event, late credit. Calling it again on a delivered
// sheet returns the same result and retries any Stripe call that failed (quantities may then be omitted).
// Owner: Data.
import { z } from "zod";
import { idParam, ok, readJson, route, type IdContext } from "@/lib/domain/http";
import { quantityInputSchema } from "@/lib/domain/schemas";
import { deliverSheet } from "@/lib/db/deliver";

export const maxDuration = 60;

const schema = z.object({ quantities: z.array(quantityInputSchema).max(500).default([]) });

export const POST = route(async (req, ctx: IdContext) => {
  const id = await idParam(ctx, "That sheet");
  const body = await readJson(req, schema);
  return ok(await deliverSheet(id, body.quantities));
});
