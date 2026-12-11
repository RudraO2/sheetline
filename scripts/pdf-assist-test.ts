// Prints takeoff facts and no-AI suggestions for pages of a PDF. Run: npx tsx scripts/pdf-assist-test.ts <pdf> <pageIndex> [...]
import { extractTakeoffFacts, heuristicSuggestions, factsDigest } from "../src/lib/takeoff/assist";
import { heuristicSheetIndex } from "../src/lib/pdf/titleblock";
import { extractPagesTextNode, loadPdfNode } from "./pdf-node";

async function main() {
  const [file, ...idx] = process.argv.slice(2);
  const pages = await extractPagesTextNode(await loadPdfNode(file));
  const index = heuristicSheetIndex(pages);
  for (const i of idx.map(Number)) {
    const t0 = Date.now();
    const facts = extractTakeoffFacts(pages[i]);
    const sugg = heuristicSuggestions(facts, index[i]);
    console.log(`\n== p${i} ${index[i].sheetNumber} ${index[i].title} (${Date.now() - t0} ms)`);
    console.log(factsDigest(facts));
    console.log("-- suggestions");
    for (const s of sugg) console.log(`  [${s.confidence}] ${s.item} | ${s.unit} ${s.qty ?? "-"} | ${s.basis}`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
