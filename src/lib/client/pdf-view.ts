"use client";
// Drawing viewer helpers on top of the Engine's pdf.js loader: one open document per file in this tab, sharp renders
// of just the visible part of a page at the current zoom, a full-page fallback render, and the page's text layer
// (for "find on sheet"). Browser only; call from effects and event handlers.
import { loadPdf, renderPagePng, type PdfDocument } from "@/lib/pdf/client";
import { toPageText } from "@/lib/pdf/text";
import type { PageText } from "@/lib/types";

export type PdfPage = Awaited<ReturnType<PdfDocument["getPage"]>>;

const docs = new Map<string, Promise<PdfDocument>>();

/** Signed URLs carry a token that changes every hour; the file is the same, so cache by path. */
function cacheKey(url: string) {
  try {
    const u = new URL(url, window.location.href);
    return u.origin + u.pathname;
  } catch {
    return url;
  }
}

export function openPdf(url: string): Promise<PdfDocument> {
  const k = cacheKey(url);
  let p = docs.get(k);
  if (!p) {
    p = loadPdf(url);
    docs.set(k, p);
    p.catch(() => docs.delete(k));
  }
  return p;
}

export async function openPage(url: string, pageIndex: number): Promise<PdfPage> {
  const doc = await openPdf(url);
  if (pageIndex < 0 || pageIndex >= doc.numPages) throw new Error(`The plan set has ${doc.numPages} pages; page ${pageIndex + 1} is missing.`);
  return doc.getPage(pageIndex + 1);
}

/** Page size in points as displayed (rotation applied): the same space PageText uses. */
export function pageSize(page: PdfPage) {
  const vp = page.getViewport({ scale: 1 });
  return { width: vp.width, height: vp.height };
}

/** Full-page PNG when the customer's browser never stored a render of this sheet. */
export async function renderFullPage(url: string, pageIndex: number, width = 2400) {
  const doc = await openPdf(url);
  return renderPagePng(doc, pageIndex, width);
}

export type View = { s: number; tx: number; ty: number };

export type RegionTask = { cancel: () => void; promise: Promise<HTMLCanvasElement> };

/**
 * Renders the part of the page that is visible in a viewer of `size` CSS pixels at view `v` (screen = t + s * unit),
 * at device resolution. Lines stay sharp at any zoom, like the PDF itself.
 */
export function renderRegion(page: PdfPage, v: View, size: { w: number; h: number }, dpr: number): RegionTask {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(size.w * dpr));
  canvas.height = Math.max(1, Math.ceil(size.h * dpr));
  const viewport = page.getViewport({ scale: v.s * dpr, offsetX: v.tx * dpr, offsetY: v.ty * dpr });
  const task = page.render({ canvas, viewport, background: "rgb(255,255,255)" });
  return {
    cancel: () => {
      try {
        task.cancel();
      } catch {
        // already finished
      }
    },
    promise: task.promise.then(() => canvas),
  };
}

const texts = new Map<string, Promise<PageText>>();

export function pageTextOf(url: string, page: PdfPage, pageIndex: number): Promise<PageText> {
  const k = `${cacheKey(url)}#${pageIndex}`;
  let p = texts.get(k);
  if (!p) {
    p = page.getTextContent().then((c) => toPageText(pageIndex, c.items, page.getViewport({ scale: 1 })));
    texts.set(k, p);
    p.catch(() => texts.delete(k));
  }
  return p;
}

export type TextHit = { str: string; x: number; y: number; w: number; h: number }; // sheet units, origin top-left

/**
 * Finds text on the page. Each wanted token matches a text item that equals it, or a whole word inside it
 * ("101A" matches "101A" and "DOOR 101A", not "1101A"). Coordinates are converted to top-left origin.
 */
export function findText(text: PageText, tokens: string[], opts: { contains?: boolean } = {}): TextHit[] {
  const wanted = tokens.map((t) => t.trim().toUpperCase()).filter(Boolean);
  if (!wanted.length) return [];
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const res = wanted.map((w) => (opts.contains ? new RegExp(esc(w), "i") : new RegExp(`(^|[^A-Z0-9])${esc(w)}($|[^A-Z0-9])`, "i")));
  const hits: TextHit[] = [];
  for (const it of text.items) {
    const s = it.str.trim();
    if (!s) continue;
    if (res.some((re) => re.test(s.toUpperCase()))) {
      hits.push({ str: s, x: it.x, y: text.height - (it.y + it.h), w: it.w, h: it.h });
    }
  }
  return hits;
}
