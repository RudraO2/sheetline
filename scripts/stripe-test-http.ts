// End-to-end test of the Stripe routes through the running dev server, with a real session and the real Stripe sandbox.
// Hosted Checkout needs a browser, so the test runs in phases and keeps its state (cookies, ids) in a JSON file:
//
//   npx tsx --conditions=react-server scripts/stripe-test-http.ts start [state.json] [baseUrl]
//       /start, billing view, clock, quote PDF, accept quote (twice), Checkout URLs, portal, bad inputs.
//       Prints a setup and a pack Checkout URL: pay both in a browser with 4242 4242 4242 4242.
//   ... after-checkout [state.json]   /api/checkout/complete for both sessions (card, trial, pack credits)
//   ... month [state.json]            delivers 12+2+1 sheets (ledger rows + meter events), budget alert, late credit,
//                                     closes month 1 (all credits), late credit after invoicing, delivers 50 more sheets,
//                                     closes month 2 (card charged), late credit -> credit note, final billing view
//   ... second [state.json]           second account in the same browser: prints its setup Checkout URL
//   ... second-check [state.json]     completes it: the trial must be refused (same card, same browser)
//   ... webhook [state.json]          signed test event against /api/stripe/webhook (needs STRIPE_WEBHOOK_SECRET on the server)
//   ... reset [state.json]            /api/demo/reset and the empty billing view after it
//   ... cleanup [state.json]          deletes the test workspaces (rows) and their test clocks
// Prints ids, statuses and amounts only, never keys.
import { config } from "dotenv";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";

config({ path: resolve(process.cwd(), ".env.local"), quiet: true });

const [phase = "start", statePathArg, baseArg] = process.argv.slice(2);
const STATE = statePathArg || resolve(process.cwd(), "stripe-test-state.json");
const BASE = baseArg || "http://localhost:3000";

type State = {
  base: string;
  cookies: Record<string, string>;
  workspaceId?: string;
  customerId?: string;
  clockId?: string;
  setupSessionId?: string;
  packSessionId?: string;
  jobId?: string;
  setId?: string;
  sheets?: string[];
  month1InvoiceId?: string;
  second?: { cookies: Record<string, string>; workspaceId?: string; clockId?: string; setupSessionId?: string };
  oldClocks?: string[];
};

const state: State = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { base: BASE, cookies: {} };
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));

let failures = 0;
const check = (cond: unknown, msg: string, extra?: unknown) => {
  if (cond) console.log(`  ok   ${msg}`);
  else {
    failures++;
    console.log(`  FAIL ${msg}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 900));
  }
};
const usd = (c: unknown) => (typeof c === "number" ? `$${(c / 100).toFixed(2)}` : String(c));

type Res = { status: number; json: Record<string, unknown>; ms: number; headers: Headers; bytes?: Buffer };

async function call(jar: Record<string, string>, method: string, path: string, body?: unknown, opts: { raw?: boolean; headers?: Record<string, string> } = {}): Promise<Res> {
  const t0 = Date.now();
  const cookie = Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  const res = await fetch(state.base + path, {
    method,
    redirect: "manual",
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(opts.headers ?? {}),
    },
    body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
  for (const sc of res.headers.getSetCookie?.() ?? []) {
    const [pair] = sc.split(";");
    const i = pair.indexOf("=");
    if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  }
  if (opts.raw) {
    const bytes = Buffer.from(await res.arrayBuffer());
    let json: Record<string, unknown> = {};
    if ((res.headers.get("content-type") ?? "").includes("json")) json = JSON.parse(bytes.toString("utf8"));
    return { status: res.status, json, ms: Date.now() - t0, headers: res.headers, bytes };
  }
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { nonJson: text.slice(0, 200) };
  }
  return { status: res.status, json, ms: Date.now() - t0, headers: res.headers };
}
const api = (method: string, path: string, body?: unknown, opts?: { raw?: boolean; headers?: Record<string, string> }) => call(state.cookies, method, path, body, opts);

async function libs() {
  const S = await import("../src/lib/stripe/index");
  const C = await import("../src/lib/stripe/client");
  const { db } = await import("../src/lib/db/client");
  return { S, stripe: C.stripe, db };
}

// ---------------- phases ----------------

async function start() {
  console.log(`== start (${state.base})`);
  state.cookies = {};
  const r = await api("GET", "/start");
  check(r.status === 303 || r.status === 307, `/start redirects (${r.status} in ${r.ms} ms)`, r.json);
  const loc = r.headers.get("location") ?? "";
  check(loc.includes("/app/onboarding") && !loc.includes("setup_error"), `redirect to onboarding without setup error: ${loc}`);
  check(!!state.cookies.sl_session, "session cookie set");

  const w = await api("GET", "/api/workspace");
  const ws = w.json.workspace as Record<string, unknown>;
  state.workspaceId = ws?.id as string;
  state.customerId = ws?.stripeCustomerId as string;
  state.clockId = ws?.stripeTestClockId as string;
  check(!!state.customerId && !!state.clockId, `workspace ${state.workspaceId} has customer ${state.customerId} and clock ${state.clockId}`);
  check((ws?.quote as Record<string, unknown>)?.id, `quote ${(ws?.quote as Record<string, unknown>)?.id} (${(ws?.quote as Record<string, unknown>)?.status})`);
  save();

  const b = await api("GET", "/api/billing");
  check(b.status === 200 && b.json.ok === true, `GET /api/billing 200 in ${b.ms} ms`, b.json);
  check(b.json.tier === "prepaid" && b.json.preview === null, "prepaid, no preview before the rate card is accepted", { tier: b.json.tier, preview: b.json.preview });
  check(Array.isArray(b.json.usage) && (b.json.usage as unknown[]).length === 3, "usage has the three meters");
  check(typeof b.json.clockNow === "string", `clockNow ${b.json.clockNow}`);
  const credits = b.json.credits as Record<string, unknown>;
  check(credits && credits.availableCents === 0 && "stripeAvailableCents" in credits && "accruedCents" in credits, "credits block has availableCents, stripeAvailableCents, accruedCents", credits);

  const c = await api("GET", "/api/demo/clock");
  const clock = c.json.clock as Record<string, unknown>;
  check(c.status === 200 && clock?.id === state.clockId && clock?.status === "ready", `clock ready at ${clock?.frozenTime}`, c.json);
  check(c.json.canCloseMonth === false && typeof c.json.reason === "string", `cannot close the month yet: ${c.json.reason}`);
  const cm = await api("POST", "/api/demo/clock", { action: "close_month" });
  check(cm.status === 409 && cm.json.code === "no_subscription", `close_month before accepting -> 409 ${cm.json.code}`, cm.json);
  const bad = await api("POST", "/api/demo/clock", { action: "nope" });
  check(bad.status === 400, `unknown clock action -> 400`);

  const pdf = await api("GET", "/api/quote/pdf", undefined, { raw: true });
  check(pdf.status === 200 && (pdf.headers.get("content-type") ?? "").includes("application/pdf") && pdf.bytes?.subarray(0, 4).toString() === "%PDF", `quote PDF ${pdf.bytes?.length} bytes in ${pdf.ms} ms`, pdf.json);
  const pdf2 = await api("GET", "/api/quote/pdf", undefined, { raw: true });
  check(pdf2.status === 200 && pdf2.ms < 5000, `quote PDF again from cache in ${pdf2.ms} ms`);

  const acc = await api("POST", "/api/quote/accept", {});
  check(acc.status === 200 && typeof acc.json.subscriptionId === "string" && acc.json.via === "quote", `accept -> ${acc.json.subscriptionId} via ${acc.json.via} in ${acc.ms} ms`, acc.json);
  const acc2 = await api("POST", "/api/quote/accept", {});
  check(acc2.status === 200 && acc2.json.subscriptionId === acc.json.subscriptionId && acc2.json.alreadyAccepted === true, "second accept returns the same subscription");
  const w2 = await api("GET", "/api/workspace");
  const ws2 = w2.json.workspace as Record<string, unknown>;
  check(ws2?.status === "active" && ws2?.subscriptionId === acc.json.subscriptionId, `workspace active with ${ws2?.subscriptionId}`, { status: ws2?.status });

  const b2 = await api("GET", "/api/billing?fresh=1");
  const period = b2.json.period as Record<string, unknown>;
  check(b2.status === 200 && period?.start && period?.end, `period ${period?.start} to ${period?.end}`);
  check(b2.json.preview && (b2.json.preview as Record<string, unknown>).totalCents === 0, "preview exists, $0 so far");

  const c2 = await api("GET", "/api/demo/clock");
  check(c2.json.canCloseMonth === true, "clock: month can be closed now");

  // Checkout: bad inputs, then the two sessions the browser completes.
  for (const packs of [0, 11, 1.5, "x"]) {
    const r = await api("POST", "/api/checkout/pack", { packs });
    check(r.status === 400, `pack with packs=${JSON.stringify(packs)} -> 400`);
  }
  const setup = await api("POST", "/api/checkout/setup", {}, { headers: { referer: `${state.base}/app/onboarding?x=1` } });
  check(setup.status === 200 && typeof setup.json.url === "string" && String(setup.json.url).startsWith("https://checkout.stripe.com/"), `setup session ${setup.json.sessionId}`, setup.json);
  check(!!state.cookies.sl_visitor, `visitor cookie set (${state.cookies.sl_visitor?.slice(0, 8)}...)`);
  const pack = await api("POST", "/api/checkout/pack", { packs: 1 });
  check(pack.status === 200 && pack.json.amountCents === 25000 && pack.json.packs === 1, `pack session ${pack.json.sessionId} for ${usd(pack.json.amountCents)}`, pack.json);
  state.setupSessionId = setup.json.sessionId as string;
  state.packSessionId = pack.json.sessionId as string;
  save();

  const { stripe } = await libs();
  const ss = await stripe().checkout.sessions.retrieve(state.setupSessionId);
  check(ss.success_url?.startsWith(`${state.base}/app/onboarding?checkout=success`) && ss.metadata?.visitor_id === state.cookies.sl_visitor, `setup returns to the referring page: ${ss.success_url}`);
  const ps = await stripe().checkout.sessions.retrieve(state.packSessionId);
  check(ps.success_url?.startsWith(`${state.base}/app/billing?checkout=success`) && ps.payment_method_types?.join(",") === "card", `pack returns to /app/billing, cards only`, { success: ps.success_url, pmt: ps.payment_method_types });
  check(ps.invoice_creation?.enabled === true && ps.currency === "usd", "pack: invoice_creation on, USD");

  const open = await api("POST", "/api/checkout/complete", { sessionId: state.setupSessionId });
  check(open.status === 200 && open.json.status === "open" && open.json.mode === "setup" && open.json.trial === null, "complete on an unpaid session changes nothing", open.json);
  const badId = await api("POST", "/api/checkout/complete", { sessionId: "nope" });
  check(badId.status === 400, "complete with a malformed id -> 400");
  const missing = await api("POST", "/api/checkout/complete", { sessionId: "cs_test_a1doesnotexist000000000000000000000000000000000000000000" });
  check(missing.status === 404, `complete with an unknown id -> ${missing.status}`, missing.json);

  const portal = await api("POST", "/api/portal", {});
  check(portal.status === 200 && String(portal.json.url).startsWith("https://billing.stripe.com/"), `portal ${String(portal.json.url).slice(0, 40)}...`, portal.json);

  const budgetBad = await api("POST", "/api/billing/budget", { sheets: -1 });
  check(budgetBad.status === 400, "budget -1 -> 400");

  console.log("\nPay these in a browser with 4242 4242 4242 4242, any future date, any CVC, any US ZIP:");
  console.log(`SETUP_URL=${setup.json.url}`);
  console.log(`PACK_URL=${pack.json.url}`);
}

async function afterCheckout() {
  console.log("== after-checkout");
  const s = await api("POST", "/api/checkout/complete", { sessionId: state.setupSessionId });
  const trial = s.json.trial as Record<string, unknown> | null;
  check(s.status === 200 && s.json.status === "complete" && s.json.mode === "setup", `setup session complete (${s.ms} ms)`, s.json);
  check(trial?.granted === true, `trial granted: ${JSON.stringify(trial)}`);
  const p = await api("POST", "/api/checkout/complete", { sessionId: state.packSessionId });
  const pack = p.json.pack as Record<string, unknown> | null;
  check(p.status === 200 && p.json.mode === "payment" && p.json.paymentStatus === "paid", `pack session paid (${p.ms} ms)`, p.json);
  check(pack?.amountCents === 25000 && typeof pack?.grantId === "string", `pack grant ${pack?.grantId} ${usd(pack?.amountCents)}`);
  const again = await api("POST", "/api/checkout/complete", { sessionId: state.packSessionId });
  check((again.json.pack as Record<string, unknown>)?.grantId === pack?.grantId, "completing the pack again reuses the same grant");

  const w = await api("GET", "/api/workspace");
  const ws = w.json.workspace as Record<string, unknown>;
  check((ws?.card as Record<string, unknown>)?.last4 === "4242" && ws?.trialGranted === true, `workspace card ${JSON.stringify(ws?.card)}, trial ${ws?.trialGranted}`);

  const b = await api("GET", "/api/billing?fresh=1");
  const credits = b.json.credits as Record<string, unknown>;
  const grants = (credits?.grants as Record<string, unknown>[]) ?? [];
  check(credits?.availableCents === 31000 && credits?.stripeAvailableCents === 31000, `credits available ${usd(credits?.availableCents)} (Stripe ${usd(credits?.stripeAvailableCents)})`, credits);
  check(grants.length === 2 && grants.some((g) => g.category === "paid") && grants.some((g) => g.category === "promotional"), "two grants: paid pack + promotional trial", grants);
  const invoices = (b.json.invoices as Record<string, unknown>[]) ?? [];
  check(invoices.some((i) => i.billingReason === "manual" && i.status === "paid" && i.totalCents === 25000), "pack receipt invoice (paid, $250) listed", invoices.map((i) => ({ r: i.billingReason, s: i.status, t: i.totalCents })));
  check(b.json.tier === "prepaid", "still prepaid: a pack purchase is not a monthly invoice");
  console.log(`  events: ${((b.json.events as Record<string, unknown>[]) ?? []).map((e) => e.type).join(", ")}`);
}

async function deliver(meter: "sheets_taken_off" | "sheets_revised" | "rush_sheets", sheetIds: string[], priceCents: (i: number) => number, tag: string) {
  const { S, db } = await libs();
  const now = await S.stripeClockNow(state.clockId!);
  let ok = 0;
  for (let i = 0; i < sheetIds.length; i++) {
    const identifier = `test:${state.jobId}:sheet:${sheetIds[i].slice(0, 8)}:rev:0:${meter}:${tag}`;
    const { data, error } = await db()
      .from("usage_events")
      .insert({
        workspace_id: state.workspaceId,
        sheet_id: sheetIds[i],
        job_id: state.jobId,
        meter,
        value: 1,
        identifier,
        stripe_status: "pending",
        occurred_at: now.toISOString(),
        price_cents: priceCents(i),
      })
      .select("id")
      .single();
    if (error) throw new Error(`usage insert: ${error.message}`);
    const res = await S.stripeRecordUsage({ workspaceId: state.workspaceId!, customerId: state.customerId!, testClockId: state.clockId!, meter, value: 1, identifier });
    await db().from("usage_events").update({ stripe_status: res.ok ? "sent" : "failed", error: res.error ?? null }).eq("id", data.id);
    if (res.ok) ok++;
  }
  return ok;
}

async function makeSheets(n: number, from: number) {
  const { db } = await libs();
  if (!state.jobId) {
    const job = await db().from("jobs").insert({ workspace_id: state.workspaceId, name: "Stripe test job", status: "in_takeoff" }).select("id").single();
    if (job.error) throw new Error(job.error.message);
    state.jobId = job.data.id;
    const set = await db().from("plan_sets").insert({ job_id: state.jobId, kind: "base", seq: 0, status: "ready", pages: 100 }).select("id").single();
    if (set.error) throw new Error(set.error.message);
    state.setId = set.data.id;
  }
  const rows = Array.from({ length: n }, (_, i) => ({
    job_id: state.jobId,
    set_id: state.setId,
    page_index: from + i,
    sheet_number: `A${100 + from + i}`,
    trade_relevant: true,
    status: "delivered",
    kind: "base",
  }));
  const ins = await db().from("sheets").insert(rows).select("id, page_index").order("page_index");
  if (ins.error) throw new Error(ins.error.message);
  const ids = (ins.data as { id: string }[]).map((r) => r.id);
  state.sheets = [...(state.sheets ?? []), ...ids];
  save();
  return ids;
}

async function closeMonth(label: string) {
  const r = await api("POST", "/api/demo/clock", { action: "close_month" });
  const inv = r.json.invoice as Record<string, unknown> | null;
  check(r.status === 200 && r.json.finished === true, `${label}: close_month ${r.status} in ${Math.round(r.ms / 1000)} s`, { error: r.json.error, warnings: r.json.warnings });
  for (const s of (r.json.steps as { step: string; atSeconds: number; detail?: string }[]) ?? []) console.log(`       ${String(s.atSeconds).padStart(5)} s  ${s.step}${s.detail ? `: ${s.detail}` : ""}`);
  for (const w of (r.json.warnings as string[]) ?? []) console.log(`       warning: ${w}`);
  return { r, inv };
}

async function month() {
  console.log("== month 1: 12 sheets taken off, 2 revised, 1 rush");
  const { S, stripe } = await libs();
  const ids = await makeSheets(14, 0);
  const takeoff = ids.slice(0, 12);
  const revised = ids.slice(12, 14);
  check((await deliver("sheets_taken_off", takeoff, () => 600, "m1")) === 12, "12 takeoff meter events sent");
  check((await deliver("sheets_revised", revised, () => 300, "m1")) === 2, "2 revised meter events sent");
  check((await deliver("rush_sheets", [takeoff[0]], () => 200, "m1")) === 1, "1 rush meter event sent");

  const bud = await api("POST", "/api/billing/budget", { sheets: 10 });
  check(bud.status === 200 && typeof bud.json.alertId === "string", `budget 10 sheets -> alert ${bud.json.alertId}`, bud.json);
  const alert1 = bud.json.alertId as string;

  const late = await S.stripeGrantLateCredit({
    workspaceId: state.workspaceId!,
    customerId: state.customerId!,
    meter: "sheets_taken_off",
    amountCents: 600,
    label: "Late: Stripe test job, sheet A101",
    sheetId: takeoff[1],
  });
  check(late.type === "credit_grant", `late credit in an open month -> ${late.type} ${late.id}`);

  const b = await api("GET", "/api/billing?fresh=1");
  const usage = Object.fromEntries(((b.json.usage as { meter: string; quantity: number }[]) ?? []).map((u) => [u.meter, u.quantity]));
  check(usage.sheets_taken_off === 12 && usage.sheets_revised === 2 && usage.rush_sheets === 1, `ledger usage ${JSON.stringify(usage)}`);
  const credits = b.json.credits as Record<string, number>;
  check(credits.accruedCents === 8000 && credits.stripeAvailableCents === 31600 && credits.availableCents === 23600, `credits: Stripe ${usd(credits.stripeAvailableCents)} - used ${usd(credits.accruedCents)} = ${usd(credits.availableCents)}`, credits);
  const budget = b.json.budget as Record<string, unknown>;
  check(budget.usedSheets === 12 && budget.triggered === true, `budget: ${budget.usedSheets} of ${budget.sheets}, triggered ${budget.triggered}`);
  const { r: c1, inv: inv1 } = await closeMonth("month 1");
  check(inv1 && inv1.status === "paid" && inv1.subtotalCents === 8000 && inv1.totalCents === 0 && inv1.creditsAppliedCents === 8000, `month 1 invoice ${inv1?.number}: subtotal ${usd(inv1?.subtotalCents)}, credits ${usd(inv1?.creditsAppliedCents)}, total ${usd(inv1?.totalCents)}, ${inv1?.status}`, inv1);
  const trust = c1.json.trust as Record<string, unknown>;
  check(trust?.tier === "trusted" && trust?.paidInvoices === 1 && trust?.thresholdCapCents === 100000, `trust after month 1: ${JSON.stringify(trust)} (paid credits from the pack count)`);
  state.month1InvoiceId = inv1?.id as string;
  save();
  const sub = await stripe().subscriptions.retrieve((await api("GET", "/api/workspace")).json.workspace ? ((await api("GET", "/api/workspace")).json.workspace as Record<string, string>).subscriptionId : "");
  check(sub.billing_thresholds?.amount_gte === 100000, `subscription billing_thresholds.amount_gte = ${sub.billing_thresholds?.amount_gte}`);
  const wsAfter = (await api("GET", "/api/workspace")).json.workspace as Record<string, unknown>;
  check(wsAfter.tier === "trusted" && wsAfter.paidInvoices === 1 && wsAfter.thresholdCapCents === 100000, "workspace view shows trusted, 1 paid invoice, $1,000 cap");
  const b1 = await api("GET", "/api/billing?fresh=1");
  check((b1.json.budget as Record<string, unknown>).alertId !== alert1 && (b1.json.budget as Record<string, unknown>).triggered === false, `budget alert renewed for month 2: ${(b1.json.budget as Record<string, unknown>).alertId}`);
  const usage2 = Object.fromEntries(((b1.json.usage as { meter: string; quantity: number }[]) ?? []).map((u) => [u.meter, u.quantity]));
  check(usage2.sheets_taken_off === 0, "month 2 starts with no usage");
  check((b1.json.credits as Record<string, number>).availableCents === 23600, `credits left after month 1: ${usd((b1.json.credits as Record<string, number>).availableCents)}`);
  check(((b1.json.invoices as Record<string, unknown>[]) ?? []).some((i) => i.id === state.month1InvoiceId && i.status === "paid"), "month 1 invoice listed as paid");

  const late2 = await S.stripeGrantLateCredit({
    workspaceId: state.workspaceId!,
    customerId: state.customerId!,
    meter: "sheets_taken_off",
    amountCents: 600,
    label: "Late: Stripe test job, sheet A102",
    sheetId: takeoff[2],
  });
  check(late2.type === "credit_grant", `late credit for an invoiced sheet paid by credits -> ${late2.type} (credits come back as credits)`);

  console.log("== month 2: 50 sheets taken off");
  const ids2 = await makeSheets(50, 14);
  check((await deliver("sheets_taken_off", ids2, () => 600, "m2")) === 50, "50 takeoff meter events sent (clock about a month ahead of real time)");
  const { r: c2, inv: inv2 } = await closeMonth("month 2");
  check(inv2 && inv2.status === "paid" && inv2.subtotalCents === 30000 && (inv2.amountPaidCents as number) > 0, `month 2 invoice ${inv2?.number}: subtotal ${usd(inv2?.subtotalCents)}, credits ${usd(inv2?.creditsAppliedCents)}, card ${usd(inv2?.amountPaidCents)}`, inv2);
  check(inv2?.creditsAppliedCents === 24200 && inv2?.amountPaidCents === 5800, "credits $242 ($236 pack + $6 late), card charged $58");
  const trust2 = c2.json.trust as Record<string, unknown>;
  check(trust2?.paidInvoices === 2 && trust2?.thresholdCapCents === 100000, `trust after month 2: ${JSON.stringify(trust2)}`);

  const late3 = await S.stripeGrantLateCredit({
    workspaceId: state.workspaceId!,
    customerId: state.customerId!,
    meter: "sheets_taken_off",
    amountCents: 600,
    label: "Late: Stripe test job, sheet A120",
    sheetId: ids2[5],
  });
  check(late3.type === "credit_note", `late credit for a card-paid invoiced sheet -> ${late3.type} ${late3.id}`);
  const b2 = await api("GET", "/api/billing?fresh=1");
  const inv2View = ((b2.json.invoices as Record<string, unknown>[]) ?? []).find((i) => i.id === inv2?.id);
  const notes = (inv2View?.creditNotes as Record<string, unknown>[]) ?? [];
  check(notes.length === 1, `month 2 invoice shows the credit note: ${JSON.stringify(notes)}`);
  const grants = ((b2.json.credits as Record<string, unknown>).grants as Record<string, unknown>[]) ?? [];
  console.log(`  grants: ${grants.map((g) => `${g.name} ${usd(g.amountCents)} left ${usd(g.remainingCents)}`).join(" | ")}`);
  console.log(`  events: ${((b2.json.events as Record<string, unknown>[]) ?? []).length} in feed, e.g. ${((b2.json.events as Record<string, unknown>[]) ?? []).slice(0, 6).map((e) => e.summary ?? e.type).join(" / ")}`);
  check(((b2.json.events as Record<string, unknown>[]) ?? []).some((e) => e.type === "invoice.paid"), "feed has invoice.paid");
}

async function second() {
  console.log("== second account in the same browser (same visitor cookie)");
  const jar: Record<string, string> = { sl_visitor: state.cookies.sl_visitor };
  const r = await call(jar, "GET", "/start?fresh=1");
  check(r.status === 303 || r.status === 307, `/start?fresh=1 -> ${r.status}`);
  const w = await call(jar, "GET", "/api/workspace");
  const ws = w.json.workspace as Record<string, string>;
  check(ws?.id && ws.id !== state.workspaceId, `second workspace ${ws?.id}`);
  const setup = await call(jar, "POST", "/api/checkout/setup", {});
  check(setup.status === 200 && jar.sl_visitor === state.cookies.sl_visitor, "same visitor cookie used");
  state.second = { cookies: jar, workspaceId: ws?.id, clockId: ws?.stripeTestClockId, setupSessionId: setup.json.sessionId as string };
  save();
  console.log(`SECOND_SETUP_URL=${setup.json.url}`);
}

async function secondCheck() {
  console.log("== second account: trial must be refused");
  const jar = state.second!.cookies;
  const s = await call(jar, "POST", "/api/checkout/complete", { sessionId: state.second!.setupSessionId });
  const trial = s.json.trial as Record<string, unknown> | null;
  check(s.status === 200 && s.json.status === "complete", "second setup session complete", s.json);
  check(trial?.granted === false && String(trial?.reason).includes("already received it"), `trial refused: ${trial?.reason}`);
  const b = await call(jar, "GET", "/api/billing?fresh=1");
  check((b.json.credits as Record<string, number>).availableCents === 0, "second account has no credits");
  check(((b.json.events as Record<string, unknown>[]) ?? []).some((e) => e.type === "sheetline.trial_refused"), "feed explains the refusal");
}

async function webhook() {
  console.log("== webhook");
  const { stripe } = await libs();
  const unsigned = await api("POST", "/api/stripe/webhook", "{}", { headers: { "content-type": "application/json" } });
  if (unsigned.status === 500 && unsigned.json.code === "webhook_secret_missing") {
    check(true, "server has no STRIPE_WEBHOOK_SECRET: route refuses with 500 webhook_secret_missing (never skips verification)");
    return;
  }
  check(unsigned.status === 400, `unsigned event -> ${unsigned.status}`);
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return console.log("  (no STRIPE_WEBHOOK_SECRET in .env.local, cannot sign a test event)");
  const ev = (await stripe().events.list({ limit: 1, types: ["invoice.paid"] })).data[0];
  const payload = JSON.stringify(ev);
  const header = stripe().webhooks.generateTestHeaderString({ payload, secret });
  const r = await api("POST", "/api/stripe/webhook", payload, { headers: { "stripe-signature": header, "content-type": "application/json" } });
  check(r.status === 200 && r.json.received === true, `signed ${ev.type} -> ${r.status} ${JSON.stringify(r.json)}`);
  const bad = await api("POST", "/api/stripe/webhook", payload, { headers: { "stripe-signature": header.replace(/v1=[0-9a-f]{4}/, "v1=0000") } });
  check(bad.status === 400, "tampered signature -> 400");
}

async function reset() {
  console.log("== reset");
  const { stripe } = await libs();
  const before = state.clockId;
  const r = await api("POST", "/api/demo/reset", {});
  const ws = r.json.workspace as Record<string, unknown>;
  check(r.status === 200 && ws?.stripeTestClockId && ws.stripeTestClockId !== before, `reset ${r.status} in ${r.ms} ms: clock ${before} -> ${ws?.stripeTestClockId}`, r.json);
  check(r.json.oldClockDeleted === true, "old clock deleted");
  check(ws?.tier === "prepaid" && ws?.trialGranted === false && ws?.paidInvoices === 0 && ws?.subscriptionId === null && ws?.card === null, "workspace back to prepaid, no card, no subscription");
  check((ws?.quote as Record<string, unknown>)?.status === "open", "new quote open");
  try {
    const c = await stripe().testHelpers.testClocks.retrieve(before!);
    check((c as unknown as { deleted?: boolean }).deleted === true, "old clock gone in Stripe");
  } catch (err) {
    check((err as { code?: string }).code === "resource_missing", "old clock gone in Stripe");
  }
  state.oldClocks = [...(state.oldClocks ?? []), before!];
  state.clockId = ws?.stripeTestClockId as string;
  state.customerId = ws?.stripeCustomerId as string;
  state.jobId = undefined;
  state.sheets = [];
  save();
  const b = await api("GET", "/api/billing?fresh=1");
  check(b.status === 200 && ((b.json.invoices as unknown[]) ?? []).length === 0 && ((b.json.credits as Record<string, unknown>).grants as unknown[]).length === 0, "billing view empty after reset");
  check(((b.json.events as unknown[]) ?? []).every((e) => !String((e as Record<string, unknown>).type).startsWith("invoice.")), "no old invoice events in the feed", (b.json.events as unknown[])?.slice(0, 5));
  const jobs = await api("GET", "/api/jobs");
  check(Array.isArray(jobs.json.jobs) && (jobs.json.jobs as unknown[]).length === 0, "jobs cleared");
}

async function cleanup() {
  console.log("== cleanup");
  const { stripe, db } = await libs();
  const wsIds = [state.workspaceId, state.second?.workspaceId].filter(Boolean) as string[];
  const clocks = new Set<string>();
  for (const id of wsIds) {
    const { data } = await db().from("workspaces").select("stripe_test_clock_id").eq("id", id).maybeSingle();
    if (data?.stripe_test_clock_id) clocks.add(data.stripe_test_clock_id);
  }
  if (state.second?.clockId) clocks.add(state.second.clockId);
  for (const c of clocks) {
    try {
      await stripe().testHelpers.testClocks.del(c);
      console.log(`  deleted clock ${c}`);
    } catch (err) {
      console.log(`  clock ${c}: ${(err as Error).message}`);
    }
  }
  for (const id of wsIds) {
    const { error } = await db().from("workspaces").delete().eq("id", id);
    console.log(`  deleted workspace ${id}${error ? ` (error ${error.message})` : ""}`);
  }
}

/** Status of the Checkout sessions in the state file (did the browser step finish?). */
async function sessions() {
  const { stripe } = await libs();
  for (const id of [state.setupSessionId, state.packSessionId, state.second?.setupSessionId].filter(Boolean) as string[]) {
    const cs = await stripe().checkout.sessions.retrieve(id, { expand: ["setup_intent", "payment_intent"] });
    const si = cs.setup_intent as { status?: string; last_setup_error?: { message?: string } } | null;
    const pi = cs.payment_intent as { status?: string; last_payment_error?: { message?: string } } | null;
    console.log(
      `  ${id.slice(0, 24)}... ${cs.mode} ${cs.status} ${cs.payment_status} si=${si?.status ?? "-"} ${si?.last_setup_error?.message ?? ""} pi=${pi?.status ?? "-"} ${pi?.last_payment_error?.message ?? ""} invoice=${typeof cs.invoice === "string" ? cs.invoice : (cs.invoice?.id ?? "-")}`,
    );
  }
}

const phases: Record<string, () => Promise<void>> = {
  sessions,
  start,
  "after-checkout": afterCheckout,
  month,
  second,
  "second-check": secondCheck,
  webhook,
  reset,
  cleanup,
};

(phases[phase] ?? (async () => console.log(`unknown phase ${phase}; use ${Object.keys(phases).join(", ")}`)))()
  .catch((err) => {
    failures++;
    console.log(`  FAIL phase ${phase} threw: ${(err as Error).stack ?? err}`);
  })
  .finally(() => {
    save();
    console.log(`\n${failures === 0 ? "PASS" : `FAILURES: ${failures}`} (${phase})`);
    process.exit(failures === 0 ? 0 : 1);
  });

void randomUUID;
