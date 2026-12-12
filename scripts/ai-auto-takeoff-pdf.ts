// Runs Claude's automatic takeoff on pages of a local PDF (read-only: renders, reads the text layer, prints the lines).
// Usage: npx tsx --conditions=react-server scripts/ai-auto-takeoff-pdf.ts <pdf> <page1based,...> [--width=2400]
import { config } from "dotenv";
import { writeFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
config({ path: ".env.local", quiet: true });

async function main() {
  const { claudeAutoTakeoff } = await import("../src/lib/ai/claude");
  const { extractTakeoffFacts, factsDigest, heuristicSuggestions } = await import("../src/lib/takeoff/assist");
  const { buildAutoLines } = await import("../src/lib/takeoff/auto");
  const { analyzeSet, toSheetIndexEntry } = await import("../src/lib/pdf/titleblock");
  const { extractPagesTextNode, loadPdfNode } = await import("./pdf-node");
  const [file, pagesArg] = process.argv.slice(2);
  const width = Number(process.argv.find((a) => a.startsWith("--width="))?.slice(8) ?? 2400);
  const save = process.argv.includes("--save");
  const doc = await loadPdfNode(file);
  const pages = await extractPagesTextNode(doc);
  const index = analyzeSet(pages).map(toSheetIndexEntry);
  const wanted = pagesArg.split(",").map(Number);
  await Promise.all(
    wanted.map(async (n) => {
      const page = await (doc as unknown as { getPage(n: number): Promise<{ getViewport(o: { scale: number }): { width: number; height: number }; render(o: unknown): { promise: Promise<void> } }> }).getPage(n);
      const vp1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: width / vp1.width });
      const canvas = createCanvas(Math.round(vp.width), Math.round(vp.height));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
      const png = await canvas.encode("png");
      if (save) writeFileSync(`${process.env.TEMP ?? "."}/takeoff-p${n}.png`, png);
      const e = index[n - 1];
      const sheet = { sheetNumber: e.sheetNumber, title: e.title, discipline: e.discipline, scaleText: e.scaleText };
      const facts = extractTakeoffFacts(pages[n - 1]);
      const t = Date.now();
      try {
        const r = await claudeAutoTakeoff({ pngBase64: png.toString("base64"), sheet, textFacts: heuristicSuggestions(facts, sheet), factsDigest: factsDigest(facts, 5000) });
        const b = buildAutoLines({ ...r, model: r.model });
        const out = [`\n== p${n} ${e.sheetNumber} ${e.title} (${(png.length / 1e6).toFixed(2)} MB) ${((Date.now() - t) / 1000).toFixed(0)} s, kind ${r.sheetKind}, height ${r.wallHeightFt} (${r.wallHeightBasis.slice(0, 80)})`];
        out.push(`partitions ${r.partitions.length} (${r.partitions.reduce((s, p) => s + p.lengthLf, 0)} LF), items ${r.items.length}, lines ${b.lines.length}`);
        for (const l of b.lines) out.push(`${l.unit.padEnd(6)} ${String(l.qty).padStart(8)}  ${l.item}  [${l.meta.basis.slice(0, 100)}]`);
        for (const x of r.notes) out.push("note: " + x);
        console.log(out.join("\n"));
      } catch (err) {
        console.log(`\n== p${n} ${e.sheetNumber} FAILED after ${((Date.now() - t) / 1000).toFixed(0)} s: ${err instanceof Error ? err.message : err}`);
      }
    }),
  );
}
main().catch((e) => {
  console.error("FAILED:", e instanceof Error ? e.message : e);
  process.exit(1);
});
