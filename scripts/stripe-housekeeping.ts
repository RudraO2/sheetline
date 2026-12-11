// Sandbox housekeeping before a demo: test clocks, the workspaces that use them, and leftovers from scripts.
//
//   npx tsx --conditions=react-server scripts/stripe-housekeeping.ts            report only
//   npx tsx --conditions=react-server scripts/stripe-housekeeping.ts --delete   delete clocks no workspace uses (older than 15 min)
//
// Deleting a test clock deletes its customer and subscription. Clocks that a workspace points at are never touched.
// Prints ids, names and counts only.
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });

async function main() {
  const { stripe } = await import("../src/lib/stripe/client");
  const { db } = await import("../src/lib/db/client");
  const { cleanupStaleClocks } = await import("../src/lib/stripe/housekeeping");
  const del = process.argv.includes("--delete");

  const { data: wsRows, error } = await db().from("workspaces").select("id, company_name, stripe_test_clock_id, last_seen_at, created_at");
  if (error) throw new Error(error.message);
  const byClock = new Map<string, { id: string; last_seen_at: string | null }>();
  for (const w of (wsRows ?? []) as { id: string; stripe_test_clock_id: string | null; last_seen_at: string | null }[]) {
    if (w.stripe_test_clock_id) byClock.set(w.stripe_test_clock_id, w);
  }
  let total = 0;
  let unused = 0;
  const now = Math.floor(Date.now() / 1000);
  for await (const c of stripe().testHelpers.testClocks.list({ limit: 100 })) {
    total++;
    const ws = byClock.get(c.id);
    if (!ws) unused++;
    const ahead = Math.round((c.frozen_time - now) / 86400);
    console.log(
      `${c.id} ${c.status.padEnd(9)} clock ${new Date(c.frozen_time * 1000).toISOString().slice(0, 16)} (${ahead >= 0 ? "+" : ""}${ahead} d) ${ws ? `workspace ${ws.id.slice(0, 8)} seen ${ws.last_seen_at?.slice(0, 16) ?? "never"}` : "unused"}  ${c.name ?? ""}`,
    );
  }
  console.log(`\n${total} test clocks, ${unused} not used by any workspace, ${(wsRows ?? []).length} workspaces.`);
  if (del) {
    const removed = await cleanupStaleClocks(100);
    console.log(`deleted ${removed} unused clocks`);
  } else if (unused) {
    console.log("Run with --delete to remove the unused ones.");
  }
}

main().catch((err) => {
  console.error("stripe-housekeeping failed:", (err as Error).message);
  process.exit(1);
});
