// Jobs: create, update, status refresh, submit (with the prepaid credit check) and the demo "expire". Owner: Data.
import "server-only";
import { db } from "./client";
import { clockNow, defaultDeps, type Deps } from "./deps";
import { periodStart, unbilledCentsThisPeriod, usedThisPeriod } from "./usage";
import { buildJobDetail, loadSetsLite, selectAll } from "./views";
import { SHEET_COLS, type JobRow, type SheetRow, type WorkspaceRow } from "./rows";
import { OPEN_STATUSES, computeDueAt, deriveJobStatus, isUnsubmitted } from "../domain/jobs";
import { estimateSubmitCents, type BillSet } from "../domain/bill";
import { formatMoney, rateCard, unitPriceCents } from "../domain/pricing";
import { HttpError, errorText, notFound, withTimeout } from "../domain/util";

export async function getJob(workspaceId: string, jobId: string): Promise<JobRow> {
  const { data, error } = await db().from("jobs").select("*").eq("id", jobId).maybeSingle();
  if (error) throw new Error(`job lookup failed: ${error.message}`);
  if (!data || (data as JobRow).workspace_id !== workspaceId) throw notFound("That job");
  return data as JobRow;
}

export async function createJob(ws: WorkspaceRow, input: { name: string; location?: string | null; bidDueAt?: string | null; rush?: boolean }) {
  const { data, error } = await db()
    .from("jobs")
    .insert({
      workspace_id: ws.id,
      name: input.name,
      location: input.location ?? null,
      bid_due_at: input.bidDueAt ?? null,
      rush: input.rush ?? false,
      status: "draft",
    })
    .select("*")
    .single();
  if (error) throw new Error(`job insert failed: ${error.message}`);
  return data as JobRow;
}

export async function updateJob(ws: WorkspaceRow, jobId: string, patch: { name?: string; location?: string | null; bidDueAt?: string | null; rush?: boolean }) {
  await getJob(ws.id, jobId);
  const row: Partial<JobRow> = {};
  if (patch.name !== undefined) row.name = patch.name;
  if (patch.location !== undefined) row.location = patch.location;
  if (patch.bidDueAt !== undefined) row.bid_due_at = patch.bidDueAt;
  if (patch.rush !== undefined) row.rush = patch.rush;
  if (!Object.keys(row).length) return getJob(ws.id, jobId);
  const { data, error } = await db().from("jobs").update(row).eq("id", jobId).select("*").single();
  if (error) throw new Error(`job update failed: ${error.message}`);
  return data as JobRow;
}

/** Recomputes jobs.status from its sheets (see deriveJobStatus) and stores it. Returns the fresh row. */
export async function refreshJobStatus(jobId: string): Promise<JobRow> {
  const [{ count }, sheets] = await Promise.all([
    db().from("plan_sets").select("id", { count: "exact", head: true }).eq("job_id", jobId).neq("status", "failed"),
    selectAll<Pick<SheetRow, "trade_relevant" | "status" | "due_at">>((a, b) =>
      db().from("sheets").select("id, trade_relevant, status, due_at").eq("job_id", jobId).order("id").range(a, b),
    ),
  ]);
  const status = deriveJobStatus((count ?? 0) > 0, sheets);
  const { data, error } = await db().from("jobs").update({ status }).eq("id", jobId).select("*").single();
  if (error) throw new Error(`job status update failed: ${error.message}`);
  return data as JobRow;
}

export async function jobDetail(ws: WorkspaceRow, jobId: string) {
  return buildJobDetail(await getJob(ws.id, jobId));
}

/** Submitted sheets still waiting at the desk across all of this customer's jobs, priced like the bill does. */
async function committedAtDesk(workspaceId: string, used: number, currency: string) {
  const rc = rateCard(currency);
  const rows = await selectAll<Pick<SheetRow, "kind" | "rush">>((a, b) =>
    db()
      .from("sheets")
      .select("id, kind, rush, jobs!inner(workspace_id)")
      .eq("jobs.workspace_id", workspaceId)
      .eq("trade_relevant", true)
      .in("status", OPEN_STATUSES)
      .not("due_at", "is", null)
      .order("id")
      .range(a, b),
  );
  let cents = 0;
  let takeoff = 0;
  for (const r of rows) {
    if (r.kind === "revised") cents += rc.revisedCents;
    else cents += unitPriceCents("sheets_taken_off", used + takeoff++, currency);
    if (r.rush) cents += rc.rushCents;
  }
  return { cents, takeoffSheets: takeoff, sheets: rows.length };
}

export type SubmitResult = Awaited<ReturnType<typeof submitJob>>;

/**
 * Sends the job's unsubmitted trade-relevant sheets to the estimator desk.
 * Prepaid tier: the estimate must fit in the sheet credits left. stripeAvailableCreditCents (Stripe owner) already
 * returns the credit balance minus this period's delivered usage from our ledger, so here we only subtract work
 * already at the desk. Otherwise 402 with needCents and haveCents.
 * Trusted tier: no check here; the Stripe billing threshold caps spend.
 */
export async function submitJob(ws: WorkspaceRow, jobId: string, opts: { rush?: boolean } = {}, deps: Deps = defaultDeps) {
  let job = await getJob(ws.id, jobId);
  if (opts.rush !== undefined && opts.rush !== job.rush) job = await updateJob(ws, jobId, { rush: opts.rush });

  if (!ws.stripe_customer_id) {
    throw new HttpError(409, "Billing is not set up for this workspace yet. Retry billing setup on the onboarding page.", { code: "billing_not_set_up" });
  }
  if (!ws.stripe_subscription_id && ws.status !== "active") {
    throw new HttpError(409, "Accept the rate card before sending work to the estimating desk.", { code: "quote_not_accepted" });
  }

  const [sets, sheets] = await Promise.all([
    loadSetsLite(jobId),
    selectAll<SheetRow>((a, b) => db().from("sheets").select(SHEET_COLS).eq("job_id", jobId).order("page_index").order("id").range(a, b)),
  ]);
  if (!sets.length) throw new HttpError(409, "Upload the plan set before submitting.", { code: "no_plan_set" });
  const toSubmit = sheets.filter(isUnsubmitted);
  if (!toSubmit.length) {
    throw new HttpError(409, "There are no new sheets to send. Everything relevant is already at the desk or delivered.", { code: "nothing_to_submit" });
  }

  // Stripe calls (clock, credit balance) run alongside the ledger reads.
  const creditP =
    ws.tier === "prepaid"
      ? withTimeout(deps.stripe.stripeAvailableCreditCents(ws.stripe_customer_id), 15_000, "Stripe credit balance").then(Number)
      : Promise.resolve(Number.NaN);
  creditP.catch(() => undefined); // awaited below; avoid an unhandled rejection while the ledger reads run
  const [now, since] = await Promise.all([clockNow(ws, deps), periodStart(ws.id)]);
  const used = await usedThisPeriod(ws.id, "sheets_taken_off", since);
  const committed = await committedAtDesk(ws.id, used, ws.currency);
  const billSets: BillSet[] = sets.map((s) => ({ id: s.id, kind: s.kind, seq: s.seq, narrative: s.narrative }));
  const estimate = estimateSubmitCents({ sheets: toSubmit, sets: billSets, usedThisPeriod: used + committed.takeoffSheets, rush: job.rush, currency: ws.currency });

  let credit: { availableCents: number; unbilledCents: number; atDeskCents: number; haveCents: number } | null = null;
  if (ws.tier === "prepaid") {
    let available: number;
    try {
      available = await creditP;
      if (!Number.isFinite(available)) throw new Error("credit balance is not a number");
    } catch (err) {
      console.error("[data] stripeAvailableCreditCents failed", ws.id, errorText(err));
      throw new HttpError(503, "We could not check your sheet credits with Stripe. Try again in a moment.", { code: "credits_unavailable" });
    }
    // `available` is already net of this period's delivered usage. Report the gross figure next to the usage
    // so the UI can explain it ("Stripe shows $X in grants, $Y used this month, $Z held at the desk").
    const unbilled = await unbilledCentsThisPeriod(ws.id, since);
    const have = Math.max(0, available - committed.cents);
    credit = { availableCents: available + unbilled, unbilledCents: unbilled, atDeskCents: committed.cents, haveCents: have };
    if (estimate.cents > have) {
      throw new HttpError(
        402,
        `This job needs ${formatMoney(estimate.cents, ws.currency)} of sheet credits and you have ${formatMoney(have, ws.currency)} left. Buy a 50-sheet pack, or remove sheets you do not need.`,
        { code: "insufficient_credits", needCents: estimate.cents, ...credit },
      );
    }
  }

  const dueAt = computeDueAt({ now, rush: job.rush, bidDueAt: job.bid_due_at });
  const { data: updated, error } = await db()
    .from("sheets")
    .update({ due_at: dueAt.toISOString(), submitted_at: now.toISOString(), rush: job.rush })
    .eq("job_id", jobId)
    .eq("trade_relevant", true)
    .eq("status", "queued")
    .is("due_at", null)
    .select("id");
  if (error) throw new Error(`submit update failed: ${error.message}`);

  const fresh = await refreshJobStatus(jobId);
  const detail = await buildJobDetail(fresh);
  await db().from("jobs").update({ estimate_cents: detail.bill.totalCents }).eq("id", jobId);
  return {
    job: { ...detail, estimateCents: detail.bill.totalCents },
    queuedSheets: updated?.length ?? 0,
    estimateCents: estimate.cents,
    dueAt: dueAt.toISOString(),
    clockNow: now.toISOString(),
    credit,
  };
}

/** Demo control: makes every sheet of this job still at the desk overdue (clock now minus 1 minute). */
export async function expireJob(ws: WorkspaceRow, jobId: string, deps: Deps = defaultDeps) {
  await getJob(ws.id, jobId);
  const now = await clockNow(ws, deps);
  const past = new Date(now.getTime() - 60_000).toISOString();
  const { data, error } = await db()
    .from("sheets")
    .update({ due_at: past })
    .eq("job_id", jobId)
    .eq("trade_relevant", true)
    .in("status", OPEN_STATUSES)
    .not("due_at", "is", null)
    .select("id");
  if (error) throw new Error(`expire update failed: ${error.message}`);
  if (!data?.length) {
    throw new HttpError(409, "Nothing from this job is waiting at the desk. Submit the job first.", { code: "nothing_at_desk" });
  }
  const fresh = await refreshJobStatus(jobId);
  return { job: await buildJobDetail(fresh), expiredSheets: data.length, dueAt: past, clockNow: now.toISOString() };
}
