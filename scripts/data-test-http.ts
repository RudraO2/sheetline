// Data: end-to-end HTTP test of the core API through the running dev server, with real Stripe sandbox calls
// and the real Supabase project. Walks the demo flow: /start -> job -> upload drawings.pdf + page text -> base set
// -> submit (402 without credits, then success) -> desk start/deliver (meter events, duplicate and parallel
// delivery bill once) -> expire + late delivery (credit) -> addendum 1 (revised sheets, architect quotes) and
// addendum 3 (specs only, $0) -> addendum submit + revised delivery -> job bill lines.
// Cleans up after itself: workspace rows, uploads, and the Stripe test clock (which deletes its sandbox customer).
// Run (dev server on :3000): npx tsx --conditions=react-server scripts/data-test-http.ts [baseUrl] [--keep]
import { config } from "dotenv";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pdfToPageText } from "./data-pagetext";

config({ path: resolve(process.cwd(), ".env.local"), quiet: true });
const BASE = process.argv.slice(2).find((a) => a.startsWith("http")) || "http://localhost:3000";
const KEEP = process.argv.includes("--keep");
const SAMPLES = resolve(process.cwd(), "public/samples/maine-3843");

let failures = 0;
const check = (cond: unknown, msg: string, extra?: unknown) => {
  if (cond) console.log(`  ok   ${msg}`);
  else {
    failures++;
    console.log(`  FAIL ${msg}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 900));
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type J = Record<string, unknown> & { ok?: boolean; error?: string; code?: string };
let cookie = "";
async function call(method: string, path: string, body?: unknown, quiet = false) {
  const t0 = Date.now();
  const res = await fetch(BASE + path, {
    method,
    redirect: "manual",
    headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(150_000), // longer than any route's maxDuration (120 s)
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie?.startsWith("sl_session=")) cookie = setCookie.split(";")[0];
  const text = await res.text();
  let json: J = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* redirects have no JSON */
  }
  if (!quiet) console.log(`     ${method} ${path} -> ${res.status} (${Date.now() - t0} ms)${json.ok === false ? ` ${json.code}: ${json.error}` : ""}`);
  return { status: res.status, json, headers: res.headers };
}

/** Signs an upload, PUTs the bytes to Supabase Storage, returns the storage path. */
async function upload(jobId: string, kind: "plan" | "pagetext" | "render", fileName: string, body: Buffer | string, contentType: string, sheetId?: string) {
  const s = await call("POST", "/api/uploads/sign", { jobId, fileName, kind, ...(sheetId ? { sheetId } : {}) });
  const sj = s.json as { bucket: string; path: string; signedUrl: string; token: string };
  const send = () =>
    fetch(sj.signedUrl, {
      method: "PUT",
      headers: { "content-type": contentType },
      body: typeof body === "string" ? body : new Uint8Array(body),
      signal: AbortSignal.timeout(Math.round(60_000 + body.length / 20)), // ~20 KB/s floor: 17 MB -> 15 min
    });
  const put = await send().catch(async (e: Error) => {
    console.log(`     upload retry after: ${e.message}`);
    await sleep(1500);
    return send();
  });
  check(s.status === 200 && put.ok, `upload ${kind} ${fileName} -> ${sj.bucket}/${sj.path?.split("/").slice(2).join("/")}`, { sign: s.json, put: put.status });
  return sj;
}

type Sheet = { id: string; sheetNumber: string | null; status: string; tradeRelevant: boolean; kind: string; revision: string; architectQuote: string | null; dueAt: string | null; rush: boolean; late: boolean; priceCents: number | null };
type Line = { label: string; cents: number; status: string; meter: string | null; sheets: string[]; note?: string; quote?: string | null };

/** Deletes a test workspace's uploads and rows, then its Stripe test clock (which deletes the sandbox customer). */
async function cleanup(wsId: string, clockId: string | null) {
  const { db } = await import("../src/lib/db/client");
  const { data: jobs } = await db().from("jobs").select("id").eq("workspace_id", wsId);
  for (const bucket of ["plans", "renders"] as const) {
    for (const jb of jobs ?? []) {
      const stack = [`${wsId}/${jb.id}`];
      const files: string[] = [];
      while (stack.length) {
        const dir = stack.pop()!;
        const { data } = await db().storage.from(bucket).list(dir, { limit: 1000 });
        for (const f of data ?? []) (f.id ? files : stack).push(`${dir}/${f.name}`);
      }
      if (files.length) await db().storage.from(bucket).remove(files);
    }
  }
  await db().from("workspaces").delete().eq("id", wsId);
  if (clockId) {
    const { stripe } = await import("../src/lib/stripe/client");
    await stripe().testHelpers.testClocks.del(clockId).catch((e: Error) => console.log("     clock delete failed:", e.message));
  }
  console.log(`cleanup: deleted workspace ${wsId.slice(0, 8)}, its uploads and its Stripe test clock`);
}

async function main() {
  const { db } = await import("../src/lib/db/client");
  const cleanupArg = process.argv.indexOf("--cleanup");
  if (cleanupArg > 0) {
    // After a killed run: npx tsx --conditions=react-server scripts/data-test-http.ts --cleanup <workspaceId>
    const id = process.argv[cleanupArg + 1];
    const { data } = await db().from("workspaces").select("id, stripe_test_clock_id").eq("id", id).maybeSingle();
    if (!data) throw new Error(`no workspace ${id}`);
    await cleanup(data.id as string, (data.stripe_test_clock_id as string | null) ?? null);
    process.exit(0);
  }
  let wsId: string | null = null;
  let clockId: string | null = null;
  const ledger = async () =>
    ((await db().from("usage_events").select("identifier, meter, price_cents, stripe_status, error, sheet_id").eq("workspace_id", wsId!)).data ?? []) as {
      identifier: string;
      meter: string;
      price_cents: number;
      stripe_status: string;
      error: string | null;
      sheet_id: string;
    }[];
  try {
    console.log("1. /start and workspace");
    const prefetch = await fetch(BASE + "/start", { redirect: "manual", headers: { "next-router-prefetch": "1" } });
    check(prefetch.status === 204 && !prefetch.headers.get("set-cookie"), "prefetch of /start creates nothing");
    const s1 = await call("GET", "/start");
    const loc = s1.headers.get("location") ?? "";
    check(s1.status === 303 && loc.endsWith("/app/onboarding") && cookie.startsWith("sl_session="), "new visitor -> /app/onboarding with a session cookie", loc);
    const s2 = await call("GET", "/start");
    check(s2.status === 303 && (s2.headers.get("location") ?? "").endsWith("/app"), "returning visitor keeps the workspace -> /app", s2.headers.get("location"));

    const w = await call("GET", "/api/workspace");
    const ws = w.json.workspace as { id: string; stripeCustomerId: string | null; stripeTestClockId: string | null; quote: { id: string | null }; email: string; status: string };
    wsId = ws?.id ?? null;
    clockId = ws?.stripeTestClockId ?? null;
    check(w.status === 200 && ws?.email.endsWith(".example") && !!ws.stripeCustomerId && !!clockId && !!ws.quote.id && ws.status === "quoted", "workspace has a Stripe customer, test clock and quote", { ...ws, setupError: w.json.setupError });
    const bad = await call("PATCH", "/api/workspace", { address: { line1: "1 MG Road", city: "Gurugram", postal_code: "122002", country: "in" } });
    check(bad.status === 400 && bad.json.code === "india_not_supported", "PATCH rejects an India billing address");
    const okp = await call("PATCH", "/api/workspace", { contactName: "Estimating desk" });
    check(okp.status === 200 && okp.json.stripeSynced === true, "PATCH contact name, Stripe customer synced", okp.json);

    console.log("2. job, uploads, base set");
    const j = await call("POST", "/api/jobs", { name: "HTTP TEST Wellness Center", location: "Augusta, ME", bidDueAt: "2026-12-18T19:00:00Z", rush: true });
    const job = j.json.job as { id: string; status: string };
    check(j.status === 201 && job?.status === "draft", "POST /api/jobs -> draft", j.json);
    check((await call("GET", "/api/jobs/00000000-0000-4000-8000-000000000000")).status === 404, "unknown job is 404");
    check((await call("GET", "/api/jobs/not-a-uuid")).status === 404, "malformed job id is 404");

    const pdfPath = (await upload(job.id, "plan", "drawings.pdf", readFileSync(resolve(SAMPLES, "drawings.pdf")), "application/pdf")).path;
    const drawings = await pdfToPageText(resolve(SAMPLES, "drawings.pdf"));
    const textPath = (await upload(job.id, "pagetext", "drawings-pages.json", JSON.stringify(drawings), "application/json")).path;
    const base = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "base", path: pdfPath, fileName: "drawings.pdf", pages: drawings.length, pagesTextPath: textPath });
    const baseSheets = (base.json.sheets ?? []) as Sheet[];
    const baseSet = base.json.set as { fileUrl: string | null; status: string };
    check(base.status === 201 && baseSheets.length === 6 && baseSet?.status === "ready", `base set registered from pagesTextPath: 6 sheets (index: ${base.json.indexSource})`, base.json.warnings);
    check(!!baseSet?.fileUrl?.includes("/storage/v1/object/sign/plans/"), "set file URL is a signed Storage URL");
    console.log("     sheets:", baseSheets.map((s) => `${s.sheetNumber}:${s.status}`).join(" "));
    if (base.json.indexSource === "ai" || base.json.indexSource === "cache") {
      const { count } = await db().from("ai_cache").select("text_hash", { count: "exact", head: true }).eq("kind", "base");
      check((count ?? 0) > 0, "AI sheet index kept in ai_cache for the next visitor");
    }
    // The AI's relevance call can vary; the customer override pins the three plan sheets so the rest of the run is fixed.
    for (const s of baseSheets.filter((x) => ["AD101", "AE101", "AE501"].includes(x.sheetNumber ?? "") && !x.tradeRelevant)) {
      const p = await call("PATCH", `/api/sheets/${s.id}`, { tradeRelevant: true });
      check(p.status === 200 && (p.json.sheet as Sheet).status === "queued", `customer includes ${s.sheetNumber}, which the index marked not relevant`);
    }
    const afterOverride = ((await call("GET", `/api/jobs/${job.id}`)).json.job as { sheets: Sheet[] }).sheets;
    const relevant = afterOverride.filter((s) => s.tradeRelevant);
    check(relevant.map((s) => s.sheetNumber).sort().join() === "AD101,AE101,AE501", "relevant: AD101, AE101, AE501", relevant.map((s) => s.sheetNumber));
    check(relevant.length >= 2 && relevant.every((s) => s.status === "queued" && s.dueAt === null), "relevant sheets queued, not yet submitted");
    const { data: pt } = await db().from("sheets").select("page_text").eq("id", relevant[0].id).single();
    const items = ((pt as { page_text?: { items?: { str: string; x: number }[] } } | null)?.page_text?.items ?? []);
    check(items.length > 50 && items.every((i) => i.str.trim() && Math.round(i.x * 10) === i.x * 10), "page_text stored compactly (no blanks, 0.1 pt)");
    const foreign = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "addendum", path: "someone/else/file.pdf", fileName: "x.pdf", pages: 1, pagesText: [] });
    check(foreign.status === 403 && foreign.json.code === "foreign_path", "another workspace's storage path is rejected");
    const noText = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "addendum", path: pdfPath, fileName: "x.pdf", pages: 1 });
    check(noText.status === 400 && noText.json.code === "invalid", "pagesText or pagesTextPath is required");

    console.log("3. submit: rate card, 402 without credits, success with credits");
    const s409 = await call("POST", `/api/jobs/${job.id}/submit`, {});
    check(s409.status === 409 && s409.json.code === "quote_not_accepted", "submit blocked before the rate card is accepted");
    const acc = await call("POST", "/api/quote/accept", {});
    if (acc.status === 200) check(typeof acc.json.subscriptionId === "string", "POST /api/quote/accept -> subscription", acc.json);
    else {
      console.log("     /api/quote/accept not available yet; accepting the rate card through src/lib/stripe/quote.ts");
      const { acceptRateCard } = await import("../src/lib/stripe/quote");
      const { loadWorkspace } = await import("../src/lib/stripe/store");
      const r = await acceptRateCard((await loadWorkspace(wsId!))!);
      check(!!r.subscriptionId, `rate card accepted via ${r.via}`, r);
    }
    const s402 = await call("POST", `/api/jobs/${job.id}/submit`, {});
    const need = relevant.length * (600 + 200);
    check(s402.status === 402 && s402.json.code === "insufficient_credits" && s402.json.needCents === need && s402.json.haveCents === 0, `prepaid with no credits -> 402 needCents ${need}, haveCents 0`, s402.json);

    const { createCreditGrant } = await import("../src/lib/stripe/core");
    const { stripeAvailableCreditCents } = await import("../src/lib/stripe/index");
    const grant = await createCreditGrant({
      customerId: ws.stripeCustomerId!,
      name: "HTTP test: first 10 sheets free",
      category: "promotional",
      amountCents: 6000,
      metadata: { workspace_id: wsId!, kind: "trial", test: "data-test-http" },
      idempotencyKey: `sl-http-test-trial-${wsId}`,
    });
    let avail = 0;
    for (let i = 0; i < 10 && avail < 6000; i++) {
      avail = await stripeAvailableCreditCents(ws.stripeCustomerId!);
      if (avail < 6000) await sleep(2000);
    }
    check(avail === 6000, `trial credit grant ${grant.id} shows as $60 available`, avail);
    const sub = await call("POST", `/api/jobs/${job.id}/submit`, {});
    check(sub.status === 200 && sub.json.queuedSheets === relevant.length && sub.json.estimateCents === need, "submit with credits queues the relevant sheets", { q: sub.json.queuedSheets, est: sub.json.estimateCents, credit: sub.json.credit });
    check((sub.json.credit as { haveCents: number })?.haveCents === 6000, "credit check: $60 available, nothing used or at the desk yet", sub.json.credit);
    check((await call("POST", `/api/jobs/${job.id}/submit`, {})).json.code === "nothing_to_submit", "second submit has nothing to send");
    const rel = await call("PATCH", `/api/sheets/${relevant[0].id}`, { tradeRelevant: false });
    check(rel.status === 409 && rel.json.code === "already_submitted", "relevance cannot change after submit");

    console.log("4. desk: queue, start, deliver, duplicate deliveries");
    const q = await call("GET", "/api/desk/queue");
    const qs = (q.json.sheets ?? []) as (Sheet & { jobName: string; companyName: string })[];
    check(q.status === 200 && q.json.scope === "mine" && qs.length === relevant.length && qs.every((s) => s.rush && s.companyName === "Lone Star Drywall"), "desk queue (mine) lists the submitted rush sheets", qs.length);
    const [first, second, third] = qs;
    const st1 = await call("POST", `/api/sheets/${first.id}/start`);
    check(st1.status === 200 && (st1.json.sheet as Sheet).status === "in_progress", "start -> in_progress");
    const dd = await call("GET", `/api/sheets/${first.id}`);
    check(dd.status === 200 && (dd.json.page as { width: number } | null)?.width === 3024 && typeof dd.json.setFileUrl === "string", "desk sheet detail: page size and set file URL", Object.keys(dd.json));
    const noQ = await call("POST", `/api/sheets/${first.id}/deliver`, { quantities: [] });
    check(noQ.status === 400 && noQ.json.code === "no_quantities", "deliver needs at least one quantity");
    const qty = [{ item: "Partition type A, 5/8in GWB both sides", unit: "LF", qty: 120.5, source: "estimator" }];
    const del = await call("POST", `/api/sheets/${first.id}/deliver`, { quantities: qty });
    const dl = del.json.delivery as { billed: boolean; priceCents: number; identifier: string; rush: { priceCents: number } | null; stripe: { meter: string; status: string; error: string | null }[]; late: boolean };
    check(del.status === 200 && dl?.billed && dl.priceCents === 600 && dl.rush?.priceCents === 200 && !dl.late, "deliver: $6 takeoff + $2 rush, on time", dl);
    check(dl?.stripe.length === 2 && dl.stripe.every((x) => x.status === "sent"), "both meter events accepted by Stripe", dl?.stripe);
    const again = await call("POST", `/api/sheets/${first.id}/deliver`, { quantities: qty });
    const ag = again.json.delivery as { alreadyDelivered: boolean; identifier: string; priceCents: number };
    check(again.status === 200 && ag.alreadyDelivered && ag.identifier === dl.identifier && ag.priceCents === 600, "deliver again: same result, alreadyDelivered");

    await call("POST", `/api/sheets/${second.id}/start`, undefined, true);
    const par = await Promise.all([1, 2, 3].map(() => call("POST", `/api/sheets/${second.id}/deliver`, { quantities: qty })));
    console.log("     parallel delivers:", par.map((p) => `${p.status}${p.json.code ? `:${p.json.code}` : ""}`).join(" "));
    check(par.some((p) => p.status === 200) && par.every((p) => p.status === 200 || p.json.code === "delivery_in_progress"), "3 parallel delivers of one sheet: one wins, the rest are 200 or 409 in progress");
    const l1 = await ledger();
    const ids = l1.map((r) => r.identifier);
    check(new Set(ids).size === ids.length && l1.length === 4 && l1.every((r) => r.stripe_status === "sent"), "ledger: 4 rows (2 sheets x takeoff + rush), no duplicates, all sent", l1);

    console.log("5. expire + late delivery -> automatic credit");
    const ex = await call("POST", `/api/jobs/${job.id}/expire`);
    check(ex.status === 200 && ex.json.expiredSheets === qs.length - 2, "expire moves the remaining desk sheet past due", { n: ex.json.expiredSheets, due: ex.json.dueAt, now: ex.json.clockNow });
    if (third) {
      const late = await call("POST", `/api/sheets/${third.id}/deliver`, { quantities: [{ item: "Ceiling GWB", unit: "SF", qty: 300, source: "estimator" }] });
      const ld = late.json.delivery as { late: boolean; lateBy: string | null; credit: { amountCents: number; items: { meter: string; status: string; stripeObjectId: string | null; error: string | null }[] } | null };
      check(late.status === 200 && ld.late && ld.credit?.amountCents === 800, `late delivery (${ld?.lateBy}) credits $6 + $2 rush`, ld);
      check(!!ld?.credit?.items.length && ld.credit.items.every((i) => i.status === "sent" && !!i.stripeObjectId), "both late credits created in Stripe", ld?.credit?.items);
      check((late.json.sheet as Sheet).status === "credited" && (late.json.sheet as Sheet).late, "late sheet is status credited");
      const lateAgain = await call("POST", `/api/sheets/${third.id}/deliver`, {});
      check(lateAgain.status === 200 && (lateAgain.json.delivery as { credit: { amountCents: number } }).credit?.amountCents === 800, "re-deliver of a credited sheet does not credit twice");
      const { data: cr } = await db().from("credits").select("id, kind, meter, amount_cents, stripe_status").eq("workspace_id", wsId!).eq("kind", "late");
      check((cr ?? []).length === 2, "credits ledger: exactly 2 late rows (takeoff + rush)", cr);
    }

    console.log("6. render upload");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const r = await upload(job.id, "render", "AE101.png", png, "image/png", first.id);
    const rr = await call("POST", `/api/sheets/${first.id}/render`, { imagePath: r.path, thumbPath: r.path });
    const img = (rr.json.sheet as { imageUrl: string | null })?.imageUrl;
    check(rr.status === 200 && !!img && (await fetch(img)).ok, "render registered and its signed URL loads");

    console.log("7. addendum 1 (replaced sheets) and addendum 3 (specs only)");
    const a1path = (await upload(job.id, "plan", "addendum-1.pdf", readFileSync(resolve(SAMPLES, "addendum-1.pdf")), "application/pdf")).path;
    const add1 = await pdfToPageText(resolve(SAMPLES, "addendum-1.pdf"));
    const a1 = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "addendum", path: a1path, fileName: "addendum-1.pdf", pages: add1.length, pagesText: add1 });
    const a1sheets = (a1.json.sheets ?? []) as Sheet[];
    const revised = a1sheets.filter((s) => s.kind === "revised");
    console.log("     addendum 1:", a1sheets.map((s) => `${s.sheetNumber ?? "-"}:${s.kind}:${s.revision}:${s.status}`).join(" "));
    check(a1.status === 201 && revised.map((s) => s.sheetNumber).sort().join() === "AE101,AE501", "addendum 1 replaces AE101 and AE501", (a1.json.set as { narrative: unknown })?.narrative);
    check(revised.every((s) => !!s.architectQuote && s.architectQuote.includes(s.sheetNumber!)), "each replaced sheet quotes the architect", revised.map((s) => s.architectQuote));
    check(revised.every((s) => s.status === "queued" && s.revision === "1"), "replaced sheets queued as rev 1");
    const a3path = (await upload(job.id, "plan", "addendum-3.pdf", readFileSync(resolve(SAMPLES, "addendum-3.pdf")), "application/pdf")).path;
    const add3 = await pdfToPageText(resolve(SAMPLES, "addendum-3.pdf"));
    const a3 = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "addendum", path: a3path, fileName: "addendum-3.pdf", pages: add3.length, pagesText: add3 });
    const a3set = a3.json.set as { narrative: { specOnly: boolean; addendumNumber: number | null } | null };
    check(a3.status === 201 && a3set?.narrative?.specOnly === true && ((a3.json.sheets ?? []) as Sheet[]).every((s) => s.status === "excluded"), "addendum 3 is specs only: no billable sheets");

    const before = await call("GET", `/api/jobs/${job.id}`);
    const bl = (before.json.job as { billLines: Line[] }).billLines;
    const revLine = bl.find((l) => l.label.startsWith("AE101 rev 1, replaced in Addendum 1"));
    check(revLine?.status === "pending" && revLine.cents === 300 && !!revLine.note?.startsWith("Architect:"), "bill preview: AE101 rev 1 re-takeoff $3 with the architect's words", revLine);
    check(bl.some((l) => l.label === "Addendum 3: specifications only" && l.cents === 0), "bill preview: Addendum 3 specs only at $0");

    const change = await call("POST", `/api/sheets/${revised[0].id}/change`, { boxes: [{ x: 100, y: 120, w: 300, h: 200 }], ratio: 0.012, width: 2400, height: 1600, visiblyChanged: true });
    check(change.status === 200 && !!(change.json.sheet as { change: { summary: string } | null }).change?.summary, `change stored (${change.json.summarySource})`, change.json);
    const sub2 = await call("POST", `/api/jobs/${job.id}/submit`, {});
    check(sub2.status === 200 && sub2.json.queuedSheets === 2 && sub2.json.estimateCents === 2 * (300 + 200), "addendum submit: 2 revised sheets x ($3 + $2 rush)", { q: sub2.json.queuedSheets, est: sub2.json.estimateCents, credit: sub2.json.credit });
    const rv = await call("POST", `/api/sheets/${revised[0].id}/deliver`, { quantities: [{ item: "Partition type A, revised layout", unit: "LF", qty: 96, source: "estimator" }] });
    const rvd = rv.json.delivery as { meter: string; priceCents: number; identifier: string; stripe: { status: string }[] };
    check(rv.status === 200 && rvd.meter === "sheets_revised" && rvd.priceCents === 300 && rvd.identifier.endsWith(":rev:1:sheets_revised") && rvd.stripe.every((x) => x.status === "sent"), "revised delivery: $3 on sheets_revised, sent", rvd);

    console.log("8. job detail bill lines and lists");
    const fin = await call("GET", `/api/jobs/${job.id}`);
    const fj = fin.json.job as { status: string; billLines: Line[]; bill: Record<string, number>; sheetCounts: Record<string, number>; estimateCents: number };
    for (const l of fj.billLines) console.log(`        [${l.status}] ${l.label}  ${l.cents}  ${l.sheets.join(",")}`);
    console.log("     totals:", JSON.stringify(fj.bill), "status:", fj.status, "counts:", JSON.stringify(fj.sheetCounts));
    const line = (p: string) => fj.billLines.find((l) => l.label.startsWith(p));
    check(line("Sheets taken off: 3 x $6.00")?.cents === 1800, "billed: 3 first takeoffs x $6");
    check(line("Rush (24-hour): 4 x $2.00")?.cents === 800, "billed: 4 rush sheets x $2");
    check(line("AE101 rev 1, replaced in Addendum 1")?.status === "billed", "billed: AE101 rev 1 re-takeoff");
    check(line("Late credit:")?.cents === -800, "credit: -$8 for the late sheet");
    check(fj.bill.totalCents === fj.billLines.reduce((n, l) => n + l.cents, 0), "bill total equals the sum of the lines");
    const l2 = await ledger();
    const byMeter = (m: string) => l2.filter((x) => x.meter === m).length;
    check(l2.length === 8 && byMeter("sheets_taken_off") === 3 && byMeter("rush_sheets") === 4 && byMeter("sheets_revised") === 1 && l2.every((x) => x.stripe_status === "sent"), "ledger: 8 meter events (3 takeoff, 4 rush, 1 revised), all sent", l2.map((x) => `${x.meter}:${x.stripe_status}`));
    const list = await call("GET", "/api/jobs");
    check(list.status === 200 && (list.json.jobs as unknown[]).length === 1, "GET /api/jobs");
    const queue2 = await call("GET", "/api/desk/queue");
    check(((queue2.json.recent ?? []) as unknown[]).length >= 4, "desk queue lists recent deliveries");
    const avail2 = await stripeAvailableCreditCents(ws.stripeCustomerId!);
    console.log(`     Stripe credits available after this month's usage: ${avail2} cents (expected 3900 = 6000 trial + 800 late credit - 2900 used)`);
  } finally {
    if (wsId && !KEEP) await cleanup(wsId, clockId);
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
