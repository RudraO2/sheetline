// Prints first and last text lines of each page (classify narrative/spec pages). Run: npx tsx scripts/pdf-explore-heads.ts <pdf>
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
async function main() {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(process.argv[2])), verbosity: 0 }).promise;
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const rows = (tc.items as unknown as { str: string; transform: number[]; width: number }[]).filter((it) => "str" in it && it.str.trim()).map((it) => {
      const m = pdfjs.Util.transform(vp.transform, it.transform);
      return { y: m[5], x: m[4], s: it.str };
    }).sort((a, b) => a.y - b.y || a.x - b.x);
    const lines: string[] = [];
    let cur: typeof rows = [];
    for (const r of rows) {
      if (cur.length && Math.abs(r.y - cur[0].y) > 3) { lines.push(cur.map((c) => c.s).join(" ")); cur = []; }
      cur.push(r);
    }
    if (cur.length) lines.push(cur.map((c) => c.s).join(" "));
    console.log(`p${i} ${vp.width}x${vp.height}: ${lines.slice(0, 3).join(" | ").slice(0, 200)}  ...  ${lines.slice(-2).join(" | ").slice(0, 120)}`);
  }
}
main();
