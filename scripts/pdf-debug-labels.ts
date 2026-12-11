// Debug: prints title block labels found on one page. Run: npx tsx scripts/pdf-debug-labels.ts <pdf> <pageIndex>
import { detectTitleBlock } from "../src/lib/pdf/titleblock";
import { fracCenter } from "../src/lib/pdf/lines";
import { extractPagesTextNode, loadPdfNode } from "./pdf-node";
async function main() {
  const doc = await loadPdfNode(process.argv[2]);
  const pages = await extractPagesTextNode(doc);
  const p = pages[Number(process.argv[3])];
  const tb = detectTitleBlock(p);
  console.log(tb.layout, tb.region, tb.strip);
  for (const l of tb.labels) { const c = fracCenter(l.item, p); console.log(l.kind, JSON.stringify(l.item.str), c.fx.toFixed(3), c.fy.toFixed(3)); }
}
main();
