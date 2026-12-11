// Render one page to PNG in Node. Run: npx tsx scripts/pdf-explore-render.ts <pdf> <page1based> <width> <out.png>
import { readFileSync, writeFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
async function main() {
  const [file, pageNo, width, out] = process.argv.slice(2);
  const t0 = Date.now();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0 }).promise;
  const page = await doc.getPage(Number(pageNo));
  const vp1 = page.getViewport({ scale: 1 });
  const scale = Number(width) / vp1.width;
  const vp = page.getViewport({ scale });
  const canvas = createCanvas(Math.round(vp.width), Math.round(vp.height));
  const t1 = Date.now();
  await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport: vp }).promise;
  const t2 = Date.now();
  const png = await canvas.encode("png");
  writeFileSync(out, png);
  console.log(`rendered ${file} p${pageNo} ${canvas.width}x${canvas.height} load=${t1 - t0}ms render=${t2 - t1}ms encode=${Date.now() - t2}ms size=${(png.length / 1024).toFixed(0)}KB`);
}
main().catch((e) => { console.error("ERR", e); process.exit(1); });
