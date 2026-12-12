// Data: end-to-end test of the core API logic against the real Supabase project, with fake Stripe and AI
// functions (so success and failure paths are both exercised). Creates one test workspace and deletes it.
// Run: npx tsx --conditions=react-server scripts/data-test-flow.ts
import { config } from "dotenv";
import { resolve } from "node:path";
import type { AiContracts, StripeContracts } from "../src/lib/contracts";
import { pdfToPageText } from "./data-pagetext";

config({ path: resolve(process.cwd(), ".env.local"), quiet: true });

let failures = 0;
const check = (cond: unknown, msg: string, extra?: unknown) => {
  if (cond) console.log(`  ok   ${msg}`);
  else {
    failures++;
    console.log(`  FAIL ${msg}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 600));
  }
};
async function expectHttp(p: Promise<unknown>, status: number, code: string) {
  try {
    await p;
    check(false, `expected HTTP ${status} ${code}, got success`);
    return null;
  } catch (e) {
    const err = e as { status?: number; extra?: Record<string, unknown>; message?: string };
    check(err.status === status && err.extra?.code === code, `HTTP ${status} ${code}: ${err.message}`, { status: err.status, code: err.extra?.code, message: err.message });
    return err;
  }
}

async function main() {
  const { db } = await import("../src/lib/db/client");
  const W = await import("../src/lib/db/workspaces");
  const J = await import("../src/lib/db/jobs");
  const S = await import("../src/lib/db/sets");
  const SH = await import("../src/lib/db/sheets");
  const D = await import("../src/lib/db/deliver");
  const V = await import("../src/lib/db/views");

  // ---- fake Stripe + AI ----
  let clock = new Date("2026-12-11T15:00:00Z");
  let available = 0;
  let usageFails = false;
  const calls: string[] = [];
  const stripe: StripeContracts = {
    stripeCreateCustomerWithClockAndQuote: async (i) => {
      calls.push(`create:${i.address.country}`);
      return { customerId: `cus_test_${i.workspaceId.slice(0, 12)}`, testClockId: `clock_test_${i.workspaceId.slice(0, 8)}`, quoteId: "qt_test_1", quotePdfUrl: null };
    },
    stripeUpdateCustomer: async () => void calls.push("update"),
    stripeClockNow: async () => clock,
    stripeRecordUsage: async (i) => {
      calls.push(`usage:${i.identifier}`);
      if (usageFails) throw new Error("Stripe is down (test)");
      return { ok: true, timestamp: Math.floor(clock.getTime() / 1000) };
    },
    stripeAvailableCreditCents: async () => available,
    stripeGrantLateCredit: async (i) => {
      calls.push(`late:${i.meter}:${i.amountCents}`);
      return { type: "credit_grant", id: `credgr_test_${calls.length}` };
    },
  };
  const deadAi: AiContracts = {
    aiSheetIndex: async () => {
      throw new Error("AI down (test)");
    },
    aiAddendumParse: async () => {
      throw new Error("AI down (test)");
    },
    aiChangeSummary: async (i) => `Test summary: ${i.boxes.length} changed areas on ${i.sheetNumber}.`,
    aiTakeoffAssist: async () => [],
  };
  const deps = { stripe, ai: deadAi };

  const pdf = (f: string) => pdfToPageText(resolve(process.cwd(), "public/samples/maine-3843", f));
  const [drawings, add1, add2, add3] = await Promise.all([pdf("drawings.pdf"), pdf("addendum-1.pdf"), pdf("addendum-2.pdf"), pdf("addendum-3.pdf")]);

  console.log("1. workspace");
  const created = await W.createDemoWorkspace("us", deps);
  let ws = created.ws;
  try {
    check(created.ok && ws.stripe_customer_id?.startsWith("cus_test_"), "demo workspace created with Stripe ids");
    check(ws.email?.endsWith("@lonestar-drywall.example") && ws.address.country === "US" && ws.address.postal_code === "78745", "fictional demo profile (Austin TX, .example email)");
    check(W.toWorkspaceView(ws).quote.id === "qt_test_1" && ws.status === "quoted", "WorkspaceView carries quote, status quoted");
    await expectHttp(W.updateProfile(ws, { address: { line1: "1 MG Road", city: "Gurugram", state: "HR", postal_code: "122002", country: "IN" } }, deps), 400, "india_not_supported");
    const upd = await W.updateProfile(ws, { contactName: "Estimating desk", address: { line1: "2417 Cedar Mill Loop", line2: "Suite 140", city: "Austin", state: "TX", postal_code: "78745", country: "US" } }, deps);
    check(upd.stripeSynced && calls.includes("update"), "profile update synced to Stripe");

    console.log("2. job + base set (AI down -> heuristics)");
    const job = await J.createJob(ws, { name: "TEST Wellness Center Re-Use", location: "Augusta, ME", bidDueAt: "2026-12-18T19:00:00.000Z", rush: false });
    check(job.status === "draft", "new job is draft");
    const base = await S.registerSet(ws, job, { kind: "base", path: "sample:maine-3843/drawings.pdf", fileName: "drawings.pdf", pages: drawings.length, pagesText: drawings }, deps);
    check(base.indexSource === "fallback" && base.warnings.length > 0, "fallback index used and warned", base.indexSource);
    check(base.sheets.length === 6, "6 sheets registered", base.sheets.length);
    const nums = base.sheets.map((s) => `${s.sheetNumber}:${s.status}`);
    console.log("     ", nums.join(" "));
    const relevant = base.sheets.filter((s) => s.tradeRelevant);
    check(relevant.length >= 2 && relevant.every((s) => s.status === "queued" && s.dueAt === null), "relevant sheets queued, not yet submitted", nums);
    check(base.job.status === "estimating", "job is estimating after upload", base.job.status);
    check(base.set.fileUrl === "/samples/maine-3843/drawings.pdf", "sample file URL served from /samples");
    const { data: pt } = await db().from("sheets").select("page_text").eq("id", base.sheets[4].id).single();
    const ptItems = ((pt as { page_text?: { items?: { str: string }[] } } | null)?.page_text?.items ?? []) as { str: string }[];
    check(ptItems.length > 100 && ptItems.every((i) => i.str.trim()), "page_text stored compactly per sheet");

    console.log("3. submit: rate card + prepaid credit check");
    await expectHttp(J.submitJob(ws, job.id, {}, deps), 409, "quote_not_accepted");
    ws = await W.patchWorkspace(ws.id, { stripe_subscription_id: `sub_test_${ws.id.slice(0, 8)}`, status: "active" });
    available = 0;
    const e402 = await expectHttp(J.submitJob(ws, job.id, {}, deps), 402, "insufficient_credits");
    check(e402?.extra?.needCents === relevant.length * 600 && e402?.extra?.haveCents === 0, "402 carries needCents and haveCents", e402?.extra);
    available = 6000;
    const sub = await J.submitJob(ws, job.id, {}, deps);
    check(sub.queuedSheets === relevant.length && sub.estimateCents === relevant.length * 600, "submit queued relevant sheets at $6", sub);
    check(sub.dueAt === "2026-12-17T19:00:00.000Z", "due time = bid due - 24 h", sub.dueAt);
    check(sub.job.status === "queued", "job queued", sub.job.status);
    check(sub.credit?.haveCents === 6000, "credit check used Stripe balance minus unbilled usage", sub.credit);
    await expectHttp(J.submitJob(ws, job.id, {}, deps), 409, "nothing_to_submit");

    console.log("4. desk: queue, start, deliver");
    const q = await SH.deskQueue(ws.id);
    check(q.sheets.length === relevant.length && q.sheets.every((s) => s.companyName === "Lone Star Drywall" && s.jobName.startsWith("TEST")), "desk queue lists submitted sheets with company and job", q.sheets.length);
    const ae101 = q.sheets.find((s) => s.sheetNumber === "AE101")!;
    const started = await SH.startSheet(ae101.id);
    check(started.status === "in_progress", "start -> in_progress");
    const jStarted = await J.getJob(ws.id, job.id);
    check(jStarted.status === "in_takeoff", "job in_takeoff after start", jStarted.status);
    await expectHttp(D.deliverSheet(ae101.id, [], deps), 400, "no_quantities");
    const qty = [
      { item: "Partition type A: 3-5/8in stud, 5/8in GWB both sides", unit: "LF", qty: 412.5, source: "estimator" as const },
      { item: "Doors (frames to wrap)", unit: "EA", qty: 14, source: "ai" as const },
    ];
    const d1 = await D.deliverSheet(ae101.id, qty, deps);
    check(d1.delivery.billed && d1.delivery.priceCents === 600 && d1.delivery.meter === "sheets_taken_off" && !d1.delivery.late, "delivered AE101: $6 on sheets_taken_off, on time", d1.delivery);
    check(d1.delivery.identifier === `job:${job.id}:sheet:AE101:rev:0:sheets_taken_off`, "identifier format", d1.delivery.identifier);
    check(d1.delivery.stripe[0]?.status === "sent", "meter event sent to Stripe");
    check(d1.sheet.quantities.length === 2 && d1.sheet.status === "delivered", "quantities stored, sheet delivered");
    const usageCalls = calls.filter((c) => c.startsWith("usage:")).length;
    const d1b = await D.deliverSheet(ae101.id, [], deps);
    check(d1b.delivery.alreadyDelivered && d1b.delivery.priceCents === 600, "second deliver returns the same result");
    check(calls.filter((c) => c.startsWith("usage:")).length === usageCalls, "no second meter event for a delivered sheet");
    const { count: evCount } = await db().from("usage_events").select("id", { count: "exact", head: true }).eq("job_id", job.id);
    check(evCount === 1, "one ledger row for one delivered sheet", evCount);

    console.log("5. render + addendum 1 + change");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const renderPath = `${ws.id}/${job.id}/${ae101.id}/test-render.png`;
    const signed = await db().storage.from("renders").createSignedUploadUrl(renderPath, { upsert: true });
    const up = await db().storage.from("renders").uploadToSignedUrl(renderPath, signed.data!.token, png, { contentType: "image/png" });
    check(!up.error, "uploaded a render through a signed upload URL", up.error);
    const rv = await SH.registerRender(ws, ae101.id, { imagePath: renderPath });
    check(!!rv.imageUrl && rv.imageUrl.includes("/storage/v1/object/sign/renders/"), "render registered, signed image URL returned");
    await expectHttp(SH.registerRender(ws, ae101.id, { imagePath: `someone-else/${job.id}/x.png` }), 403, "foreign_path");

    const a1 = await S.registerSet(ws, job, { kind: "addendum", path: "sample:maine-3843/addendum-1.pdf", fileName: "addendum-1.pdf", pages: add1.length, pagesText: add1 }, deps);
    const revised1 = a1.sheets.filter((s) => s.kind === "revised");
    console.log("     ", a1.sheets.map((s) => `${s.sheetNumber ?? "-"}:${s.kind}:${s.revision}:${s.status}`).join(" "));
    check(revised1.map((s) => s.sheetNumber).sort().join() === "AE101,AE501", "addendum 1 revises AE101 and AE501", revised1.map((s) => s.sheetNumber));
    check(revised1.every((s) => s.revision === "1" && !!s.architectQuote?.includes(s.sheetNumber!)), "revision 1 with the architect's own words", revised1.map((s) => [s.revision, s.architectQuote]));
    check(a1.sheets.filter((s) => s.kind === "narrative").every((s) => s.status === "excluded"), "narrative pages excluded");
    check(a1.set.narrative?.addendumNumber === 1 && !a1.set.narrative.specOnly, "narrative stored on the set");
    const ae501r1 = revised1.find((s) => s.sheetNumber === "AE501")!;
    const ae101r1 = revised1.find((s) => s.sheetNumber === "AE101")!;
    const ch0 = await SH.registerChange(ws, ae501r1.id, { boxes: [], ratio: 0, width: 2000, height: 1428, visiblyChanged: false }, deps);
    check(ch0.sheet.status === "unchanged" && ch0.sheet.change?.visiblyChanged === false, "AE501 rev 1 with no visible change -> unchanged");
    const cropPath = `${ws.id}/${job.id}/${ae101r1.id}/crop-new.png`;
    const s2 = await db().storage.from("renders").createSignedUploadUrl(cropPath, { upsert: true });
    await db().storage.from("renders").uploadToSignedUrl(cropPath, s2.data!.token, png, { contentType: "image/png" });
    const ch1 = await SH.registerChange(ws, ae101r1.id, { boxes: [{ x: 10, y: 20, w: 300, h: 120 }], ratio: 0.012, width: 2000, height: 1428, visiblyChanged: true, newCropPath: cropPath, oldCropPath: renderPath }, deps);
    check(ch1.summarySource === "ai" && ch1.sheet.change?.summary?.startsWith("Test summary") && ch1.sheet.status === "queued", "AE101 rev 1 change summarised by AI from crops", ch1.sheet.change);
    await expectHttp(SH.registerChange(ws, ae101.id, { boxes: [], ratio: 0, width: 1, height: 1, visiblyChanged: false }, deps), 409, "not_revised");

    let detail = await J.jobDetail(ws, job.id);
    const lbl = (l: { label: string; cents: number; status: string }) => `${l.status} ${l.cents} ${l.label}`;
    console.log("      bill:", detail.billLines.map(lbl).join(" | "));
    check(detail.billLines.some((l) => l.status === "free" && l.label.startsWith("AE501 rev 1 replaced in Addendum 1 but nothing visibly changed")), "$0 line for the unchanged replaced sheet");
    check(detail.billLines.some((l) => l.status === "pending" && l.label.startsWith("AE101 rev 1, replaced in Addendum 1") && l.cents === 300 && !!l.quote), "pending $3 line for AE101 rev 1 with the quote");
    check(detail.billLines.some((l) => l.status === "billed" && l.label === "Sheets taken off: 1 x $6.00"), "billed takeoff line");
    check(detail.unsubmitted.sheets === 1 && detail.unsubmitted.estimateCents === 300, "1 revised sheet waiting for submit at $3", detail.unsubmitted);

    console.log("6. submit addendum, expire, late delivery -> credit");
    const sub2 = await J.submitJob(ws, job.id, {}, deps);
    check(sub2.queuedSheets === 1 && sub2.estimateCents === 300, "addendum submit queues 1 revised sheet at $3", sub2);
    clock = new Date("2026-12-11T16:00:00Z");
    const ex = await J.expireJob(ws, job.id, deps);
    check(ex.expiredSheets === relevant.length - 1 + 1 && ex.dueAt === "2026-12-11T15:59:00.000Z", "expire moved due times to clock - 1 min", ex);
    clock = new Date("2026-12-11T18:10:00Z");
    const d2 = await D.deliverSheet(ae101r1.id, [{ item: "Partition type A (revised area)", unit: "LF", qty: 38, source: "estimator" }], deps);
    check(d2.delivery.late && d2.delivery.meter === "sheets_revised" && d2.delivery.priceCents === 300, "late revised delivery billed at $3", d2.delivery);
    check(d2.delivery.credit?.amountCents === 300 && d2.delivery.credit.items[0].status === "sent", "late credit of $3 granted", d2.delivery.credit);
    check(d2.delivery.lateBy === "2 h 11 min", "late by 2 h 11 min", d2.delivery.lateBy);
    check(d2.sheet.status === "credited" && d2.sheet.late, "late sheet with a credit is status credited", d2.sheet.status);
    check(d2.delivery.identifier.endsWith(":sheet:AE101:rev:1:sheets_revised"), "revised identifier", d2.delivery.identifier);

    console.log("7. addendum 3 (specs only) and addendum 2");
    const a3 = await S.registerSet(ws, job, { kind: "addendum", path: "sample:maine-3843/addendum-3.pdf", fileName: "addendum-3.pdf", pages: add3.length, pagesText: add3 }, deps);
    check(a3.set.narrative?.specOnly === true && a3.sheets.every((s) => s.status === "excluded"), "addendum 3 spec-only: nothing billable");
    const a2 = await S.registerSet(ws, job, { kind: "addendum", path: "sample:maine-3843/addendum-2.pdf", fileName: "addendum-2.pdf", pages: add2.length, pagesText: add2 }, deps);
    const rev2 = a2.sheets.filter((s) => s.kind === "revised");
    console.log("     ", rev2.map((s) => `${s.sheetNumber}:rev${s.revision}:${s.status}:${s.tradeRelevant}`).join(" "));
    check(rev2.map((s) => s.sheetNumber).sort().join() === "AD101,AE101,AE501" && rev2.every((s) => s.revision === "2"), "addendum 2 revises AD101, AE101, AE501 as rev 2");
    const { data: sup } = await db().from("sheets").select("id, supersedes_sheet_id, sheet_number").in("id", rev2.map((s) => s.id));
    check((sup ?? []).find((r) => r.sheet_number === "AE101")?.supersedes_sheet_id === ae101r1.id, "AE101 rev 2 supersedes AE101 rev 1");

    console.log("8. Stripe failure then retry");
    usageFails = true;
    const ad101 = q.sheets.find((s) => s.sheetNumber === "AD101");
    const ae501 = q.sheets.find((s) => s.sheetNumber === "AE501")!;
    const d3 = await D.deliverSheet(ae501.id, [{ item: "Gypsum board ceiling", unit: "SF", qty: 640, source: "estimator" }], deps);
    check(d3.delivery.stripe[0]?.status === "failed" && ["delivered", "credited"].includes(d3.sheet.status), "Stripe failure stored, sheet still delivered", d3.delivery.stripe);
    usageFails = false;
    const d3b = await D.deliverSheet(ae501.id, [], deps);
    check(d3b.delivery.stripe[0]?.status === "sent" && d3b.delivery.alreadyDelivered, "retry sends the failed meter event", d3b.delivery.stripe);
    if (ad101) {
      const d4 = await D.deliverSheet(ad101.id, [{ item: "Patch at removed walls", unit: "SF", qty: 120, source: "estimator" }], deps);
      check(d4.delivery.late && d4.delivery.credit?.amountCents === 600, "AD101 late: $6 credit", d4.delivery.credit);
    }

    detail = await J.jobDetail(ws, job.id);
    console.log("      bill lines:");
    for (const l of detail.billLines) console.log(`        [${l.status}] ${l.label}  ${l.cents}  ${l.sheets.join(",")}${l.note ? `  (${l.note.slice(0, 90)})` : ""}`);
    console.log("      totals:", JSON.stringify(detail.bill), "status:", detail.status, "counts:", JSON.stringify(detail.sheetCounts));
    check(detail.billLines.some((l) => l.label === "Addendum 3: specifications only" && l.cents === 0), "$0 line for the spec-only addendum");
    check(detail.billLines.some((l) => l.status === "credit" && l.cents === -300), "late credit line -$3");
    const list = await V.listJobViews(ws.id);
    check(list.length === 1 && list[0].estimateCents === detail.bill.totalCents, "job list estimate equals the bill total", [list[0]?.estimateCents, detail.bill.totalCents]);

    console.log("9. desk detail + relevance override");
    const dd = await SH.deskSheetDetail(ae101r1.id);
    check(dd.previous?.id === ae101.id && dd.previous.quantities.length === 2, "desk detail includes the previous version with its quantities");
    check(dd.page?.width === 3024 && dd.setFileUrl === "/samples/maine-3843/addendum-1.pdf", "desk detail has page size and set file", dd.page);
    const gi = a2.sheets.find((s) => s.kind === "narrative")!;
    await expectHttp(SH.setRelevance(ws, gi.id, true), 409, "narrative");
    const toggle = rev2.find((s) => s.status === "queued")!;
    const off = await SH.setRelevance(ws, toggle.id, false);
    check(off.status === "excluded" && !off.tradeRelevant, "customer can exclude an unsubmitted sheet");
    const on = await SH.setRelevance(ws, toggle.id, true);
    check(on.status === "queued" && on.tradeRelevant, "and include it again");
    await expectHttp(SH.setRelevance(ws, ae101.id, false), 409, "already_submitted");
  } finally {
    await db().from("workspaces").delete().eq("id", ws.id);
    const { data: files } = await db().storage.from("renders").list(`${ws.id}`, { limit: 100 });
    if (files?.length) {
      const all: string[] = [];
      for (const f of files) {
        const { data: sub } = await db().storage.from("renders").list(`${ws.id}/${f.name}`, { limit: 100 });
        for (const g of sub ?? []) {
          const { data: leaf } = await db().storage.from("renders").list(`${ws.id}/${f.name}/${g.name}`, { limit: 100 });
          for (const h of leaf ?? []) all.push(`${ws.id}/${f.name}/${g.name}/${h.name}`);
        }
      }
      if (all.length) await db().storage.from("renders").remove(all);
    }
    console.log(`cleanup: deleted test workspace ${ws.id.slice(0, 8)}`);
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
