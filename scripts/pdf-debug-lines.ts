// Debug: prints grouped text lines of one page. Run: npx tsx scripts/pdf-debug-lines.ts <pdf> <pageIndex> [maxGap] [filterRegex]
import { pageLines } from "../src/lib/pdf/lines";
import { extractPagesTextNode, loadPdfNode } from "./pdf-node";
async function main() {
  const pages = await extractPagesTextNode(await loadPdfNode(process.argv[2]));
  const p = pages[Number(process.argv[3])];
  const re = process.argv[5] ? new RegExp(process.argv[5], "i") : null;
  for (const l of pageLines(p, { maxGap: Number(process.argv[4] ?? 7) })) {
    if (re && !re.test(l.text)) continue;
    console.log(`[${(l.x / p.width).toFixed(3)},${(1 - (l.y + l.h) / p.height).toFixed(3)} s${l.size.toFixed(1)}${l.vertical ? " V" : ""}] ${l.text}`);
  }
}
main();
