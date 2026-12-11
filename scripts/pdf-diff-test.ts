// Diffs one sheet between two PDFs and writes an overlay PNG. Run:
// npx tsx scripts/pdf-diff-test.ts <old.pdf> <oldPageIndex> <new.pdf> <newPageIndex> <out.png> [width]
import { writeFileSync } from "node:fs";
import { PNG } from "pngjs";
import { diffRgba, type Rgba } from "../src/lib/pdf/diff-core";
import { analyzePage } from "../src/lib/pdf/titleblock";
import { extractPagesTextNode, loadPdfNode, renderPageRgbaNode } from "./pdf-node";

async function main() {
  const [oldPdf, oi, newPdf, ni, out, wArg] = process.argv.slice(2);
  const width = Number(wArg ?? 2400);
  const od = await loadPdfNode(oldPdf);
  const nd = await loadPdfNode(newPdf);
  const o = await renderPageRgbaNode(od, Number(oi), width);
  const n = await renderPageRgbaNode(nd, Number(ni), width);
  const npages = await extractPagesTextNode(nd);
  const tb = analyzePage(npages[Number(ni)]).titleBlock.region;
  const t0 = Date.now();
  const r = diffRgba(o as Rgba, n as Rgba, { titleBlock: tb });
  console.log(`diff ${Date.now() - t0} ms, ratio=${r.ratio} drawingRatio=${r.drawingRatio} visiblyChanged=${r.visiblyChanged} shift=${JSON.stringify(r.shift)} boxes=${r.boxes.length} changedPx=${r.changedPixels}`);
  for (const b of r.boxes.slice(0, 40)) console.log(`  ${b.region.padEnd(10)} ${b.kind.padEnd(7)} px=${String(b.pixels).padStart(6)} x=${b.x} y=${b.y} w=${b.w} h=${b.h}`);
  // Overlay: new render faded, boxes in red (drawing), blue (title block), gray (margin).
  const png = new PNG({ width: n.width, height: n.height });
  for (let i = 0; i < n.data.length; i += 4) {
    png.data[i] = 255 - (255 - n.data[i]) * 0.6;
    png.data[i + 1] = 255 - (255 - n.data[i + 1]) * 0.6;
    png.data[i + 2] = 255 - (255 - n.data[i + 2]) * 0.6;
    png.data[i + 3] = 255;
  }
  const color = { drawing: [230, 30, 30], titleblock: [30, 90, 230], margin: [120, 120, 120] } as const;
  for (const b of r.boxes) {
    const c = color[b.region];
    for (let t = 0; t < 3; t++) {
      for (let x = b.x; x < b.x + b.w; x++) for (const y of [b.y + t, b.y + b.h - 1 - t]) { const i = (y * n.width + x) * 4; png.data[i] = c[0]; png.data[i + 1] = c[1]; png.data[i + 2] = c[2]; }
      for (let y = b.y; y < b.y + b.h; y++) for (const x of [b.x + t, b.x + b.w - 1 - t]) { const i = (y * n.width + x) * 4; png.data[i] = c[0]; png.data[i + 1] = c[1]; png.data[i + 2] = c[2]; }
    }
  }
  writeFileSync(out, PNG.sync.write(png));
}
main().catch((e) => { console.error(e); process.exit(1); });
