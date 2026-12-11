// Node-side PDF helpers for Engine scripts (fixtures, tests). Uses the pdf.js legacy build and @napi-rs/canvas.
// The browser equivalent is src/lib/pdf/client.ts; both share src/lib/pdf/text.ts so text extraction is identical.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import type { PageText } from "../src/lib/types";
import { toPageText } from "../src/lib/pdf/text";

const require = createRequire(import.meta.url);
const pdfjsRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
const standardFontDataUrl = pathToFileURL(path.join(pdfjsRoot, "standard_fonts") + path.sep).href;

export type NodePdf = Awaited<ReturnType<typeof loadPdfNode>>;

export async function loadPdfNode(file: string) {
  const data = new Uint8Array(readFileSync(file));
  return pdfjs.getDocument({ data, verbosity: 0, standardFontDataUrl }).promise;
}

export async function extractPagesTextNode(doc: NodePdf): Promise<PageText[]> {
  const out: PageText[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    out.push(toPageText(i - 1, tc.items, vp));
    page.cleanup();
  }
  return out;
}

/** Renders page `pageIndex` (0-based) to RGBA at `targetWidth` pixels. */
export async function renderPageRgbaNode(doc: NodePdf, pageIndex: number, targetWidth: number) {
  const page = await doc.getPage(pageIndex + 1);
  const vp1 = page.getViewport({ scale: 1 });
  const scale = targetWidth / vp1.width;
  const vp = page.getViewport({ scale });
  const width = Math.round(vp.width);
  const height = Math.round(vp.height);
  const canvas = createCanvas(width, height);
  // pdf.js accepts a node canvas through the `canvas` parameter (it calls getContext("2d") itself).
  await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport: vp }).promise;
  const ctx = canvas.getContext("2d");
  const img = ctx.getImageData(0, 0, width, height);
  page.cleanup();
  return { data: new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.byteLength), width, height, canvas, pageWidthPt: vp1.width, pageHeightPt: vp1.height };
}
