// Lists Gemini models available to GEMINI_API_KEY (one models.list call). Never prints the key.
import { config } from "dotenv";
config({ path: ".env.local" });
import { GoogleGenAI } from "@google/genai";

async function main() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY missing in .env.local");
  const ai = new GoogleGenAI({ apiKey: key });
  const pager = await ai.models.list({ config: { pageSize: 200 } });
  const names: string[] = [];
  for await (const m of pager) {
    if ((m.supportedActions ?? []).includes("generateContent") && /gemini/i.test(m.name ?? "")) names.push(`${m.name} in=${m.inputTokenLimit} out=${m.outputTokenLimit} thinking=${(m as { thinking?: boolean }).thinking ?? "?"}`);
  }
  console.log(names.join("\n"));
}
main().catch((e) => { console.error("ERR", e?.status ?? "", String(e?.message ?? e).slice(0, 300)); process.exit(1); });
