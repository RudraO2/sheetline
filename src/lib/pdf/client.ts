"use client";
// Browser PDF functions (pdf.js). Owner: Engine. Implements PdfClientContracts from src/lib/contracts.ts.
//
// pdf.js is imported lazily inside the functions, never at module load, so importing this file from a client
// component is safe during server rendering. Call these functions only from effects or event handlers.
//
// Worker: GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url), which
// Turbopack and webpack resolve to a bundled asset (works in `next dev` and on Vercel). If that worker fails to
// start, we retry once with the same pdf.js version from jsDelivr (pdf.js wraps cross-origin workers itself).
import type { PdfClientContracts } from "../contracts";
import type { DiffBox, PageText } from "../types";
import { toPageText } from "./text";
import { composeChangeCrops, diffRgba, type DiffOptions, type DiffResult, type Rgba } from "./diff-core";
import type { FracBox } from "./lines";

type PdfjsModule = typeof import("pdfjs-dist");
export type PdfDocument = import("pdfjs-dist").PDFDocumentProxy;

let libPromise: Promise<PdfjsModule> | null = null;
let usedCdnWorker = false;

function cdnBase(version: string) {
  return `https://cdn.jsdelivr.net/npm/pdfjs-dist@${version}`;
}

function lib(): Promise<PdfjsModule> {
  if (typeof window === "undefined") return Promise.reject(new Error("PDF functions run in the browser only."));
  if (!libPromise) {
    libPromise = import("pdfjs-dist").then((m) => {
      if (!m.GlobalWorkerOptions.workerSrc && !m.GlobalWorkerOptions.workerPort) {
        m.GlobalWorkerOptions.workerSrc = new URL(
          /* turbopackOptional: true */ "pdfjs-dist/build/pdf.worker.min.mjs",
          import.meta.url,
        ).toString();
      }
      return m;
    });
    libPromise.catch(() => {
      libPromise = null;
    });
  }
  return libPromise;
}

async function open(m: PdfjsModule, src: { url?: string; data?: Uint8Array }): Promise<PdfDocument> {
  const base = cdnBase(m.version);
  const task = m.getDocument({
    ...src,
    // Only fetched for PDFs that need them (non-embedded standard fonts, CJK cmaps, JPX/JBIG2 scans).
    standardFontDataUrl: `${base}/standard_fonts/`,
    cMapUrl: `${base}/cmaps/`,
    cMapPacked: true,
    wasmUrl: `${base}/wasm/`,
    disableWorkerRendering: true,
  });
  return task.promise;
}

/** Loads a PDF from a URL (signed URL, same-origin path), a File, or an ArrayBuffer (copied, never detached). */
export async function loadPdf(src: string | File | ArrayBuffer): Promise<PdfDocument> {
  const m = await lib();
  const make = async () =>
    typeof src === "string"
      ? { url: src }
      : { data: src instanceof ArrayBuffer ? new Uint8Array(src.slice(0)) : new Uint8Array(await src.arrayBuffer()) };
  try {
    return await open(m, await make());
  } catch (err) {
    const msg = String((err as Error)?.message ?? err);
    if (!usedCdnWorker && /worker/i.test(msg)) {
      usedCdnWorker = true;
      m.GlobalWorkerOptions.workerSrc = `${cdnBase(m.version)}/build/pdf.worker.min.mjs`;
      return open(m, await make());
    }
    throw err;
  }
}

function asDoc(pdf: unknown): PdfDocument {
  if (!pdf || typeof (pdf as PdfDocument).getPage !== "function") throw new Error("Not a loaded PDF. Call loadPdf first.");
  return pdf as PdfDocument;
}

/** Positioned text of every page (points, origin bottom-left, rotation applied). Pages without text return no items. */
export async function extractPagesText(pdf: unknown, onProgress?: (done: number, total: number) => void): Promise<PageText[]> {
  const doc = asDoc(pdf);
  const out: PageText[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    out.push(toPageText(i - 1, content.items, viewport));
    page.cleanup();
    onProgress?.(i, doc.numPages);
  }
  return out;
}

// Browser canvas limits: iOS Safari allows about 16.7 million pixels per canvas; most browsers cap a side at 16384+.
const MAX_PIXELS = 16_000_000;
const MAX_SIDE = 16_000;

function canvasToBlob(canvas: HTMLCanvasElement, type = "image/png", quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the page image."))), type, quality),
  );
}

/**
 * Renders one page (0-based index) to a PNG at `targetWidth` pixels (2400-3200 works well for 36x24 and 42x30
 * sheets). Very large or long pages are scaled down to stay inside browser canvas limits.
 */
export async function renderPagePng(pdf: unknown, pageIndex: number, targetWidth: number): Promise<{ blob: Blob; width: number; height: number }> {
  const doc = asDoc(pdf);
  const page = await doc.getPage(pageIndex + 1);
  const vp1 = page.getViewport({ scale: 1 });
  const scale = Math.min(
    targetWidth / vp1.width,
    Math.sqrt(MAX_PIXELS / (vp1.width * vp1.height)),
    MAX_SIDE / Math.max(vp1.width, vp1.height),
  );
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  try {
    await page.render({ canvas, viewport, background: "rgb(255,255,255)" }).promise;
    const blob = await canvasToBlob(canvas);
    return { blob, width: canvas.width, height: canvas.height };
  } finally {
    page.cleanup();
    canvas.width = 0; // release canvas memory right away (matters on phones)
    canvas.height = 0;
  }
}

async function blobToRgba(blob: Blob): Promise<Rgba> {
  const bmp = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas 2D is not available.");
    ctx.drawImage(bmp, 0, 0);
    const img = ctx.getImageData(0, 0, bmp.width, bmp.height);
    canvas.width = 0;
    canvas.height = 0;
    return { data: img.data, width: img.width, height: img.height };
  } finally {
    bmp.close();
  }
}

async function rgbaToPng(img: Rgba): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is not available.");
  const data = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
  ctx.putImageData(data, 0, 0);
  try {
    return await canvasToBlob(canvas);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export type DiffSheetsOptions = DiffOptions & {
  /** Title block region of the NEW page in fractions (origin top-left). Get it with titleBlockRegion(pageText). */
  titleBlock?: FracBox | null;
};

/**
 * Pixel-diffs two renders of the same sheet (render both at the same width). Boxes are in the NEW PNG's pixel
 * coordinates. Each box also carries `region` ("drawing" | "titleblock" | "margin"), `kind` and `pixels`, so the
 * UI can label revision-stamp-only boxes. `visiblyChanged` is false when only the title block or margin changed.
 */
export async function diffSheets(oldPng: Blob, newPng: Blob, opts: DiffSheetsOptions = {}): Promise<DiffResult> {
  const [a, b] = await Promise.all([blobToRgba(oldPng), blobToRgba(newPng)]);
  return diffRgba(a, b, opts);
}

/**
 * Old and new crops of the largest changed drawing areas, stacked in one image each and outlined in red.
 * Upload them or send them (base64, see blobToBase64) to the change summary.
 */
export async function makeChangeCrops(
  oldPng: Blob,
  newPng: Blob,
  boxes: DiffBox[],
  opts: { maxAreas?: number; pad?: number; maxWidth?: number; maxHeight?: number } = {},
): Promise<{ oldCrop: Blob; newCrop: Blob; areas: DiffBox[] } | null> {
  const [a, b] = await Promise.all([blobToRgba(oldPng), blobToRgba(newPng)]);
  const comp = composeChangeCrops(a, b, boxes, opts);
  if (!comp) return null;
  const [oldCrop, newCrop] = await Promise.all([rgbaToPng(comp.old), rgbaToPng(comp.new)]);
  return { oldCrop, newCrop, areas: comp.areas };
}

/** Base64 of a Blob without the data: prefix (what aiChangeSummary expects). */
export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) bin += String.fromCharCode(...buf.subarray(i, i + chunk));
  return btoa(bin);
}

export { titleBlockRegion, compactPageText } from "./titleblock";

// Compile-time check that the exports match the shared contract.
const _contract: PdfClientContracts = { loadPdf, extractPagesText, renderPagePng, diffSheets };
void _contract;
