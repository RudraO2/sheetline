"use client";
// Canvas helpers for renders: thumbnails, crops of changed regions, and fetching stored PNGs.
import type { DiffBox } from "@/lib/types";

function canvasToBlob(canvas: HTMLCanvasElement, type = "image/png", quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the image."))), type, quality),
  );
}

function makeCanvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("This browser cannot draw images (no 2D canvas).");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return { c, ctx };
}

/** Halves the image step by step down to the target width, which keeps thin drawing lines visible in thumbnails. */
export async function downscalePng(blob: Blob, targetWidth: number): Promise<{ blob: Blob; width: number; height: number }> {
  const bmp = await createImageBitmap(blob);
  try {
    let source: CanvasImageSource = bmp;
    let w = bmp.width;
    let h = bmp.height;
    while (w / 2 >= targetWidth) {
      const { c, ctx } = makeCanvas(w / 2, h / 2);
      ctx.drawImage(source, 0, 0, c.width, c.height);
      source = c;
      w = c.width;
      h = c.height;
    }
    const outH = Math.round((h * targetWidth) / w);
    const { c, ctx } = makeCanvas(targetWidth, outH);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(source, 0, 0, c.width, c.height);
    return { blob: await canvasToBlob(c), width: c.width, height: c.height };
  } finally {
    bmp.close();
  }
}

/**
 * Boxes inside the drawing area. The Engine tags each diff box with a `region`; title block (revision stamp) and margin
 * (plot date) boxes change on every reissued sheet and are not part of the architect's change.
 */
export function drawingOnly<T>(boxes: T[]): T[] {
  return boxes.filter((b) => {
    const r = (b as { region?: unknown }).region;
    return r === undefined || r === "drawing";
  });
}

/** Union of all boxes, padded, clamped to the image. Coordinates in the same pixel space as the boxes. */
export function unionBox(boxes: DiffBox[], width: number, height: number, padFraction = 0.04): DiffBox | null {
  if (!boxes.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  const pad = Math.round(Math.max(width, height) * padFraction);
  x0 = Math.max(0, Math.floor(x0 - pad));
  y0 = Math.max(0, Math.floor(y0 - pad));
  x1 = Math.min(width, Math.ceil(x1 + pad));
  y1 = Math.min(height, Math.ceil(y1 + pad));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

/** Crops a box out of a PNG. `space` is the pixel size the box refers to (the diff render); the PNG may be larger. */
export async function cropPng(blob: Blob, box: DiffBox, space: { width: number; height: number }): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  try {
    const sx = bmp.width / space.width;
    const sy = bmp.height / space.height;
    const x = Math.max(0, box.x * sx);
    const y = Math.max(0, box.y * sy);
    const w = Math.min(bmp.width - x, box.w * sx);
    const h = Math.min(bmp.height - y, box.h * sy);
    const { c, ctx } = makeCanvas(w, h);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, x, y, w, h, 0, 0, c.width, c.height);
    return await canvasToBlob(c);
  } finally {
    bmp.close();
  }
}

/** Downloads a stored render (signed URL) as a Blob plus its pixel size. */
export async function fetchImage(url: string): Promise<{ blob: Blob; width: number; height: number }> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`Could not download a stored render (${res.status}).`);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob);
  const size = { width: bmp.width, height: bmp.height };
  bmp.close();
  return { blob, ...size };
}

/** Lets the browser paint between heavy steps. */
export const yieldToMain = () => new Promise<void>((r) => setTimeout(r, 0));
