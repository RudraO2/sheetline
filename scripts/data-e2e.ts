// End-to-end test of the whole Sheetline flow over HTTP against a running server, with a real browser-like session
// (sl_session + sl_visitor cookies), the real Supabase project and the Stripe sandbox.
//
// Flow: /start -> accept the rate card (subscription active) -> job + upload drawings.pdf + page text -> base set -> submit
// blocked without credits (402) -> save a card the way Checkout would -> trial granted once -> a second account in the same
// browser with the same card gets no trial -> submit -> desk queue -> start -> deliver (meter events; a second deliver does
// not bill twice; parallel delivers bill once) -> expire + late delivery (credit grants) -> addendum 1 (revised sheets with
// the architect's words) and addendum 3 (specs only, $0) -> revised deliveries -> job bill lines -> a second job blocked by
// the prepaid gate -> 50-sheet pack -> second job delivered -> billing view (usage, credits, Stripe's preview catching up)
// -> close the month on the test clock -> invoice paid with credits applied -> trusted tier with a $1,000 spending cap.
//
// Hosted Checkout cannot be completed from a script, so two steps stand in for it, server-side, in this script only:
// - saving a card: pm_card_us (Visa 4242) attached to the workspace's customer, after the app opened a real setup Checkout
//   Session (which carries the browser's sl_visitor id); then POST /api/billing/sync, the pull reconciliation that applies
//   the same rules as the checkout.session.completed webhook (default card, trial once per card).
// - buying a pack: an off-session PaymentIntent of $250 on the saved card, then the app's own ensurePackGrant (what the
//   webhook and /api/checkout/complete call for a paid pack session).
//
// Run (dev server on :3000; takes 6-10 minutes, most of it Stripe counting usage and moving the test clock):
//   npx tsx --conditions=react-server scripts/data-e2e.ts [baseUrl] [--keep]
// --keep leaves the workspace, its uploads and its Stripe test clock in place (default: deleted at the end).
// After a killed run: npx tsx --conditions=react-server scripts/data-e2e.ts --cleanup <workspaceId>
import { config } from "dotenv";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type Stripe from "stripe";
import { pdfToPageText } from "./data-pagetext";

config({ path: resolve(process.cwd(), ".env.local"), quiet: true });
const BASE = process.argv.slice(2).find((a) => a.startsWith("http")) || "http://localhost:3000";
const KEEP = process.argv.includes("--keep");
const SAMPLES = resolve(process.cwd(), "public/samples/maine-3843");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- results ----------

type Result = { area: string; name: string; pass: boolean; detail: string };
const results: Result[] = [];
let area = "";
function check(cond: unknown, name: string, detail?: unknown): boolean {
  const pass = !!cond;
  const text = detail === undefined ? "" : typeof detail === "string" ? detail : JSON.stringify(detail);
  results.push({ area, name, pass, detail: pass ? "" : text.slice(0, 600) });
  console.log(`  ${pass ? "PASS" : "FAIL"} ${name}${pass || !text ? "" : `  ${text.slice(0, 600)}`}`);
  return pass;
}
const section = (name: string) => {
  area = name;
  console.log(`\n== ${name}`);
};

// ---------- HTTP with a cookie jar (one "browser") ----------

const jar = new Map<string, string>();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
const timings: { route: string; ms: number; status: number }[] = [];
type J = Record<string, unknown> & { ok?: boolean; error?: string; code?: string };

async function call(method: string, path: string, body?: unknown, opts: { label?: string; timeoutMs?: number; quiet?: boolean } = {}) {
  const t0 = Date.now();
  const res = await fetch(BASE + path, {
    method,
    redirect: "manual",
    headers: { cookie: cookieHeader(), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(opts.timeoutMs ?? 150_000),
  });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const i = pair.indexOf("=");
    if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  const text = await res.text();
  let json: J = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* redirects have no JSON */
  }
  const ms = Date.now() - t0;
  const route = opts.label ?? `${method} ${path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id")}`;
  timings.push({ route, ms, status: res.status });
  if (!opts.quiet) console.log(`     ${method} ${path} -> ${res.status} (${ms} ms)${json.ok === false ? ` ${json.code}: ${json.error}` : ""}`);
  return { status: res.status, json, headers: res.headers, ms };
}

async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs: number, everyMs = 5000): Promise<T | null> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) {
      console.log(`     gave up waiting for ${what} after ${Math.round(timeoutMs / 1000)} s`);
      return null;
    }
    await sleep(everyMs);
  }
}

/** Signs an upload, PUTs the bytes to Supabase Storage, returns the storage path. */
async function upload(jobId: string, kind: "plan" | "pagetext", fileName: string, body: Buffer | string, contentType: string) {
  const s = await call("POST", "/api/uploads/sign", { jobId, fileName, kind });
  const sj = s.json as { bucket: string; path: string; signedUrl: string };
  const send = () =>
    fetch(sj.signedUrl, {
      method: "PUT",
      headers: { "content-type": contentType },
      body: typeof body === "string" ? body : new Uint8Array(body),
      signal: AbortSignal.timeout(Math.round(60_000 + body.length / 20)),
    });
  const t0 = Date.now();
  const put = await send().catch(async (e: Error) => {
    console.log(`     upload retry after: ${e.message}`);
    await sleep(1500);
    return send();
  });
  check(s.status === 200 && put.ok, `upload ${fileName} (${(body.length / 1e6).toFixed(1)} MB, ${Date.now() - t0} ms)`, { sign: s.json, put: put.status });
  return sj.path;
}

// ---------- types of the answers we read ----------

type Sheet = { id: string; sheetNumber: string | null; status: string; tradeRelevant: boolean; kind: string; revision: string; architectQuote: string | null; dueAt: string | null; rush: boolean; late: boolean };
type Line = { label: string; cents: number; status: string; meter: string | null; sheets: string[]; note?: string; quote?: string | null };
type Delivery = { billed: boolean; alreadyDelivered?: boolean; priceCents: number; identifier: string; meter: string; late: boolean; lateBy: string | null; rush: { priceCents: number } | null; stripe: { meter: string; status: string; error: string | null }[]; credit: { amountCents: number; items: { meter: string; status: string; stripeObjectId: string | null; error: string | null }[] } | null };
type Billing = {
  tier: string;
  trust: { tier: string; paidInvoices: number; capCents: number | null };
  usage: { meter: string; quantity: number }[];
  stripeUsage: { meter: string; quantity: number }[] | null;
  credits: { availableCents: number; stripeAvailableCents: number; accruedCents: number; grants: { name: string; category: string; amountCents: number; remainingCents: number | null }[] };
  preview: { totalCents: number; subtotalCents: number; creditsAppliedCents: number; lines: { description: string; amountCents: number }[] } | null;
  invoices: { id: string; number: string | null; status: string; billingReason: string | null; subtotalCents: number; creditsAppliedCents: number; totalCents: number; amountPaidCents: number }[];
  events: { type: string; summary: string | null }[];
  period: { start: string | null; end: string | null };
  warnings: string[];
  pending: string[];
};

// ---------- cleanup ----------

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
  console.log(`cleanup: deleted workspace ${wsId.slice(0, 8)}, its uploads and its Stripe test clock (and with it the sandbox customer)`);
}

// ---------- the flow ----------

async function main() {
  const { db } = await import("../src/lib/db/client");
  const { stripe } = await import("../src/lib/stripe/client");
  const cleanupArg = process.argv.indexOf("--cleanup");
  if (cleanupArg > 0) {
    const id = process.argv[cleanupArg + 1];
    const { data } = await db().from("workspaces").select("id, stripe_test_clock_id").eq("id", id).maybeSingle();
    if (!data) throw new Error(`no workspace ${id}`);
    await cleanup(data.id as string, (data.stripe_test_clock_id as string | null) ?? null);
    process.exit(0);
  }

  const started = Date.now();
  let wsId: string | null = null;
  let clockId: string | null = null;
  const others: { id: string; clock: string | null }[] = [];
  const ledger = async () =>
    ((await db().from("usage_events").select("identifier, meter, stripe_status").eq("workspace_id", wsId!)).data ?? []) as { identifier: string; meter: string; stripe_status: string }[];

  /** Saves pm_card_us on the session's customer the way setup-mode Checkout would, then runs the app's pull sync. */
  async function saveCardLikeCheckout(customerId: string, workspaceId: string) {
    const setup = await call("POST", "/api/checkout/setup", { returnTo: "/app/billing" });
    check(setup.status === 200 && String(setup.json.url ?? "").startsWith("https://checkout.stripe.com/"), "POST /api/checkout/setup opens a Stripe Checkout page (setup mode)", setup.json);
    // A SetupIntent confirmed from the server ends in requires_action on this (India) account, so attach the test card the
    // way the Stripe verification scripts do; hosted Checkout does the same with 3D Secure in the browser.
    const pm = await stripe().paymentMethods.attach("pm_card_us", { customer: customerId });
    check(pm.customer === customerId && pm.card?.last4 === "4242", `card saved on the customer (${pm.card?.brand} ${pm.card?.last4}, workspace ${workspaceId.slice(0, 8)})`);
    return call("POST", "/api/billing/sync", {});
  }

  try {
    // 1 ------------------------------------------------------------------
    section("1. Session, workspace, rate card");
    const prefetch = await fetch(BASE + "/start", { redirect: "manual", headers: { "next-router-prefetch": "1" } });
    check(prefetch.status === 204 && prefetch.headers.getSetCookie().length === 0, "a link prefetch of /start creates nothing");
    const s1 = await call("GET", "/start", undefined, { label: "GET /start (new workspace + Stripe customer, clock, quote)" });
    check(s1.status === 303 && (s1.headers.get("location") ?? "").endsWith("/app/onboarding") && jar.has("sl_session"), "GET /start -> /app/onboarding with an sl_session cookie", s1.headers.get("location"));
    const w = await call("GET", "/api/workspace");
    const ws = w.json.workspace as { id: string; stripeCustomerId: string | null; stripeTestClockId: string | null; quote: { id: string | null; status: string | null }; status: string; tier: string };
    wsId = ws?.id ?? null;
    clockId = ws?.stripeTestClockId ?? null;
    check(w.status === 200 && !!ws?.stripeCustomerId && !!clockId && !!ws.quote.id && ws.status === "quoted" && ws.tier === "prepaid", "workspace: Stripe customer, test clock, open quote, prepaid tier", { ...ws, setupError: w.json.setupError });
    if (!wsId || !ws.stripeCustomerId) throw new Error("no workspace or customer: cannot go on");
    const customerId = ws.stripeCustomerId;
    const sessionWs1 = jar.get("sl_session")!;

    const acc = await call("POST", "/api/quote/accept", {});
    check(acc.status === 200 && typeof acc.json.subscriptionId === "string", `rate card accepted (via ${acc.json.via})`, acc.json);
    const acc2 = await call("POST", "/api/quote/accept", {});
    check(acc2.status === 200 && acc2.json.subscriptionId === acc.json.subscriptionId && acc2.json.alreadyAccepted === true, "accepting again returns the same subscription", acc2.json);
    const clock0 = await call("GET", "/api/demo/clock");
    const sub0 = clock0.json.subscription as { status: string } | null;
    check(sub0?.status === "active" && clock0.json.canCloseMonth === true, "subscription active; the demo console can close the month", { sub: sub0, reason: clock0.json.reason });
    const period0 = clock0.json.period as { start: string; end: string };

    // 2 ------------------------------------------------------------------
    section("2. Job, upload, base set, prepaid gate");
    const j = await call("POST", "/api/jobs", { name: "E2E Wellness Center", location: "Augusta, ME", bidDueAt: "2026-12-18T19:00:00Z", rush: true });
    const job = j.json.job as { id: string; status: string };
    check(j.status === 201 && job?.status === "draft", "POST /api/jobs -> draft job", j.json);
    const pdfPath = await upload(job.id, "plan", "drawings.pdf", readFileSync(resolve(SAMPLES, "drawings.pdf")), "application/pdf");
    const drawings = await pdfToPageText(resolve(SAMPLES, "drawings.pdf"));
    const textPath = await upload(job.id, "pagetext", "drawings-pages.json", JSON.stringify(drawings), "application/json");
    const base = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "base", path: pdfPath, fileName: "drawings.pdf", pages: drawings.length, pagesTextPath: textPath });
    const baseSheets = (base.json.sheets ?? []) as Sheet[];
    check(base.status === 201 && baseSheets.length === 6 && (base.json.set as { status: string })?.status === "ready", `base set registered: 6 sheets (index from ${base.json.indexSource})`, base.json.warnings ?? base.json);
    console.log("     sheets:", baseSheets.map((s) => `${s.sheetNumber}:${s.tradeRelevant ? "relevant" : "not"}`).join(" "));
    for (const s of baseSheets.filter((x) => ["AD101", "AE101", "AE501"].includes(x.sheetNumber ?? "") && !x.tradeRelevant)) {
      const p = await call("PATCH", `/api/sheets/${s.id}`, { tradeRelevant: true });
      check(p.status === 200, `customer includes ${s.sheetNumber}, which the index marked not relevant`);
    }
    const relevant = ((await call("GET", `/api/jobs/${job.id}`)).json.job as { sheets: Sheet[] }).sheets.filter((s) => s.tradeRelevant);
    check(relevant.map((s) => s.sheetNumber).sort().join() === "AD101,AE101,AE501", "relevant sheets: AD101, AE101, AE501", relevant.map((s) => s.sheetNumber));
    const need1 = relevant.length * (600 + 200);
    const s402 = await call("POST", `/api/jobs/${job.id}/submit`, {});
    check(s402.status === 402 && s402.json.code === "insufficient_credits" && s402.json.needCents === need1 && s402.json.haveCents === 0, `submit without credits -> 402, needCents ${need1}, haveCents 0`, s402.json);

    // 3 ------------------------------------------------------------------
    section("3. Card saved, free trial once per card");
    const sync1 = await saveCardLikeCheckout(customerId, wsId);
    const trial1 = sync1.json.trial as { granted: boolean; already: boolean; reason: string | null } | null;
    check(sync1.status === 200 && trial1?.granted === true && trial1.already === false, "POST /api/billing/sync: card adopted, $60 trial granted", sync1.json);
    const w1 = (await call("GET", "/api/workspace")).json.workspace as { card: { brand: string; last4: string } | null; trialGranted: boolean };
    check(w1.card?.last4 === "4242" && w1.trialGranted, "workspace shows Visa 4242 and trialGranted", w1);
    const sync1b = await call("POST", "/api/billing/sync", {});
    const grantsNow = await stripe().billing.creditGrants.list({ customer: customerId, limit: 20 });
    const trialGrants = grantsNow.data.filter((g) => g.metadata?.kind === "trial" && !g.voided_at);
    check(sync1b.status === 200 && sync1b.json.trial === null && trialGrants.length === 1 && trialGrants[0].amount.monetary?.value === 6000, "second sync adds nothing: exactly one $60 trial grant in Stripe", { trial: sync1b.json.trial, grants: trialGrants.length });

    // A second account opened in the same browser, same card: no trial.
    const s2 = await call("GET", "/start?fresh=1", undefined, { label: "GET /start (new workspace + Stripe customer, clock, quote)" });
    const w2 = (await call("GET", "/api/workspace")).json.workspace as { id: string; stripeCustomerId: string | null; stripeTestClockId: string | null };
    others.push({ id: w2.id, clock: w2.stripeTestClockId });
    check(s2.status === 303 && w2.id !== wsId && !!w2.stripeCustomerId, "second account in the same browser (/start?fresh=1)");
    const sync2 = await saveCardLikeCheckout(w2.stripeCustomerId!, w2.id);
    const trial2 = sync2.json.trial as { granted: boolean; reason: string | null } | null;
    check(sync2.status === 200 && trial2?.granted === false && /already received it/.test(trial2.reason ?? ""), "same card on the second account: trial refused with a reason", trial2);
    const w2b = (await call("GET", "/api/workspace")).json.workspace as { trialGranted: boolean };
    const g2 = await stripe().billing.creditGrants.list({ customer: w2.stripeCustomerId!, limit: 10 });
    check(!w2b.trialGranted && g2.data.length === 0, "second account: no trial grant in Stripe", { trialGranted: w2b.trialGranted, grants: g2.data.length });
    await cleanup(w2.id, w2.stripeTestClockId);
    others.length = 0;
    jar.set("sl_session", sessionWs1);

    // 4 ------------------------------------------------------------------
    section("4. Submit, desk, deliver, duplicates");
    const sub = await call("POST", `/api/jobs/${job.id}/submit`, {});
    check(sub.status === 200 && sub.json.queuedSheets === relevant.length && sub.json.estimateCents === need1, `submit with the trial: ${relevant.length} sheets queued, estimate ${need1}`, { q: sub.json.queuedSheets, est: sub.json.estimateCents, credit: sub.json.credit });
    check((sub.json.credit as { haveCents: number })?.haveCents === 6000, "credit check saw $60 available", sub.json.credit);
    check((await call("POST", `/api/jobs/${job.id}/submit`, {})).json.code === "nothing_to_submit", "second submit has nothing to send");
    const q = await call("GET", "/api/desk/queue");
    const qs = (q.json.sheets ?? []) as (Sheet & { companyName: string })[];
    check(q.status === 200 && qs.length === relevant.length && qs.every((s) => s.rush && s.status === "queued" && !!s.dueAt), "desk queue lists the 3 rush sheets with due times", qs.map((s) => `${s.sheetNumber}:${s.status}`));
    const [first, second, third] = qs;
    const st1 = await call("POST", `/api/sheets/${first.id}/start`);
    check(st1.status === 200 && (st1.json.sheet as Sheet).status === "in_progress", "start -> in_progress");
    const qty = [{ item: "Partition type A, 5/8in GWB both sides", unit: "LF", qty: 120.5, source: "estimator" }];
    const del = await call("POST", `/api/sheets/${first.id}/deliver`, { quantities: qty });
    const dl = del.json.delivery as Delivery;
    check(del.status === 200 && dl?.billed && dl.priceCents === 600 && dl.rush?.priceCents === 200 && !dl.late, "deliver: $6 takeoff + $2 rush, on time", dl);
    check(dl?.stripe.length === 2 && dl.stripe.every((x) => x.status === "sent"), "both meter events accepted by Stripe", dl?.stripe);
    const again = await call("POST", `/api/sheets/${first.id}/deliver`, { quantities: qty });
    const ag = again.json.delivery as Delivery;
    check(again.status === 200 && ag.alreadyDelivered && ag.identifier === dl.identifier, "second deliver of the same sheet: alreadyDelivered, same identifier");
    await call("POST", `/api/sheets/${second.id}/start`, undefined, { quiet: true });
    const par = await Promise.all([1, 2, 3].map(() => call("POST", `/api/sheets/${second.id}/deliver`, { quantities: qty })));
    check(par.some((p) => p.status === 200) && par.every((p) => p.status === 200 || p.json.code === "delivery_in_progress"), "3 parallel delivers of one sheet: one bills, the rest 200 or 409", par.map((p) => p.status));
    const l1 = await ledger();
    check(l1.length === 4 && new Set(l1.map((r) => r.identifier)).size === 4 && l1.every((r) => r.stripe_status === "sent"), "usage ledger: 4 rows (2 sheets x takeoff + rush), no duplicates, all sent", l1);

    // 5 ------------------------------------------------------------------
    section("5. Late delivery -> automatic credit");
    const ex = await call("POST", `/api/jobs/${job.id}/expire`);
    check(ex.status === 200 && ex.json.expiredSheets === 1, "expire moves the remaining desk sheet past its due time", ex.json);
    const late = await call("POST", `/api/sheets/${third.id}/deliver`, { quantities: [{ item: "Ceiling GWB", unit: "SF", qty: 300, source: "estimator" }] });
    const ld = late.json.delivery as Delivery;
    check(late.status === 200 && ld?.late && ld.credit?.amountCents === 800, `late delivery (${ld?.lateBy}) credits $6 + $2 rush`, ld);
    check(!!ld?.credit?.items.length && ld.credit.items.every((i) => i.status === "sent" && (i.stripeObjectId ?? "").startsWith("credgr_")), "late credits are Stripe credit grants", ld?.credit?.items);
    const lateAgain = await call("POST", `/api/sheets/${third.id}/deliver`, {});
    check(lateAgain.status === 200 && (lateAgain.json.delivery as Delivery).credit?.amountCents === 800, "re-deliver of the credited sheet does not credit twice");
    const { data: cr } = await db().from("credits").select("kind, meter, amount_cents").eq("workspace_id", wsId).eq("kind", "late");
    check((cr ?? []).length === 2 && (cr ?? []).reduce((n, r) => n + (r.amount_cents as number), 0) === 800, "credits ledger: 2 late rows, $8 in total", cr);

    // 6 ------------------------------------------------------------------
    section("6. Addenda: revised sheets and specs-only");
    const a1path = await upload(job.id, "plan", "addendum-1.pdf", readFileSync(resolve(SAMPLES, "addendum-1.pdf")), "application/pdf");
    const add1 = await pdfToPageText(resolve(SAMPLES, "addendum-1.pdf"));
    const a1 = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "addendum", path: a1path, fileName: "addendum-1.pdf", pages: add1.length, pagesText: add1 });
    const revised = ((a1.json.sheets ?? []) as Sheet[]).filter((s) => s.kind === "revised");
    check(a1.status === 201 && revised.map((s) => s.sheetNumber).sort().join() === "AE101,AE501", "addendum 1 replaces AE101 and AE501", (a1.json.sheets as Sheet[] | undefined)?.map((s) => `${s.sheetNumber}:${s.kind}`));
    check(revised.length === 2 && revised.every((s) => !!s.architectQuote && s.architectQuote.includes(s.sheetNumber!) && s.revision === "1" && s.status === "queued"), "each revised sheet: rev 1, queued, with the architect's words", revised.map((s) => s.architectQuote));
    const a3path = await upload(job.id, "plan", "addendum-3.pdf", readFileSync(resolve(SAMPLES, "addendum-3.pdf")), "application/pdf");
    const add3 = await pdfToPageText(resolve(SAMPLES, "addendum-3.pdf"));
    const a3 = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "addendum", path: a3path, fileName: "addendum-3.pdf", pages: add3.length, pagesText: add3 });
    check(a3.status === 201 && (a3.json.set as { narrative: { specOnly: boolean } | null })?.narrative?.specOnly === true && ((a3.json.sheets ?? []) as Sheet[]).every((s) => s.status === "excluded"), "addendum 3 is specs only: nothing billable");
    const sub2 = await call("POST", `/api/jobs/${job.id}/submit`, {});
    check(sub2.status === 200 && sub2.json.queuedSheets === 2 && sub2.json.estimateCents === 2 * (300 + 200), "addendum submit: 2 revised sheets x ($3 + $2 rush)", { q: sub2.json.queuedSheets, est: sub2.json.estimateCents });
    for (const r of revised) {
      const rv = await call("POST", `/api/sheets/${r.id}/deliver`, { quantities: [{ item: `${r.sheetNumber} revised layout`, unit: "LF", qty: 96, source: "estimator" }] });
      const rvd = rv.json.delivery as Delivery;
      check(rv.status === 200 && rvd.meter === "sheets_revised" && rvd.priceCents === 300 && rvd.identifier.endsWith(":rev:1:sheets_revised") && rvd.stripe.every((x) => x.status === "sent"), `revised ${r.sheetNumber}: $3 on sheets_revised, sent`, rvd);
    }

    // 7 ------------------------------------------------------------------
    section("7. Job bill");
    const fin = await call("GET", `/api/jobs/${job.id}`);
    const fj = fin.json.job as { billLines: Line[]; bill: { billedCents: number; pendingCents: number; creditCents: number; totalCents: number } };
    for (const l of fj.billLines) console.log(`        [${l.status}] ${l.label}  ${l.cents}`);
    const line = (p: string) => fj.billLines.find((l) => l.label.startsWith(p));
    check(line("Sheets taken off: 3 x $6.00")?.cents === 1800, "billed: 3 first takeoffs x $6");
    check(line("Rush (24-hour): 5 x $2.00")?.cents === 1000, "billed: 5 rush sheets x $2 (3 base + 2 revised)");
    check(["AE101", "AE501"].every((n) => line(`${n} rev 1, replaced in Addendum 1`)?.status === "billed" && (line(`${n} rev 1`)?.note ?? "").startsWith("Architect:")), "billed: AE101 and AE501 rev 1 at $3, each with the architect's words");
    check(line("Late credit:")?.cents === -800, "credit: -$8 for the late sheet");
    check(fj.billLines.some((l) => l.label === "Addendum 3: specifications only" && l.cents === 0), "Addendum 3: specifications only, $0");
    check(fj.bill.totalCents === fj.billLines.reduce((n, l) => n + l.cents, 0) && fj.bill.totalCents === 1800 + 1000 + 600 - 800, "bill total = sum of lines = $26.00", fj.bill);

    // 8 ------------------------------------------------------------------
    section("8. Second job: prepaid gate, 50-sheet pack");
    const j2 = await call("POST", "/api/jobs", { name: "E2E Fire Station", location: "Bangor, ME", bidDueAt: "2026-12-20T19:00:00Z", rush: true });
    const job2 = j2.json.job as { id: string };
    const text2 = await upload(job2.id, "pagetext", "drawings-pages.json", JSON.stringify(drawings), "application/json");
    const base2 = await call("POST", `/api/jobs/${job2.id}/sets`, { kind: "base", path: "sample:maine-3843/drawings.pdf", fileName: "drawings.pdf", pages: drawings.length, pagesTextPath: text2 });
    const sheets2 = (base2.json.sheets ?? []) as Sheet[];
    check(base2.status === 201 && sheets2.length === 6, "second job from the public sample: 6 sheets");
    for (const s of sheets2.filter((x) => !x.tradeRelevant)) await call("PATCH", `/api/sheets/${s.id}`, { tradeRelevant: true }, { quiet: true });
    const g402 = await call("POST", `/api/jobs/${job2.id}/submit`, {});
    check(g402.status === 402 && g402.json.needCents === 6 * 800 && g402.json.haveCents === 6000 + 800 - 2400 - 1000, "prepaid gate: 6 sheets ($48) > $34 of credits left -> 402", { need: g402.json.needCents, have: g402.json.haveCents });

    const { loadWorkspace } = await import("../src/lib/stripe/store");
    const { ensurePackGrant } = await import("../src/lib/stripe/sync");
    const wsRow = (await loadWorkspace(wsId))!;
    const pi = await stripe().paymentIntents.create({
      amount: 25000,
      currency: "usd",
      customer: customerId,
      payment_method: wsRow.default_payment_method!,
      off_session: true,
      confirm: true,
      allowed_payment_method_types: ["card"],
      description: "Sheetline: 50-sheet pack of prepaid sheet credits (e2e test, stands in for Checkout)",
      metadata: { workspace_id: wsId, kind: "pack", packs: "1", app: "sheetline", test: "data-e2e" },
    });
    check(pi.status === "succeeded", `$250 pack charged to the saved card (PaymentIntent ${pi.status})`);
    const pack = await ensurePackGrant(wsRow, { id: `cs_test_e2e_${pi.id}`, mode: "payment", metadata: { kind: "pack", packs: "1" }, payment_status: "paid", amount_total: 25000 } as unknown as Stripe.Checkout.Session);
    check(pack?.amountCents === 25000 && pack.grantId.startsWith("credgr_"), "pack became a $250 paid credit grant (ensurePackGrant)", pack);
    const ok2 = await call("POST", `/api/jobs/${job2.id}/submit`, {});
    check(ok2.status === 200 && ok2.json.queuedSheets === 6, "submit after the pack: 6 sheets queued", { status: ok2.status, q: ok2.json.queuedSheets, credit: ok2.json.credit });
    const q2 = ((await call("GET", "/api/desk/queue")).json.sheets ?? []) as Sheet[];
    let delivered2 = 0;
    for (const s of q2) {
      const d = await call("POST", `/api/sheets/${s.id}/deliver`, { quantities: [{ item: "Partition type B", unit: "LF", qty: 64, source: "estimator" }] });
      if (d.status === 200 && (d.json.delivery as Delivery).billed && (d.json.delivery as Delivery).stripe.every((x) => x.status === "sent")) delivered2++;
    }
    check(delivered2 === 6, "second job: 6 sheets delivered and sent to Stripe", delivered2);
    const l2 = await ledger();
    const by = (m: string) => l2.filter((x) => x.meter === m).length;
    check(l2.length === 22 && by("sheets_taken_off") === 9 && by("rush_sheets") === 11 && by("sheets_revised") === 2 && l2.every((x) => x.stripe_status === "sent"), "usage ledger: 22 events (9 takeoff, 11 rush, 2 revised), all sent", { n: l2.length, t: by("sheets_taken_off"), r: by("rush_sheets"), v: by("sheets_revised") });

    // 9 ------------------------------------------------------------------
    section("9. Billing view");
    const usageCents = 9 * 600 + 11 * 200 + 2 * 300; // $82.00
    const creditCents = 6000 + 25000 + 800; // trial + pack + late
    const b1 = await call("GET", "/api/billing", undefined, { label: "GET /api/billing (first read after the deliveries)" });
    const bv1 = b1.json as unknown as Billing;
    const u = (b: Billing, m: string) => b.usage.find((x) => x.meter === m)?.quantity;
    check(b1.status === 200 && u(bv1, "sheets_taken_off") === 9 && u(bv1, "rush_sheets") === 11 && u(bv1, "sheets_revised") === 2, "usage this month from the ledger: 9 takeoff, 11 rush, 2 revised", bv1.usage);
    check(bv1.credits.accruedCents === usageCents, `usage so far $${usageCents / 100}`, bv1.credits);
    await sleep(4500); // past the 4 s request coalescing, so this is a real (cached) build
    const b2 = await call("GET", "/api/billing", undefined, { label: "GET /api/billing (warm)" });
    check(b2.status === 200 && b2.ms < 2000, `warm billing read under 2 s (${b2.ms} ms)`);
    const settled = await until(
      "Stripe to count every delivered sheet",
      async () => {
        const r = await call("GET", "/api/billing", undefined, { label: "GET /api/billing (polling)", quiet: true });
        const b = r.json as unknown as Billing;
        const stripeCount = (m: string) => b.stripeUsage?.find((x) => x.meter === m)?.quantity;
        const done = b.preview?.subtotalCents === usageCents && stripeCount("sheets_taken_off") === 9 && stripeCount("rush_sheets") === 11 && stripeCount("sheets_revised") === 2;
        return done && b.credits.stripeAvailableCents === creditCents ? b : null;
      },
      150_000,
    );
    const bv = settled ?? ((await call("GET", "/api/billing?fresh=1")).json as unknown as Billing);
    check(!!settled, "Stripe's preview and meter totals catch up with the ledger (polling like the page does)", { preview: bv.preview?.subtotalCents, stripeUsage: bv.stripeUsage, pending: bv.pending });
    check(bv.credits.stripeAvailableCents === creditCents && bv.credits.availableCents === creditCents - usageCents, `credits: $${creditCents / 100} granted, $${(creditCents - usageCents) / 100} left after this month's usage`, bv.credits);
    check(bv.credits.grants.some((g) => g.category === "promotional" && g.amountCents === 6000) && bv.credits.grants.some((g) => g.category === "paid" && g.amountCents === 25000) && bv.credits.grants.filter((g) => g.category === "promotional" && (g.amountCents === 600 || g.amountCents === 200)).length === 2, "grants: trial (promotional), pack (paid), 2 late credits", bv.credits.grants.map((g) => `${g.name}:${g.amountCents}`));
    check(bv.preview?.creditsAppliedCents === usageCents && bv.preview.totalCents === 0, "invoice preview: $82.00 of usage, all covered by credits, $0 due", bv.preview);
    check(bv.tier === "prepaid" && bv.trust.paidInvoices === 0, "still prepaid before the first monthly invoice", bv.trust);

    // 10 -----------------------------------------------------------------
    section("10. Close the month");
    const close = await call("POST", "/api/demo/clock", { action: "close_month" }, { timeoutMs: 320_000, label: "POST /api/demo/clock close_month" });
    const cj = close.json as unknown as { finished: boolean; seconds: number; steps: { step: string; atSeconds: number; detail?: string }[]; warnings: string[]; invoice: { number: string | null; status: string; subtotalCents: number; creditsAppliedCents: number; totalCents: number; amountPaidCents: number; hostedUrl: string | null } | null; trust: { tier: string; paidInvoices: number; thresholdCapCents: number | null }; period: { start: string; end: string } | null };
    for (const st of cj.steps ?? []) console.log(`        ${String(st.atSeconds).padStart(6)} s  ${st.step}${st.detail ? ` (${st.detail})` : ""}`);
    for (const wn of cj.warnings ?? []) console.log(`        warning: ${wn}`);
    check(close.status === 200 && cj.finished, `month closed in ${cj.seconds} s`, { status: close.status, error: close.json.error, warnings: cj.warnings });
    const inv = cj.invoice;
    check(inv?.status === "paid" && inv.subtotalCents === usageCents && inv.creditsAppliedCents === usageCents && inv.totalCents === 0 && !!inv.hostedUrl, `invoice ${inv?.number} paid: $82.00 of usage, credits applied $82.00, $0 to the card`, inv);
    check(cj.period?.start === period0.end, "the subscription moved to the next billing period", { before: period0, after: cj.period });
    let trust = cj.trust;
    if (trust?.tier !== "trusted") {
      console.log("     trust not counted yet (Stripe writes the credit transactions a little later); polling /api/billing");
      const t = await until(
        "the trusted tier",
        async () => {
          const b = (await call("GET", "/api/billing", undefined, { label: "GET /api/billing (polling)", quiet: true })).json as unknown as Billing;
          return b.trust?.tier === "trusted" ? b.trust : null;
        },
        120_000,
      );
      if (t) trust = { tier: t.tier, paidInvoices: t.paidInvoices, thresholdCapCents: t.capCents };
    }
    check(trust?.tier === "trusted" && trust.paidInvoices === 1 && trust.thresholdCapCents === 100000, "trusted after an invoice paid with pack credits; spending cap $1,000", trust);
    const subNow = await stripe().subscriptions.retrieve(acc.json.subscriptionId as string);
    check(subNow.billing_thresholds?.amount_gte === 100000, "Stripe subscription has billing_thresholds.amount_gte = 100000", subNow.billing_thresholds);
    const b3 = await call("GET", "/api/billing", undefined, { label: "GET /api/billing (after the close)" });
    const bv3 = b3.json as unknown as Billing;
    check(bv3.invoices.some((i) => i.billingReason === "subscription_cycle" && i.status === "paid") && bv3.usage.every((x) => x.quantity === 0), "billing page: the paid monthly invoice, and a fresh month with no usage", { invoices: bv3.invoices.map((i) => `${i.number}:${i.status}`), usage: bv3.usage });
    const clockAfter = await call("GET", "/api/demo/clock");
    check(clockAfter.json.canCloseMonth === true && (clockAfter.json.lastInvoice as { status: string } | null)?.status === "paid", "demo console: last invoice paid, ready for the next month", { last: clockAfter.json.lastInvoice, reason: clockAfter.json.reason });
    const feed = await until(
      "the event feed",
      async () => {
        const b = (await call("GET", "/api/billing", undefined, { label: "GET /api/billing (polling)", quiet: true })).json as unknown as Billing;
        return b.events.some((e) => e.type === "invoice.paid") ? b.events : null;
      },
      90_000,
    );
    check(!!feed, "event feed shows the invoice.paid event (webhook or background pull)", feed?.slice(0, 5));
  } catch (err) {
    check(false, "flow stopped with an error", err instanceof Error ? `${err.message}\n${err.stack}` : String(err));
  } finally {
    for (const o of others) await cleanup(o.id, o.clock).catch(() => {});
    if (wsId && !KEEP) await cleanup(wsId, clockId);
    else if (wsId) console.log(`kept workspace ${wsId} (clean up: npx tsx --conditions=react-server scripts/data-e2e.ts --cleanup ${wsId})`);
  }

  // ---------- report ----------
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${"=".repeat(100)}\nRESULTS (${results.length - failed.length}/${results.length} passed, ${Math.round((Date.now() - started) / 1000)} s)\n${"=".repeat(100)}`);
  let last = "";
  for (const r of results) {
    if (r.area !== last) console.log(`${r.area}`);
    last = r.area;
    console.log(`  ${r.pass ? "PASS" : "FAIL"}  ${r.name}`);
  }
  console.log(`\nROUTE TIMINGS (ms)`);
  const groups = new Map<string, number[]>();
  for (const t of timings) groups.set(t.route, [...(groups.get(t.route) ?? []), t.ms]);
  for (const [route, ms] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    const sorted = [...ms].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    console.log(`  ${route.padEnd(64)} n=${String(ms.length).padStart(2)}  median ${String(med).padStart(6)}  max ${String(sorted[sorted.length - 1]).padStart(6)}`);
  }
  if (failed.length) {
    console.log(`\n${failed.length} FAILED:`);
    for (const f of failed) console.log(`  - [${f.area}] ${f.name}: ${f.detail}`);
  }
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
