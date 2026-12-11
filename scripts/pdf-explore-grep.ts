// Grep text lines of a PDF. Run: npx tsx scripts/pdf-explore-grep.ts <pdf> <regex>
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
async function main() {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(process.argv[2])), verbosity: 0 }).promise;
  const re = new RegExp(process.argv[3], "i");
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const rows = (tc.items as unknown as { str: string; transform: number[]; width: number }[]).filter((it) => "str" in it && it.str.trim()).map((it) => {
      const m = pdfjs.Util.transform(vp.transform, it.transform);
      return { y: m[5], x: m[4], s: it.str };
    }).sort((a, b) => a.y - b.y || a.x - b.x);
    const lines: { y: number; x: number; t: string }[] = [];
    let cur: typeof rows = [];
    const flush = () => { if (cur.length) lines.push({ y: cur[0].y, x: cur[0].x, t: cur.map((c) => c.s).join(" ") }); cur = []; };
    for (const r of rows) { if (cur.length && Math.abs(r.y - cur[0].y) > 3) flush(); cur.push(r); }
    flush();
    for (const l of lines) if (re.test(l.t)) console.log(`p${i} [${(l.x / vp.width).toFixed(2)},${(l.y / vp.height).toFixed(2)}] ${l.t.slice(0, 220)}`);
  }
}
main();
