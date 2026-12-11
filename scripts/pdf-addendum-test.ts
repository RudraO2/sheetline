// Runs the heuristic addendum parser (no AI). Run: npx tsx scripts/pdf-addendum-test.ts <addendum.pdf> [...]
import { heuristicSheetIndex } from "../src/lib/pdf/titleblock";
import { parseAddendumHeuristic } from "../src/lib/pdf/addendum";
import { extractPagesTextNode, loadPdfNode } from "./pdf-node";

async function main() {
  for (const file of process.argv.slice(2)) {
    const pages = await extractPagesTextNode(await loadPdfNode(file));
    const index = heuristicSheetIndex(pages);
    const r = parseAddendumHeuristic(pages, index);
    const { items, ...rest } = r;
    console.log(`\n== ${file}`);
    console.log(JSON.stringify(rest, null, 2));
    console.log("items:", items.map((i) => `[${i.section}] ${i.number}. ${i.main} ${i.subs.length ? "{" + i.subs.join(" | ") + "}" : ""}`).join("\n  "));
  }
}
main();
