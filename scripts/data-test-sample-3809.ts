// End-to-end HTTP test of the primary sample (Maine BGS 3809) against a running deployment (real Stripe sandbox,
// Supabase, Claude): /start -> rate card -> trial credit -> job from sample:maine-3809/drawings.pdf -> 2400 px renders
// made in Node the way the browser makes them -> submit -> Claude takes off every sheet -> reviewer approves A1.0
// (meter event) -> Addendum 3 (specs only) and Addendum 4 (4 reissued sheets) -> revised sheets get their own
// automatic takeoff. Keeps the workspace so it can be opened in the UI.
// Run: npx tsx --conditions=react-server scripts/data-test-sample-3809.ts [baseUrl]
import { config } from "dotenv";
import { resolve } from "node:path";
import { pdfToPageText } from "./data-pagetext";
import { loadPdfNode } from "./pdf-node";
import { createCanvas } from "@napi-rs/canvas";

config({ path: resolve(process.cwd(), ".env.local"), quiet: true });
const BASE = process.argv.slice(2).find((a) => a.startsWith("http")) || "https://sheetline-app.vercel.app";
const SAMPLES = resolve(process.cwd(), "public/samples/maine-3809");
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
    signal: AbortSignal.timeout(320_000),
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie?.startsWith("sl_session=")) cookie = setCookie.split(";")[0];
  let json: J = {};
  try {
    json = JSON.parse(await res.text());
  } catch {
    /* redirect */
  }
  if (!quiet) console.log(`     ${method} ${path} -> ${res.status} (${Date.now() - t0} ms)${json.ok === false ? ` ${json.code}: ${json.error}` : ""}`);
  return { status: res.status, json, headers: res.headers };
}
async function upload(jobId: string, kind: "plan" | "pagetext" | "render", fileName: string, body: Buffer | string, contentType: string, sheetId?: string) {
  const s = await call("POST", "/api/uploads/sign", { jobId, fileName, kind, ...(sheetId ? { sheetId } : {}) }, true);
  const sj = s.json as { path: string; signedUrl: string };
  const put = await fetch(sj.signedUrl, { method: "PUT", headers: { "content-type": contentType }, body: typeof body === "string" ? body : new Uint8Array(body) });
  if (!put.ok) throw new Error(`upload ${fileName} failed ${put.status}`);
  return sj.path;
}
type Q = { item: string; unit: string; qty: number; source: string; by?: string; edited?: boolean; basis?: string | null; original?: unknown; calc?: Record<string, unknown> | null; confidence?: string | null; model?: string | null };
type Sheet = { id: string; sheetNumber: string | null; status: string; tradeRelevant: boolean; kind: string; revision: string; dueAt: string | null; ai: { status: string; startedAt: string | null; finishedAt: string | null; error: string | null; model: string | null; wallHeightFt: number | null } | null; quantities: Q[] };

async function main() {
  const { db } = await import("../src/lib/db/client");
  async function renderPage(file: string, pageIndex: number) {
    const doc = await loadPdfNode(resolve(SAMPLES, file));
    const page = await doc.getPage(pageIndex + 1);
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 2400 / vp1.width });
    const canvas = createCanvas(Math.round(vp.width), Math.round(vp.height));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport: vp }).promise;
    return Buffer.from(await canvas.encode("png"));
  }
  void sampleRender;
  /** An existing stored render of this sheet number and revision (from earlier sample runs), as PNG bytes. */
  async function sampleRender(sheetNumber: string, revision: string) {
    const { data } = await db().from("sheets").select("image_path").eq("sheet_number", sheetNumber).eq("revision", revision).not("image_path", "is", null).order("created_at", { ascending: false }).limit(1);
    const p = (data?.[0] as { image_path: string } | undefined)?.image_path;
    if (!p) throw new Error(`no stored render of ${sheetNumber} rev ${revision}`);
    const { data: blob } = await db().storage.from("renders").download(p);
    return Buffer.from(await blob!.arrayBuffer());
  }
  const BASE_PAGES = ["A1.0", "A1.1", "A1.2", "A4.2", "A8.0", "AI0.1", "AI1.0", "AI1.2"];
  const ADD4_PAGES: Record<string, number> = { "A4.2": 1, "AI0.1": 2, "AI1.0": 3, "AI1.2": 4 };
  async function render(jobId: string, s: Sheet, file = "drawings.pdf") {
    const pageIndex = file === "drawings.pdf" ? BASE_PAGES.indexOf(s.sheetNumber!) : ADD4_PAGES[s.sheetNumber!];
    if (pageIndex === undefined || pageIndex < 0) throw new Error(`no page for ${s.sheetNumber} in ${file}`);
    const png = await renderPage(file, pageIndex);
    const path = await upload(jobId, "render", `${s.sheetNumber}-r${s.revision}.png`, png, "image/png", s.id);
    return call("POST", `/api/sheets/${s.id}/render`, { imagePath: path, thumbPath: path });
  }
  async function watch(jobId: string, ids: string[], label: string, limitMs = 280_000) {
    const t0 = Date.now();
    const seen = new Map<string, string>();
    for (;;) {
      const j = (await call("GET", `/api/jobs/${jobId}`, undefined, true)).json.job as { sheets: Sheet[] };
      for (const s of j.sheets.filter((x) => ids.includes(x.id))) {
        const st = `${s.status}/${s.ai?.status ?? "-"}`;
        if (seen.get(s.id) !== st) {
          seen.set(s.id, st);
          console.log(`     +${((Date.now() - t0) / 1000).toFixed(0).padStart(3)} s  ${s.sheetNumber} rev ${s.revision}: ${st}${s.ai?.error ? ` (${s.ai.error})` : ""}`);
        }
      }
      const done = j.sheets.filter((x) => ids.includes(x.id)).every((x) => x.status === "review" || x.ai?.status === "failed");
      if (done || Date.now() - t0 > limitMs) {
        console.log(`     ${label}: settled after ${((Date.now() - t0) / 1000).toFixed(0)} s`);
        return j.sheets.filter((x) => ids.includes(x.id));
      }
      await sleep(4000);
    }
  }

  console.log("1. workspace, rate card, trial credit");
  await call("GET", "/start?fresh=1");
  const ws = (await call("GET", "/api/workspace")).json.workspace as { id: string; stripeCustomerId: string };
  console.log(`     workspace ${ws.id}`);
  const acc = await call("POST", "/api/quote/accept", {});
  check(acc.status === 200, "rate card accepted", acc.json);
  const { createCreditGrant } = await import("../src/lib/stripe/core");
  await createCreditGrant({ customerId: ws.stripeCustomerId, name: "Auto takeoff test: first 10 sheets free", category: "promotional", amountCents: 6000, metadata: { workspace_id: ws.id, kind: "trial", test: "auto-takeoff" }, idempotencyKey: `sl-auto-test-trial-${ws.id}` });

  console.log("2. Maine 3809 job and base set (sample path)");
  const job = (await call("POST", "/api/jobs", { name: "SMCC Health Science Center Renovations (Maine BGS 3809)", location: "South Portland, Maine", bidDueAt: "2026-12-18T19:00:00Z", rush: false })).json.job as { id: string };
  const pdfPath = "sample:maine-3809/drawings.pdf";
  const pages = await pdfToPageText(resolve(SAMPLES, "drawings.pdf"));
  const textPath = await upload(job.id, "pagetext", "drawings-pages.json", JSON.stringify(pages), "application/json");
  const base = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "base", path: pdfPath, fileName: "maine-bgs-3809-drawings.pdf", pages: pages.length, pagesTextPath: textPath });
  const relevant = ((base.json.sheets ?? []) as Sheet[]).filter((s) => s.tradeRelevant);
  console.log("     relevant:", relevant.map((s) => s.sheetNumber).join(", "));
  check(relevant.length >= 2, "at least two relevant sheets");
  // Renders of all but one before submit (the usual browser order); the last one after submit (late render path).
  for (const s of relevant.slice(0, -1)) await render(job.id, s);

  console.log("3. submit: Claude starts on every rendered sheet");
  const sub = await call("POST", `/api/jobs/${job.id}/submit`, {});
  check(sub.status === 200 && (sub.json.takeoffsStarted as number) === relevant.length - 1, `submit started ${sub.json.takeoffsStarted} automatic takeoffs`, sub.json);
  const subSheets = (sub.json.job as { sheets: Sheet[] }).sheets.filter((s) => relevant.some((r) => r.id === s.id));
  console.log("     right after submit:", subSheets.map((s) => `${s.sheetNumber}:${s.status}/${s.ai?.status}`).join(" "));
  const late = relevant[relevant.length - 1];
  const rr = await render(job.id, late);
  check(rr.json.takeoffStarted === true, `render registered after submit starts Claude on ${late.sheetNumber}`, rr.json.takeoffStarted);
  const again = await call("POST", `/api/jobs/${job.id}/submit`, {});
  check(again.json.code === "nothing_to_submit", "second submit sends nothing (no second run)");

  const settled = await watch(job.id, relevant.map((s) => s.id), "base sheets");
  for (const s of settled) {
    const d = (await call("GET", `/api/sheets/${s.id}`, undefined, true)).json as { sheet: Sheet };
    const qs = d.sheet?.quantities ?? [];
    const walls = qs.filter((q) => q.unit === "LF" && !q.calc?.derived && !/track/i.test(q.item)).reduce((n, q) => n + q.qty, 0);
    console.log(`     ${s.sheetNumber}: ${qs.length} lines, ${walls} LF walls, ${s.status}, ${s.ai?.model}, ${s.ai?.startedAt && s.ai?.finishedAt ? ((+new Date(s.ai.finishedAt) - +new Date(s.ai.startedAt)) / 1000).toFixed(1) : "?"} s, wall ${s.ai?.wallHeightFt} ft`);
  }
  check(settled.every((s) => s.status === "review"), "every base sheet is ready for review", settled.map((s) => `${s.sheetNumber}:${s.status}/${s.ai?.status}:${s.ai?.error}`));
  const { data: runs } = await db().from("sheets").select("sheet_number, ai_attempts").in("id", relevant.map((s) => s.id));
  check((runs ?? []).every((r: { ai_attempts: number }) => r.ai_attempts === 1), "each sheet revision ran exactly once", runs);
  const queue = await call("GET", "/api/desk/queue");
  const qs = (queue.json.sheets ?? []) as Sheet[];
  check(qs.filter((s) => s.status === "review").length === settled.filter((s) => s.status === "review").length, "desk queue shows them as ready for review");

  console.log("4. reviewer: edit one line, Approve and deliver");
  const target = settled.find((s) => s.sheetNumber === "A1.0" && s.status === "review") ?? settled.find((s) => s.status === "review") ?? settled[0];
  const detail = (await call("GET", `/api/sheets/${target.id}`)).json as { sheet: Sheet };
  const lines = detail.sheet.quantities;
  console.log(`     ${target.sheetNumber}: ${lines.length} Claude lines`);
  for (const q of lines.slice(0, 14)) console.log(`        ${q.unit.padEnd(6)} ${String(q.qty).padStart(8)}  ${q.item}  (${q.by}${q.calc?.derived ? ", derived" : ""})`);
  const customerBefore = ((await call("GET", `/api/jobs/${job.id}`, undefined, true)).json.job as { sheets: Sheet[] }).sheets.find((s) => s.id === target.id)!;
  check(customerBefore.quantities.length === 0, "customer does not see Claude's numbers before approval");
  const quantities = (lines.length ? lines : [{ item: "Typical partition", unit: "LF", qty: 10, source: "estimator", by: "reviewer" } as Q]).map((q, i) => {
    const meta: Record<string, unknown> = { by: q.by ?? "reviewer", basis: q.basis ?? null, confidence: q.confidence ?? null, model: q.model ?? null, ...(q.calc ?? {}) };
    if (i === 0 && q.by === "claude") {
      return { item: q.item, unit: q.unit, qty: q.qty + 1, source: "estimator", meta: { ...meta, edited: true, original: { item: q.item, unit: q.unit, qty: q.qty }, method: "taken off by Claude, changed by the reviewer" } };
    }
    return { item: q.item, unit: q.unit, qty: q.qty, source: q.by === "claude" ? "ai" : "estimator", meta: { ...meta, edited: false, original: null } };
  }).filter((q) => q.qty > 0);
  const del = await call("POST", `/api/sheets/${target.id}/deliver`, { quantities });
  const dl = del.json.delivery as { billed: boolean; priceCents: number; identifier: string; stripe: { status: string; error: string | null }[] };
  check(del.status === 200 && dl.billed && dl.stripe.every((x) => x.status === "sent"), `approved and delivered: ${dl?.identifier}, $${(dl?.priceCents ?? 0) / 100}, meter event sent`, dl);
  const after = ((await call("GET", `/api/jobs/${job.id}`, undefined, true)).json.job as { sheets: Sheet[] }).sheets.find((s) => s.id === target.id)!;
  const edited = after.quantities.find((q) => q.edited);
  check(after.status === "delivered" && after.quantities.length === quantities.length, "customer sees the delivered quantities");
  check(!!edited && !!edited.original && edited.by === "claude", "edited line keeps Claude's original value", edited);
  const { data: led } = await db().from("usage_events").select("meter, identifier, stripe_status").eq("workspace_id", ws.id);
  check((led ?? []).length === 1 && led![0].stripe_status === "sent", "ledger: one meter event, sent to Stripe", led);
  const billing = await call("GET", "/api/billing");
  console.log("     billing usage:", JSON.stringify((billing.json as { usage?: unknown }).usage));

  console.log("5. Addendum 3 (specs only), then Addendum 4: revised sheets get their own automatic takeoff");
  const add3 = await pdfToPageText(resolve(SAMPLES, "addendum-3.pdf"));
  const a3 = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "addendum", path: "sample:maine-3809/addendum-3.pdf", fileName: "maine-bgs-3809-addendum-3.pdf", pages: add3.length, pagesText: add3 });
  check(a3.status === 200 && ((a3.json.sheets ?? []) as Sheet[]).filter((s) => s.kind === "revised" && s.tradeRelevant).length === 0, "addendum 3 replaces no sheets", a3.json);
  const add4 = await pdfToPageText(resolve(SAMPLES, "addendum-4.pdf"));
  const a4 = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "addendum", path: "sample:maine-3809/addendum-4.pdf", fileName: "maine-bgs-3809-addendum-4.pdf", pages: add4.length, pagesText: add4 });
  const revised = ((a4.json.sheets ?? []) as Sheet[]).filter((s) => s.kind === "revised" && s.tradeRelevant);
  console.log("     revised:", revised.map((s) => `${s.sheetNumber} rev ${s.revision}`).join(", "));
  check(revised.length === 4, "addendum 4 replaces 4 sheets", revised.map((s) => s.sheetNumber));
  for (const s of revised) {
    await render(job.id, s, "addendum-4.pdf");
    await call("POST", `/api/sheets/${s.id}/change`, { boxes: [{ x: 100, y: 120, w: 300, h: 200 }], ratio: 0.012, width: 2400, height: 1600, visiblyChanged: true });
  }
  const sub2 = await call("POST", `/api/jobs/${job.id}/submit`, {});
  check(sub2.status === 200 && (sub2.json.takeoffsStarted as number) === revised.length, `addendum submit started ${sub2.json.takeoffsStarted} automatic takeoffs`, sub2.json);
  const settled2 = await watch(job.id, revised.map((s) => s.id), "revised sheets");
  check(settled2.every((s) => s.status === "review"), "revised sheets are ready for review", settled2.map((s) => `${s.sheetNumber}:${s.status}/${s.ai?.status}:${s.ai?.error}`));
  console.log(`\nworkspace kept: ${ws.id}, job ${BASE}/app/jobs/${job.id}`);
  console.log(failures ? `${failures} check(s) FAILED` : "all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
