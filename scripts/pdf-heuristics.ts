// Prints the heuristic sheet index (no AI) for one or more PDFs.
// Run: npx tsx scripts/pdf-heuristics.ts public/samples/maine-3843/drawings.pdf [--verbose]
import { analyzeSet, toSheetIndexEntry } from "../src/lib/pdf/titleblock";
import { extractPagesTextNode, loadPdfNode } from "./pdf-node";

async function main() {
  const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const verbose = process.argv.includes("--verbose");
  for (const file of files) {
    const doc = await loadPdfNode(file);
    const pages = await extractPagesTextNode(doc);
    const t0 = Date.now();
    const analyses = analyzeSet(pages);
    console.log(`\n${file}: ${pages.length} pages, heuristics ${Date.now() - t0} ms`);
    for (const a of analyses) {
      const e = toSheetIndexEntry(a);
      console.log(
        `p${a.pageIndex} ${a.widthIn}x${a.heightIn}in ${e.isNarrative ? `NARR(${a.narrativeKind})` : (e.sheetNumber ?? "??").padEnd(6)} ` +
          `| ${e.title ?? "-"} | rev ${e.revision} ${e.revisionDate ?? ""} | ${e.scaleText ?? "-"} | ${e.discipline} | ${e.tradeRelevant ? "RELEVANT" : "no"} | conf ${a.confidence}` +
          (verbose ? `\n     tb=${a.titleBlock.layout} ${JSON.stringify(a.titleBlock.region)} sn=${a.sheetNumber?.confidence}/${a.sheetNumber?.score.toFixed(1)} rows=${JSON.stringify(a.revision.rows)} views=${JSON.stringify(a.scales.views.map((v) => `${v.viewTag ?? ""} ${v.viewTitle}: ${v.scale}`))} reason=${e.relevanceReason}` : ""),
      );
    }
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
