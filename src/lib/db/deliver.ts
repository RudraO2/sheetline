// Sheet delivery: the billable moment. Owner: Data. Server only.
// Order of work, so a retry can never bill a sheet twice and a failure never loses a charge:
// 1. our ledger row in usage_events (unique identifier = the lock), 2. quantities, 3. Stripe meter event,
// 4. sheet marked delivered, 5. late credit if we missed the promised time, 6. job status.
// Calling deliver again on a delivered sheet returns the same result and retries any Stripe call that failed.
import "server-only";
import { db } from "./client";
import { clockNow, defaultDeps, type Deps } from "./deps";
import { refreshJobStatus } from "./jobs";
import { getSheetCtx, type SheetCtx } from "./sheets";
import { usedThisPeriod } from "./usage";
import { QTY_COLS, selectAll, toSheetView } from "./views";
import { getWorkspace } from "./workspaces";
import type { CreditRow, UsageEventRow, WorkspaceRow } from "./rows";
import type { Meter, QuantityInput } from "../types";
import { RUSH_SHEET_CENTS, rateCard, unitPriceCents } from "../domain/pricing";
import { formatDuration, meterForKind, meterIdentifier, sheetKey } from "../domain/jobs";
import { HttpError, errorText, withTimeout } from "../domain/util";
import { signPaths } from "./storage";

const IN_FLIGHT_MS = 20_000;

export type DeliveryResult = {
  sheetId: string;
  jobId: string;
  sheetLabel: string;
  meter: "sheets_taken_off" | "sheets_revised";
  identifier: string;
  priceCents: number;
  billed: boolean; // false when another page with the same sheet number and revision was already billed
  duplicateOf: string | null;
  rush: { identifier: string; priceCents: number } | null;
  late: boolean;
  lateBy: string | null; // "2 h 10 min"
  dueAt: string | null;
  deliveredAt: string;
  credit: {
    amountCents: number;
    items: { meter: Meter; amountCents: number; status: string; stripeObjectId: string | null; stripeObjectType: string | null; error: string | null }[];
  } | null;
  stripe: { meter: Meter; identifier: string; status: string; error: string | null }[];
  alreadyDelivered: boolean;
  quantities: number;
};

const label = (s: SheetCtx) => `${s.sheet_number ?? `page ${s.page_index + 1}`}${s.revision && s.revision !== "0" ? ` rev ${s.revision}` : ""}`;

async function eventByIdentifier(identifier: string) {
  const { data } = await db().from("usage_events").select("*").eq("identifier", identifier).maybeSingle();
  return (data as UsageEventRow | null) ?? null;
}

/** Inserts the ledger row, or returns the row that already holds this identifier. */
async function claimEvent(row: Omit<UsageEventRow, "id" | "created_at" | "error" | "stripe_status" | "value"> & { value: number }) {
  const { data, error } = await db()
    .from("usage_events")
    .insert({ ...row, stripe_status: "pending" })
    .select("*")
    .single();
  if (!error) return { event: data as UsageEventRow, fresh: true };
  if (error.code === "23505") {
    const existing = await eventByIdentifier(row.identifier);
    if (existing) return { event: existing, fresh: false };
  }
  throw new Error(`usage ledger insert failed: ${error.message}`);
}

async function sendUsage(ws: WorkspaceRow | null, ev: UsageEventRow, deps: Deps) {
  if (ev.stripe_status === "sent") return { status: "sent", error: null as string | null };
  let status: "sent" | "failed" = "failed";
  let error: string | null = null;
  if (!ws?.stripe_customer_id) {
    error = "Billing is not set up for this customer yet.";
  } else {
    try {
      const res = await withTimeout(
        deps.stripe.stripeRecordUsage({
          workspaceId: ws.id,
          customerId: ws.stripe_customer_id,
          testClockId: ws.stripe_test_clock_id,
          meter: ev.meter,
          value: Number(ev.value) || 1,
          identifier: ev.identifier,
        }),
        20_000,
        "Stripe meter event",
      );
      if (res?.ok) status = "sent";
      else error = res?.error ? errorText(res.error) : "Stripe did not accept the meter event.";
    } catch (err) {
      error = errorText(err);
    }
  }
  await db().from("usage_events").update({ stripe_status: status, error }).eq("id", ev.id);
  if (error) console.error("[data] stripeRecordUsage failed", ev.identifier, error);
  return { status, error };
}

async function grantLate(ws: WorkspaceRow | null, s: SheetCtx, ev: UsageEventRow, lateBy: string, deps: Deps) {
  const amount = Number(ev.price_cents) || 0;
  if (amount <= 0) return null;
  const note = `Late: job ${s.jobs.name}, sheet ${label(s)}${ev.meter === "rush_sheets" ? " (rush surcharge)" : ""}, ${lateBy} after the promised time`;
  let credit: CreditRow | null = null;
  const ins = await db()
    .from("credits")
    .insert({
      workspace_id: s.jobs.workspace_id,
      job_id: s.job_id,
      sheet_id: s.id,
      kind: "late",
      meter: ev.meter,
      amount_cents: amount,
      stripe_status: "pending",
      note,
    })
    .select("*")
    .single();
  if (!ins.error) credit = ins.data as CreditRow;
  else if (ins.error.code === "23505") {
    const { data } = await db().from("credits").select("*").eq("sheet_id", s.id).eq("meter", ev.meter).eq("kind", "late").maybeSingle();
    credit = data as CreditRow | null;
  } else throw new Error(`credit insert failed: ${ins.error.message}`);
  if (!credit) return null;
  if (credit.stripe_status === "sent") return credit;

  let patch: Partial<CreditRow>;
  if (!ws?.stripe_customer_id) {
    patch = { stripe_status: "failed", error: "Billing is not set up for this customer yet." };
  } else {
    try {
      const res = await withTimeout(
        deps.stripe.stripeGrantLateCredit({
          workspaceId: ws.id,
          customerId: ws.stripe_customer_id,
          meter: ev.meter,
          amountCents: amount,
          label: `Late: job ${s.jobs.name}, sheet ${label(s)}${ev.meter === "rush_sheets" ? " (rush)" : ""}`.slice(0, 100),
          sheetId: s.id,
        }),
        25_000,
        "Stripe late credit",
      );
      patch = { stripe_status: "sent", error: null, stripe_object_id: res.id, stripe_object_type: res.type };
    } catch (err) {
      patch = { stripe_status: "failed", error: errorText(err) };
      console.error("[data] stripeGrantLateCredit failed", s.id, ev.meter, patch.error);
    }
  }
  const { data: updated } = await db().from("credits").update(patch).eq("id", credit.id).select("*").single();
  return (updated as CreditRow | null) ?? { ...credit, ...patch };
}

export async function deliverSheet(sheetId: string, quantities: QuantityInput[], deps: Deps = defaultDeps) {
  const s = await getSheetCtx(sheetId);
  const ws = await getWorkspace(s.jobs.workspace_id);
  if (!s.trade_relevant || s.status === "excluded") throw new HttpError(409, "This sheet has no drywall or paint work, so it is not billed.", { code: "not_billable" });
  if (s.status === "unchanged") throw new HttpError(409, "This replaced sheet has no visible change, so there is nothing to deliver or bill.", { code: "unchanged" });
  if (!s.due_at) throw new HttpError(409, "The customer has not submitted this sheet yet.", { code: "not_submitted" });

  const alreadyDone = s.status === "delivered" || s.status === "credited";
  if (!alreadyDone && !quantities.length) throw new HttpError(400, "Add at least one checked quantity before delivering the sheet.", { code: "no_quantities" });

  const meter = meterForKind(s.kind);
  const key = sheetKey({ sheet_number: s.sheet_number, page_index: s.page_index, setSeq: s.plan_sets.seq });
  const identifier = meterIdentifier({ jobId: s.job_id, sheetKey: key, revision: s.revision, meter });
  const rushIdentifier = s.rush ? meterIdentifier({ jobId: s.job_id, sheetKey: key, revision: s.revision, meter: "rush_sheets" }) : null;
  const [now, existing] = await Promise.all([clockNow(ws, deps), eventByIdentifier(identifier)]);

  // 1. Ledger row: the unique identifier makes this the only place a sheet can become billable.
  let ev = existing;
  let fresh = false;
  if (!ev && !alreadyDone) {
    const used = await usedThisPeriod(s.jobs.workspace_id, meter);
    const claimed = await claimEvent({
      workspace_id: s.jobs.workspace_id,
      sheet_id: s.id,
      job_id: s.job_id,
      meter,
      value: 1,
      identifier,
      price_cents: unitPriceCents(meter, used, ws?.currency),
      occurred_at: now.toISOString(),
    });
    ev = claimed.event;
    fresh = claimed.fresh;
  }
  const duplicateOf = ev && ev.sheet_id !== s.id ? ev.sheet_id ?? "unknown" : null;
  if (ev && !fresh && !duplicateOf && !alreadyDone && Date.now() - new Date(ev.created_at).getTime() < IN_FLIGHT_MS) {
    throw new HttpError(409, "This sheet is being delivered right now. Refresh in a few seconds.", { code: "delivery_in_progress" });
  }
  const billed = !!ev && !duplicateOf;

  let rushEv: UsageEventRow | null = null;
  if (billed && rushIdentifier) {
    rushEv = await eventByIdentifier(rushIdentifier);
    if (!rushEv) {
      rushEv = (
        await claimEvent({
          workspace_id: s.jobs.workspace_id,
          sheet_id: s.id,
          job_id: s.job_id,
          meter: "rush_sheets",
          value: 1,
          identifier: rushIdentifier,
          price_cents: rateCard(ws?.currency).rushCents,
          occurred_at: ev!.occurred_at,
        })
      ).event;
    }
  }

  // 2. Quantities (first delivery, or finishing one that stopped half way).
  let qtyCount = 0;
  if (!alreadyDone) {
    await db().from("quantities").delete().eq("sheet_id", s.id);
    if (quantities.length) {
      const { error } = await db()
        .from("quantities")
        .insert(quantities.map((q) => ({ sheet_id: s.id, item: q.item, unit: q.unit, qty: q.qty, source: q.source, meta: q.meta ?? {} })));
      if (error) throw new Error(`quantities insert failed: ${error.message}`);
    }
    qtyCount = quantities.length;
  } else {
    const { count } = await db().from("quantities").select("id", { count: "exact", head: true }).eq("sheet_id", s.id);
    qtyCount = count ?? 0;
  }

  // 3. Stripe meter events (never throws; failures are stored and retried on the next call).
  // The meter and rush events are independent (own identifiers), so they go out together.
  const stripe: DeliveryResult["stripe"] = await Promise.all(
    [billed ? ev : null, rushEv]
      .filter((x): x is UsageEventRow => !!x)
      .map(async (e) => {
        const r = await sendUsage(ws, e, deps);
        return { meter: e.meter, identifier: e.identifier, status: r.status, error: r.error };
      }),
  );

  // 4. Sheet delivered. Late is decided once, against the clock time of the first delivery.
  const deliveredAt = alreadyDone && s.delivered_at ? s.delivered_at : now.toISOString();
  const late = alreadyDone ? s.late : now.getTime() > new Date(s.due_at).getTime();
  if (!alreadyDone) {
    const { error } = await db()
      .from("sheets")
      .update({
        status: "delivered",
        delivered_at: deliveredAt,
        late,
        billed_meter: billed ? meter : null,
        price_cents: billed ? Number(ev!.price_cents) || 0 : 0,
      })
      .eq("id", s.id);
    if (error) throw new Error(`sheet update failed: ${error.message}`);
  }
  const lateBy = late ? formatDuration(new Date(deliveredAt).getTime() - new Date(s.due_at).getTime()) : null;

  // 5. Late credit: the whole charge for this sheet (meter price and rush) comes back.
  let credit: DeliveryResult["credit"] = null;
  if (late && billed) {
    const events = [ev!, rushEv].filter((x): x is UsageEventRow => !!x);
    const granted = await Promise.all(events.map((e) => grantLate(ws, s, e, lateBy!, deps)));
    const items: NonNullable<DeliveryResult["credit"]>["items"] = [];
    granted.forEach((c, i) => {
      if (!c) return;
      items.push({
        meter: events[i].meter,
        amountCents: c.amount_cents,
        status: c.stripe_status ?? "sent",
        stripeObjectId: c.stripe_object_id,
        stripeObjectType: c.stripe_object_type,
        error: c.error,
      });
    });
    credit = { amountCents: items.reduce((n, i) => n + i.amountCents, 0), items };
    // The sheet's charge came back: delivered -> credited. Our credits row is the record; a Stripe failure is retried
    // on the next deliver call and shows as "not confirmed yet" on the bill line.
    if (items.length) {
      const { error } = await db().from("sheets").update({ status: "credited" }).eq("id", s.id).eq("status", "delivered");
      if (error) throw new Error(`sheet credit status update failed: ${error.message}`);
    }
  }

  // 6. Job status.
  const [job, fresh2, qrows] = await Promise.all([
    refreshJobStatus(s.job_id),
    getSheetCtx(sheetId),
    selectAll<{ sheet_id: string; item: string; unit: string; qty: number; source: "ai" | "estimator" }>((a, b) =>
      db().from("quantities").select(QTY_COLS).eq("sheet_id", sheetId).order("created_at").order("id").range(a, b),
    ),
  ]);
  const urls = await signPaths("renders", [fresh2.image_path, fresh2.thumb_path]);
  const result: DeliveryResult = {
    sheetId: s.id,
    jobId: s.job_id,
    sheetLabel: label(s),
    meter,
    identifier,
    priceCents: billed ? Number(ev!.price_cents) || 0 : 0,
    billed,
    duplicateOf,
    rush: rushEv ? { identifier: rushEv.identifier, priceCents: Number(rushEv.price_cents) || RUSH_SHEET_CENTS } : null,
    late,
    lateBy,
    dueAt: s.due_at,
    deliveredAt,
    credit,
    stripe,
    alreadyDelivered: alreadyDone || (!fresh && !!ev && !duplicateOf),
    quantities: qtyCount,
  };
  return {
    delivery: result,
    sheet: {
      ...toSheetView(fresh2, { set: fresh2.plan_sets, urls, quantities: qrows }),
      jobId: s.job_id,
      jobName: s.jobs.name,
      companyName: ws?.company_name ?? "Customer",
      bidDueAt: s.jobs.bid_due_at,
      rush: s.rush,
    },
    job: { id: job.id, status: job.status },
  };
}
