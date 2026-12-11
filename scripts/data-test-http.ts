// Data: HTTP test of the core API through the running dev server (real Stripe sandbox calls, real Supabase).
// Creates one demo workspace via /start, runs the job flow, then deletes the workspace rows and uploads.
// Run (dev server on :3000): npx tsx --conditions=react-server scripts/data-test-http.ts [baseUrl]
import { config } from "dotenv";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pdfToPageText } from "./data-pagetext";

config({ path: resolve(process.cwd(), ".env.local"), quiet: true });
const BASE = process.argv[2] || "http://localhost:3000";

let failures = 0;
const check = (cond: unknown, msg: string, extra?: unknown) => {
  if (cond) console.log(`  ok   ${msg}`);
  else {
    failures++;
    console.log(`  FAIL ${msg}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 700));
  }
};

let cookie = "";
async function call(method: string, path: string, body?: unknown) {
  const t0 = Date.now();
  const res = await fetch(BASE + path, {
    method,
    redirect: "manual",
    headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie?.startsWith("sl_session=")) cookie = setCookie.split(";")[0];
  const text = await res.text();
  let json: Record<string, unknown> & { ok?: boolean; error?: string; code?: string } = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* redirects have no JSON */
  }
  console.log(`     ${method} ${path} -> ${res.status} (${Date.now() - t0} ms)${json.ok === false ? ` ${json.code}: ${json.error}` : ""}`);
  return { status: res.status, json, headers: res.headers };
}

async function main() {
  const { db } = await import("../src/lib/db/client");
  let wsId: string | null = null;
  try {
    console.log("1. /start");
    const prefetch = await fetch(BASE + "/start", { redirect: "manual", headers: { "next-router-prefetch": "1" } });
    check(prefetch.status === 204 && !prefetch.headers.get("set-cookie"), "prefetch of /start creates nothing");
    const s1 = await call("GET", "/start");
    const loc = s1.headers.get("location") ?? "";
    check(s1.status === 303 && loc.includes("/app/onboarding") && cookie.startsWith("sl_session="), "new visitor -> /app/onboarding with session cookie", loc);
    const s2 = await call("GET", "/start");
    const loc2 = s2.headers.get("location") ?? "";
    check(s2.status === 303 && (loc2.endsWith("/app") || loc2.includes("/app/onboarding")), "returning visitor keeps the workspace", loc2);

    const w = await call("GET", "/api/workspace");
    const ws = w.json.workspace as { id: string; stripeCustomerId: string | null; stripeTestClockId: string | null; quote: { id: string | null }; email: string };
    wsId = ws?.id ?? null;
    check(w.status === 200 && !!ws?.id && ws.email.endsWith(".example"), "GET /api/workspace", w.json);
    console.log(`     stripe: customer ${ws?.stripeCustomerId ? "yes" : "no"}, clock ${ws?.stripeTestClockId ? "yes" : "no"}, quote ${ws?.quote?.id ? "yes" : "no"}, setupError: ${w.json.setupError ?? "none"}, clockNow ${w.json.clockNow}`);
    const bad = await call("PATCH", "/api/workspace", { address: { line1: "1 MG Road", city: "Gurugram", postal_code: "122002", country: "in" } });
    check(bad.status === 400 && bad.json.code === "india_not_supported", "PATCH rejects an India address");
    const inv = await call("PATCH", "/api/workspace", { email: "not-an-email" });
    check(inv.status === 400 && inv.json.code === "invalid", "PATCH validates email");
    const okp = await call("PATCH", "/api/workspace", { contactName: "Estimating desk" });
    check(okp.status === 200, "PATCH contact name", okp.json);

    console.log("2. job, uploads, sets");
    const j = await call("POST", "/api/jobs", { name: "HTTP TEST Wellness Center", location: "Augusta, ME", bidDueAt: "2026-12-18T19:00:00Z", rush: true });
    const job = j.json.job as { id: string; status: string };
    check(j.status === 201 && job?.status === "draft", "POST /api/jobs", j.json);
    const nf = await call("GET", "/api/jobs/00000000-0000-4000-8000-000000000000");
    check(nf.status === 404, "unknown job is 404");
    const badId = await call("GET", "/api/jobs/not-a-uuid");
    check(badId.status === 404, "bad id is 404");

    const drawings = await pdfToPageText(resolve(process.cwd(), "public/samples/maine-3843/drawings.pdf"));
    const signText = await call("POST", "/api/uploads/sign", { jobId: job.id, fileName: "drawings-pages.json", kind: "pagetext" });
    const st = signText.json as { bucket: string; path: string; signedUrl: string; token: string };
    check(signText.status === 200 && st.bucket === "plans" && st.path.startsWith(`${wsId}/${job.id}/text/`), "sign pagetext upload", st);
    const put = await fetch(st.signedUrl, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(drawings) });
    check(put.ok, "PUT page text JSON to the signed URL", put.status);
    const base = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "base", path: "sample:maine-3843/drawings.pdf", fileName: "drawings.pdf", pages: drawings.length, pagesTextPath: st.path });
    const baseSheets = (base.json.sheets ?? []) as { id: string; sheetNumber: string; status: string; tradeRelevant: boolean }[];
    check(base.status === 201 && baseSheets.length === 6, "base set registered from pagesTextPath", base.json);

    const signPdf = await call("POST", "/api/uploads/sign", { jobId: job.id, fileName: "Addendum 3 (specs).pdf", kind: "plan" });
    const sp = signPdf.json as { path: string; signedUrl: string };
    const pdfBytes = readFileSync(resolve(process.cwd(), "public/samples/maine-3843/addendum-3.pdf"));
    const putPdf = await fetch(sp.signedUrl, { method: "PUT", headers: { "content-type": "application/pdf" }, body: pdfBytes });
    check(putPdf.ok && sp.path.endsWith("Addendum-3-specs-.pdf"), "PUT a PDF to the signed URL (safe file name)", sp.path);
    const add3 = await pdfToPageText(resolve(process.cwd(), "public/samples/maine-3843/addendum-3.pdf"));
    const a3 = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "addendum", path: sp.path, fileName: "addendum-3.pdf", pages: add3.length, pagesText: add3 });
    const a3set = a3.json.set as { fileUrl: string | null; narrative: { specOnly: boolean } | null };
    check(a3.status === 201 && a3set?.narrative?.specOnly === true && !!a3set.fileUrl?.includes("/storage/v1/object/sign/plans/"), "spec-only addendum registered with a signed file URL", a3.json.set);
    const foreign = await call("POST", `/api/jobs/${job.id}/sets`, { kind: "addendum", path: "someone/else/file.pdf", fileName: "x.pdf", pages: 1, pagesText: [] });
    check(foreign.status === 403, "foreign storage path rejected");

    console.log("3. submit");
    const detail = await call("GET", `/api/jobs/${job.id}`);
    const d = detail.json.job as { billLines: { label: string; cents: number; status: string }[]; estimateCents: number; sets: unknown[] };
    check(detail.status === 200 && d.sets.length === 2 && d.billLines.some((l) => l.label === "Addendum 3: specifications only"), "GET job detail with bill lines", d?.billLines);
    const s409 = await call("POST", `/api/jobs/${job.id}/submit`, {});
    check(s409.status === 409 && (s409.json.code === "quote_not_accepted" || s409.json.code === "billing_not_set_up"), "submit blocked before the rate card is accepted");
    await db().from("workspaces").update({ stripe_subscription_id: "sub_http_test_fake" }).eq("id", wsId!);
    const s402 = await call("POST", `/api/jobs/${job.id}/submit`, {});
    check(s402.status === 402 && typeof s402.json.needCents === "number" && typeof s402.json.haveCents === "number", "prepaid with no credits -> 402 needCents/haveCents", s402.json);
    await db().from("workspaces").update({ tier: "trusted" }).eq("id", wsId!);
    const sub = await call("POST", `/api/jobs/${job.id}/submit`, {});
    check(sub.status === 200 && (sub.json.queuedSheets as number) > 0, "trusted tier submit", { q: sub.json.queuedSheets, est: sub.json.estimateCents, due: sub.json.dueAt, now: sub.json.clockNow });

    console.log("4. desk");
    const q = await call("GET", "/api/desk/queue");
    const qs = (q.json.sheets ?? []) as { id: string; sheetNumber: string; rush: boolean; jobName: string }[];
    check(q.status === 200 && q.json.scope === "mine" && qs.length === (sub.json.queuedSheets as number) && qs.every((s) => s.rush), "desk queue (mine) shows the rush sheets", q.json);
    const first = qs[0];
    const st1 = await call("POST", `/api/sheets/${first.id}/start`);
    check(st1.status === 200, "start sheet");
    const dd = await call("GET", `/api/sheets/${first.id}`);
    check(dd.status === 200 && (dd.json.page as { width: number })?.width === 3024, "desk sheet detail", Object.keys(dd.json));
    const del = await call("POST", `/api/sheets/${first.id}/deliver`, { quantities: [{ item: "Partition type A", unit: "LF", qty: 120.5, source: "estimator" }] });
    const dl = del.json.delivery as { billed: boolean; priceCents: number; rush: { priceCents: number } | null; stripe: { status: string; error: string | null }[]; late: boolean };
    check(del.status === 200 && dl?.billed && dl.priceCents === 600 && dl.rush?.priceCents === 200 && !dl.late, "deliver: $6 + $2 rush", dl);
    console.log("     stripe meter events:", JSON.stringify(dl?.stripe));
    const again = await call("POST", `/api/sheets/${first.id}/deliver`, {});
    check(again.status === 200 && (again.json.delivery as { alreadyDelivered: boolean }).alreadyDelivered, "deliver again is idempotent");

    console.log("5. expire + late delivery");
    const ex = await call("POST", `/api/jobs/${job.id}/expire`);
    check(ex.status === 200 && (ex.json.expiredSheets as number) >= 1, "expire", { n: ex.json.expiredSheets, due: ex.json.dueAt });
    if (qs[1]) {
      const late = await call("POST", `/api/sheets/${qs[1].id}/deliver`, { quantities: [{ item: "Ceiling GWB", unit: "SF", qty: 300, source: "estimator" }] });
      const ld = late.json.delivery as { late: boolean; credit: { amountCents: number; items: { status: string; error: string | null }[] } | null };
      check(late.status === 200 && ld.late && ld.credit?.amountCents === 800, "late delivery credits $6 + $2 rush", ld);
      console.log("     late credit items:", JSON.stringify(ld?.credit?.items));
    }

    console.log("6. render upload");
    const sr = await call("POST", "/api/uploads/sign", { jobId: job.id, fileName: "AE101.png", kind: "render", sheetId: first.id });
    const srj = sr.json as { bucket: string; path: string; signedUrl: string };
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const putPng = await fetch(srj.signedUrl, { method: "PUT", headers: { "content-type": "image/png" }, body: png });
    check(srj.bucket === "renders" && putPng.ok, "PUT render PNG");
    const rr = await call("POST", `/api/sheets/${first.id}/render`, { imagePath: srj.path });
    const img = (rr.json.sheet as { imageUrl: string | null })?.imageUrl;
    check(rr.status === 200 && !!img, "render registered");
    if (img) check((await fetch(img)).ok, "signed image URL loads");

    const list = await call("GET", "/api/jobs");
    check(list.status === 200 && (list.json.jobs as unknown[]).length === 1, "GET /api/jobs");
    const fin = await call("GET", `/api/jobs/${job.id}`);
    for (const l of (fin.json.job as { billLines: { label: string; cents: number; status: string }[] }).billLines) console.log(`        [${l.status}] ${l.label} ${l.cents}`);
  } finally {
    if (wsId) {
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
      console.log(`cleanup: deleted workspace ${wsId.slice(0, 8)} and its uploads (the Stripe sandbox customer stays)`);
    }
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
