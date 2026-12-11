import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
(async () => {
  const { SignJWT } = await import("jose");
  const tok = await new SignJWT({ ws: process.argv[2] }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET || "dev-only-secret-change-me"));
  const cookie = `sl_session=${tok}`;
  const paths = (process.argv[3] ?? "/api/billing,/api/billing,/api/demo/clock,/api/workspace,/api/billing").split(",");
  for (const p of paths) {
    const t0 = Date.now();
    const r = await fetch("http://localhost:3000" + p, { headers: { cookie } });
    const j = await r.json().catch(() => ({}));
    console.log(p.padEnd(22), r.status, String(Date.now() - t0).padStart(6), "ms", j.pending ? `pending=${JSON.stringify(j.pending)}` : "", j.warnings?.length ? `warnings=${JSON.stringify(j.warnings).slice(0, 200)}` : "", j.error ? `error=${j.error}` : "");
  }
})();
