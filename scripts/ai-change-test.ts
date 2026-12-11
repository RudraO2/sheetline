// Times one change-summary call on a stored crop pair. Run:
// npx tsx --conditions=react-server scripts/ai-change-test.ts <old.png> <new.png> [minimal|low] [timeoutMs] [model]
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
import { readFileSync } from "node:fs";
import { generateJson, png, text } from "../src/lib/ai/gemini";
import * as P from "../src/lib/ai/prompts";

async function main() {
  const [oldF, newF, thinking = "minimal", timeout = "45000", model] = process.argv.slice(2);
  delete process.env.AI_CACHE_DIR;
  if (model) process.env.GEMINI_MODEL = model;
  const t0 = Date.now();
  const r = await generateJson({
    label: "change-test",
    system: P.CHANGE_SYSTEM,
    parts: [text("Sheet AE101 (FIRST FLOOR PLAN & DETAILS). The pixel comparison found 14 changed areas."), text("OLD version:"), png(readFileSync(oldF).toString("base64")), text("NEW version:"), png(readFileSync(newF).toString("base64"))],
    schema: P.CHANGE_SCHEMA,
    parse: P.parseChange,
    timeoutMs: Number(timeout),
    deadline: Date.now() + Number(timeout) + 1000,
    maxOutputTokens: 2048,
    thinking: thinking as "minimal" | "low",
  });
  console.log(Date.now() - t0, "ms", r.model, JSON.stringify(r.data));
}
main().catch((e) => { console.error("ERR", e?.message ?? e); process.exit(1); });
