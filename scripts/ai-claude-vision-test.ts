// Runs Claude vision takeoff on one rendered Maine 3843 sheet. Usage: npx tsx --conditions=react-server scripts/ai-claude-vision-test.ts <png>
import { config } from "dotenv";
import { readFileSync, statSync } from "node:fs";
config({ path: ".env.local", quiet: true });

async function main() {
  const { claudeVisionTakeoff } = await import("../src/lib/ai/claude");
  const file = process.argv[2];
  console.log("image bytes:", statSync(file).size);
  const t = Date.now();
  const r = await claudeVisionTakeoff({
    pngBase64: readFileSync(file).toString("base64"),
    sheet: { sheetNumber: "AE101", title: "FIRST FLOOR PLAN & DETAILS", discipline: "architectural", scaleText: '1/8" = 1\'-0"' },
    textFacts: [{ item: "Paint HM doors (door schedule)", unit: "EA", qty: 4, basis: "Door schedule: 4 of 6 doors painted", confidence: "high" }],
  });
  console.log(`model ${r.model}, ${((Date.now() - t) / 1000).toFixed(1)} s`);
  for (const s of r.suggestions) console.log(`- ${s.item}: ${s.qty ?? "measure"} ${s.unit} [${s.confidence}] ${s.basis}`);
  for (const n of r.notes) console.log("note:", n);
}
main().catch((e) => { console.error("FAILED:", e instanceof Error ? e.message : e); process.exit(1); });
