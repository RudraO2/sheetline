// Runs Claude's automatic takeoff on one stored sheet (read-only: prints the lines, saves nothing).
// Usage: npx tsx --conditions=react-server scripts/ai-auto-takeoff-test.ts [sheetNumber=AE101]
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });

async function main() {
  const { db } = await import("../src/lib/db/client");
  const { claudeAutoTakeoff } = await import("../src/lib/ai/claude");
  const { extractTakeoffFacts, factsDigest, heuristicSuggestions } = await import("../src/lib/takeoff/assist");
  const { buildAutoLines } = await import("../src/lib/takeoff/auto");
  const num = process.argv[2] ?? "AE101";
  const { data } = await db()
    .from("sheets")
    .select("id, sheet_number, title, discipline, scale_text, image_path, page_text")
    .eq("sheet_number", num)
    .not("image_path", "is", null)
    .order("created_at", { ascending: false })
    .limit(1);
  const s = data?.[0] as { id: string; sheet_number: string; title: string; discipline: string; scale_text: string | null; image_path: string; page_text: never } | undefined;
  if (!s) throw new Error(`no stored render for ${num}`);
  const { data: img } = await db().storage.from("renders").download(s.image_path);
  const buf = Buffer.from(await img!.arrayBuffer());
  const sheet = { sheetNumber: s.sheet_number, title: s.title, discipline: s.discipline as "architectural", scaleText: s.scale_text };
  const facts = s.page_text ? extractTakeoffFacts(s.page_text) : null;
  console.log(`sheet ${s.sheet_number} (${s.id}), image ${(buf.length / 1e6).toFixed(2)} MB`);
  const t = Date.now();
  const r = await claudeAutoTakeoff({ pngBase64: buf.toString("base64"), sheet, textFacts: facts ? heuristicSuggestions(facts, sheet) : [], factsDigest: facts ? factsDigest(facts, 5000) : "" });
  console.log(`model ${r.model}, ${((Date.now() - t) / 1000).toFixed(1)} s, wall height ${r.wallHeightFt} (${r.wallHeightBasis})`);
  const b = buildAutoLines({ ...r, model: r.model });
  for (const l of b.lines) console.log(`${l.unit.padEnd(6)} ${String(l.qty).padStart(8)}  ${l.item}  [${l.meta.basis.slice(0, 110)}]`);
  for (const n of r.notes) console.log("note:", n);
}
main().catch((e) => {
  console.error("FAILED:", e instanceof Error ? e.message : e);
  process.exit(1);
});
