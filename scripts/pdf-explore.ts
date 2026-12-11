// Engine exploration: page sizes, text layer stats, title block text.
// Run: npx tsx scripts/pdf-explore.ts <pdf> [--dump] [--page N] [--region x0,y0,x1,y1 (fractions, origin top-left)]
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

function arg(name: string) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const file = process.argv[2];
  const dump = process.argv.includes("--dump");
  const onlyPage = arg("--page") ? Number(arg("--page")) : null;
  const region = (arg("--region") ?? "0.78,0,1,1").split(",").map(Number);
  const data = new Uint8Array(readFileSync(file));
  const doc = await pdfjs.getDocument({ data, verbosity: 0 }).promise;
  console.log(file, "pages:", doc.numPages);
  for (let i = 1; i <= doc.numPages; i++) {
    if (onlyPage && i !== onlyPage) continue;
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items = (tc.items as unknown as { str: string; transform: number[]; width: number }[]).filter((it) => "str" in it && it.str.trim());
    console.log(`p${i}: ${vp.width.toFixed(0)}x${vp.height.toFixed(0)} items=${items.length}`);
    if (!dump) continue;
    const rows = items.map((it) => {
      const m = pdfjs.Util.transform(vp.transform, it.transform);
      const fx = m[4] / vp.width, fy = m[5] / vp.height; // top-left origin fractions
      const fs = Math.hypot(m[2], m[3]);
      const vertical = Math.abs(m[1]) > Math.abs(m[0]);
      return { fx, fy, fs, vertical, str: it.str, w: it.width };
    }).filter((r) => r.fx >= region[0] && r.fx <= region[2] && r.fy >= region[1] && r.fy <= region[3]);
    rows.sort((a, b) => a.fy - b.fy || a.fx - b.fx);
    for (const r of rows) console.log(`  [${r.fx.toFixed(3)},${r.fy.toFixed(3)} fs${r.fs.toFixed(1)}${r.vertical ? " V" : ""}] ${JSON.stringify(r.str)}`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
