// One tiny structured-JSON call to check the Gemini key, model names and config (1 request, never cached).
// Run: npx tsx --conditions=react-server scripts/ai-smoke.ts
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
import { z } from "zod";
import { generateJson, text } from "../src/lib/ai/gemini";

async function main() {
  delete process.env.AI_CACHE_DIR;
  const r = await generateJson({
    label: "smoke",
    system: "Answer in JSON.",
    parts: [text("Sheet AE101 is titled FIRST FLOOR PLAN. Return its prefix letters and whether it is architectural.")],
    schema: {
      type: "object",
      properties: { prefix: { type: "string" }, architectural: { type: "boolean" } },
      required: ["prefix", "architectural"],
    },
    parse: (raw) => z.object({ prefix: z.string(), architectural: z.boolean() }).parse(raw),
    timeoutMs: 20_000,
  });
  console.log(JSON.stringify(r));
}
main().catch((e) => {
  console.error("ERR", e?.kind ?? "", e?.message ?? e);
  process.exit(1);
});
