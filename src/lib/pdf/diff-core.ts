// Sheet image diff. Pure functions on RGBA buffers (browser + Node), no canvas, no DOM.
//
// Pipeline: downscale both renders to a working width (area average, as "ink" darkness) -> find the best small
// shift (revised sheets usually line up exactly; Maine 3843 had 0 px offset) -> binarize ink -> a pixel changed
// when it is ink on one side and there is no ink within 1 px on the other side (anti-aliasing tolerance) ->
// dilate -> connected components -> merge nearby boxes -> drop noise -> label each box as drawing, title block
// (revision stamp) or margin (plot stamp) -> scale boxes to the NEW image's pixel coordinates.
import type { DiffBox, SheetChange } from "../types";
import type { FracBox } from "./lines";

export type Rgba = { data: Uint8ClampedArray | Uint8Array; width: number; height: number };

export type DiffRegion = "drawing" | "titleblock" | "margin";

/** A DiffBox plus what the UI needs to label it. Assignable to DiffBox. */
export type DiffBoxEx = DiffBox & {
  region: DiffRegion;
  /** Changed ink pixels inside the box, at working resolution. */
  pixels: number;
  /** "added": ink only in the new sheet, "removed": only in the old one, "changed": both. */
  kind: "added" | "removed" | "changed";
};

export type DiffOptions = {
  /** Working width in pixels for the comparison. Default 1600. */
  workWidth?: number;
  /** Darkness (0-255) at or above which a working pixel counts as ink. Default 80. */
  inkThreshold?: number;
  /** Search radius for a global shift between the two renders, in working pixels. Default 3. */
  maxShift?: number;
  /** Dilation radius in working pixels used to group strokes into regions. Default 5. */
  dilate?: number;
  /** Boxes closer than this (working pixels) are merged. Default 12. */
  mergeGap?: number;
  /** Boxes with fewer changed pixels are dropped as noise. Default 8. */
  minPixels?: number;
  /** Title block region in page fractions (origin top-left). When missing, it is guessed from the image. */
  titleBlock?: FracBox | null;
  /** Changed pixels in drawing boxes needed to call the sheet visibly changed. Default 20. */
  visibleMinPixels?: number;
};

export type DiffResult = Omit<SheetChange, "summary" | "boxes"> & {
  boxes: DiffBoxEx[];
  drawingRatio: number;
  shift: { dx: number; dy: number };
  titleBlock: FracBox | null;
  workWidth: number;
  workHeight: number;
  /** Changed pixels at working resolution, total and inside drawing boxes. */
  changedPixels: number;
  drawingPixels: number;
};

// ---------- ink maps ----------

/** Area-averaged darkness map (0 = white, 255 = black) at the given width. */
export function inkMap(img: Rgba, workWidth: number, workHeight?: number): { ink: Uint8Array; w: number; h: number } {
  const W = img.width;
  const H = img.height;
  const w = Math.max(1, Math.min(workWidth, W));
  const h = workHeight ?? Math.max(1, Math.round((H * w) / W));
  const sum = new Float32Array(w * h);
  const cnt = new Uint32Array(w * h);
  const colMap = new Uint32Array(W);
  for (let x = 0; x < W; x++) colMap[x] = Math.min(w - 1, Math.floor((x * w) / W));
  const d = img.data;
  for (let y = 0; y < H; y++) {
    const ty = Math.min(h - 1, Math.floor((y * h) / H));
    const rowBase = ty * w;
    let si = y * W * 4;
    for (let x = 0; x < W; x++, si += 4) {
      const a = d[si + 3];
      // Transparent counts as white paper.
      const lum = a === 255 ? 0.299 * d[si] + 0.587 * d[si + 1] + 0.114 * d[si + 2] : 255 - ((255 - (0.299 * d[si] + 0.587 * d[si + 1] + 0.114 * d[si + 2])) * a) / 255;
      const idx = rowBase + colMap[x];
      sum[idx] += 255 - lum;
      cnt[idx]++;
    }
  }
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < ink.length; i++) ink[i] = cnt[i] ? Math.min(255, Math.round(sum[i] / cnt[i])) : 0;
  return { ink, w, h };
}

function binarize(ink: Uint8Array, thr: number): Uint8Array {
  const out = new Uint8Array(ink.length);
  for (let i = 0; i < ink.length; i++) out[i] = ink[i] >= thr ? 1 : 0;
  return out;
}

/** Square dilation (max filter) with radius r, separable. */
export function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return mask.slice();
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const base = y * w;
    let run = 0; // count of set pixels in window
    for (let x = -r; x < w; x++) {
      const add = x + r;
      if (add < w && mask[base + add]) run++;
      const rem = x - r - 1;
      if (rem >= 0 && mask[base + rem]) run--;
      if (x >= 0) tmp[base + x] = run > 0 ? 1 : 0;
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = -r; y < h; y++) {
      const add = y + r;
      if (add < h && tmp[add * w + x]) run++;
      const rem = y - r - 1;
      if (rem >= 0 && tmp[rem * w + x]) run--;
      if (y >= 0) out[y * w + x] = run > 0 ? 1 : 0;
    }
  }
  return out;
}

/** Best global shift (dx, dy) of `b` against `a`, by ink mismatch on a sampled grid. Prefers no shift on ties. */
export function bestShift(a: Uint8Array, b: Uint8Array, w: number, h: number, maxShift: number): { dx: number; dy: number } {
  if (maxShift <= 0) return { dx: 0, dy: 0 };
  const stride = 3;
  const m = maxShift + 2;
  let best = { dx: 0, dy: 0, cost: Infinity };
  for (let dy = -maxShift; dy <= maxShift; dy++) {
    for (let dx = -maxShift; dx <= maxShift; dx++) {
      let cost = 0;
      for (let y = m; y < h - m; y += stride) {
        const ra = y * w;
        const rb = (y + dy) * w + dx;
        for (let x = m; x < w - m; x += stride) if (a[ra + x] !== b[rb + x]) cost++;
      }
      const penalty = (Math.abs(dx) + Math.abs(dy)) * 0.5; // tie-break towards no shift
      if (cost + penalty < best.cost) best = { dx, dy, cost: cost + penalty };
    }
  }
  return { dx: best.dx, dy: best.dy };
}

function shiftMask(mask: Uint8Array, w: number, h: number, dx: number, dy: number): Uint8Array {
  if (!dx && !dy) return mask;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = y + dy;
    if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x + dx;
      if (sx < 0 || sx >= w) continue;
      out[y * w + x] = mask[sy * w + sx];
    }
  }
  return out;
}

// ---------- page structure guesses from the image ----------

/** Long straight lines near the edges: the drawing border (margin) and the title block column or band. */
export function guessFrame(inkBin: Uint8Array, w: number, h: number): { margin: FracBox; titleBlock: FracBox | null } {
  const colCount = new Uint32Array(w);
  const rowCount = new Uint32Array(h);
  for (let y = 0; y < h; y++) {
    const base = y * w;
    for (let x = 0; x < w; x++) {
      if (inkBin[base + x]) {
        colCount[x]++;
        rowCount[y]++;
      }
    }
  }
  const longCol = (x: number) => colCount[x] >= h * 0.7;
  const longRow = (y: number) => rowCount[y] >= w * 0.7;
  // Border: outermost long line within 6% of each edge.
  let left = 0, right = w - 1, top = 0, bottom = h - 1;
  for (let x = 0; x < Math.floor(w * 0.06); x++) if (longCol(x)) { left = x; break; }
  for (let x = w - 1; x > Math.ceil(w * 0.94); x--) if (longCol(x)) { right = x; break; }
  for (let y = 0; y < Math.floor(h * 0.06); y++) if (longRow(y)) { top = y; break; }
  for (let y = h - 1; y > Math.ceil(h * 0.94); y--) if (longRow(y)) { bottom = y; break; }
  const margin: FracBox = { x0: left / w, y0: top / h, x1: (right + 1) / w, y1: (bottom + 1) / h };
  // Title block column: right-most long vertical line between 70% and the border; band: lowest long row above 75%.
  let titleBlock: FracBox | null = null;
  for (let x = Math.min(right - 3, Math.floor(w * 0.965)); x > Math.floor(w * 0.7); x--) {
    if (longCol(x)) {
      titleBlock = { x0: x / w, y0: 0.55, x1: 1, y1: 1 };
      break;
    }
  }
  if (!titleBlock) {
    for (let y = Math.min(bottom - 3, Math.floor(h * 0.965)); y > Math.floor(h * 0.75); y--) {
      if (longRow(y)) {
        titleBlock = { x0: 0.55, y0: y / h, x1: 1, y1: 1 };
        break;
      }
    }
  }
  return { margin, titleBlock };
}

// ---------- components and boxes ----------

type RawBox = { x0: number; y0: number; x1: number; y1: number; pixels: number; added: number; removed: number };

function components(dil: Uint8Array, changed: Uint8Array, added: Uint8Array, w: number, h: number): RawBox[] {
  const label = new Int32Array(w * h);
  const boxes: RawBox[] = [];
  const stack = new Int32Array(w * h);
  let next = 1;
  for (let i = 0; i < dil.length; i++) {
    if (!dil[i] || label[i]) continue;
    let sp = 0;
    stack[sp++] = i;
    label[i] = next;
    const box: RawBox = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, pixels: 0, added: 0, removed: 0 };
    while (sp) {
      const p = stack[--sp];
      const x = p % w;
      const y = (p - x) / w;
      if (changed[p]) {
        box.pixels++;
        if (added[p]) box.added++;
        else box.removed++;
        if (x < box.x0) box.x0 = x;
        if (x > box.x1) box.x1 = x;
        if (y < box.y0) box.y0 = y;
        if (y > box.y1) box.y1 = y;
      }
      for (let ny = y - 1; ny <= y + 1; ny++) {
        if (ny < 0 || ny >= h) continue;
        for (let nx = x - 1; nx <= x + 1; nx++) {
          if (nx < 0 || nx >= w) continue;
          const q = ny * w + nx;
          if (dil[q] && !label[q]) {
            label[q] = next;
            stack[sp++] = q;
          }
        }
      }
    }
    next++;
    if (box.pixels > 0) boxes.push(box);
  }
  return boxes;
}

function mergeBoxes(boxes: RawBox[], gap: number): RawBox[] {
  let list = boxes.slice();
  let changed = true;
  while (changed) {
    changed = false;
    const out: RawBox[] = [];
    for (const b of list) {
      let merged = false;
      for (const o of out) {
        if (b.x0 <= o.x1 + gap && b.x1 >= o.x0 - gap && b.y0 <= o.y1 + gap && b.y1 >= o.y0 - gap) {
          o.x0 = Math.min(o.x0, b.x0);
          o.y0 = Math.min(o.y0, b.y0);
          o.x1 = Math.max(o.x1, b.x1);
          o.y1 = Math.max(o.y1, b.y1);
          o.pixels += b.pixels;
          o.added += b.added;
          o.removed += b.removed;
          merged = true;
          changed = true;
          break;
        }
      }
      if (!merged) out.push({ ...b });
    }
    list = out;
  }
  return list;
}

function overlapShare(b: { x0: number; y0: number; x1: number; y1: number }, r: FracBox): number {
  const ix = Math.max(0, Math.min(b.x1, r.x1) - Math.max(b.x0, r.x0));
  const iy = Math.max(0, Math.min(b.y1, r.y1) - Math.max(b.y0, r.y0));
  const area = Math.max(1e-9, (b.x1 - b.x0) * (b.y1 - b.y0));
  return (ix * iy) / area;
}

// ---------- main ----------

export function diffRgba(oldImg: Rgba, newImg: Rgba, opts: DiffOptions = {}): DiffResult {
  const workWidth = Math.min(opts.workWidth ?? 1600, newImg.width);
  const thr = opts.inkThreshold ?? 80;
  const nw = inkMap(newImg, workWidth);
  const w = nw.w;
  const h = nw.h;
  // Old image is scaled to the same working grid (same width, same height), even if its aspect differs slightly.
  const ow = inkMap(oldImg, w, h);
  const A0 = binarize(ow.ink, thr);
  const B = binarize(nw.ink, thr);
  const shift = bestShift(B, A0, w, h, opts.maxShift ?? 3);
  const A = shiftMask(A0, w, h, shift.dx, shift.dy);
  const dA = dilate(A, w, h, 1);
  const dB = dilate(B, w, h, 1);
  const changed = new Uint8Array(w * h);
  const added = new Uint8Array(w * h);
  let changedPixels = 0;
  for (let i = 0; i < changed.length; i++) {
    const add = B[i] && !dA[i];
    const rem = A[i] && !dB[i];
    if (add || rem) {
      changed[i] = 1;
      if (add) added[i] = 1;
      changedPixels++;
    }
  }
  const frame = guessFrame(B, w, h);
  const titleBlock = opts.titleBlock ?? frame.titleBlock;
  const dil = dilate(changed, w, h, opts.dilate ?? 5);
  const minPixels = opts.minPixels ?? 8;
  const raw = mergeBoxes(components(dil, changed, added, w, h), opts.mergeGap ?? 12).filter((b) => b.pixels >= minPixels);
  const sx = newImg.width / w;
  const sy = newImg.height / h;
  const pad = 3;
  let drawingPixels = 0;
  const boxes: DiffBoxEx[] = raw
    .map((b) => {
      const fb = { x0: b.x0 / w, y0: b.y0 / h, x1: (b.x1 + 1) / w, y1: (b.y1 + 1) / h };
      let region: DiffRegion = "drawing";
      const m = frame.margin;
      if (fb.x1 <= m.x0 + 0.002 || fb.x0 >= m.x1 - 0.002 || fb.y1 <= m.y0 + 0.002 || fb.y0 >= m.y1 - 0.002) region = "margin";
      else if (titleBlock && overlapShare(fb, titleBlock) >= 0.8) region = "titleblock";
      if (region === "drawing") drawingPixels += b.pixels;
      const kind: DiffBoxEx["kind"] = b.added && b.removed ? (b.added / b.pixels > 0.85 ? "added" : b.removed / b.pixels > 0.85 ? "removed" : "changed") : b.added ? "added" : "removed";
      const x = Math.max(0, Math.floor((b.x0 - pad) * sx));
      const y = Math.max(0, Math.floor((b.y0 - pad) * sy));
      const x1 = Math.min(newImg.width, Math.ceil((b.x1 + 1 + pad) * sx));
      const y1 = Math.min(newImg.height, Math.ceil((b.y1 + 1 + pad) * sy));
      return { x, y, w: x1 - x, h: y1 - y, region, pixels: b.pixels, kind };
    })
    .sort((a, b) => b.pixels - a.pixels);
  const total = w * h;
  return {
    boxes,
    ratio: round6(changedPixels / total),
    drawingRatio: round6(drawingPixels / total),
    width: newImg.width,
    height: newImg.height,
    visiblyChanged: drawingPixels >= (opts.visibleMinPixels ?? 20),
    shift: { dx: Math.round(shift.dx * sx), dy: Math.round(shift.dy * sy) },
    titleBlock,
    workWidth: w,
    workHeight: h,
    changedPixels,
    drawingPixels,
  };
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

// ---------- crops for the AI change summary ----------

export function cropRgba(img: Rgba, box: { x: number; y: number; w: number; h: number }): Rgba {
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(img.width, Math.ceil(box.x + box.w));
  const y1 = Math.min(img.height, Math.ceil(box.y + box.h));
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const src = ((y0 + y) * img.width + x0) * 4;
    out.set(img.data.subarray(src, src + w * 4), y * w * 4);
  }
  return { data: out, width: w, height: h };
}

/** Integer-factor box downscale (keeps thin lines readable better than nearest neighbour). */
export function downscaleRgba(img: Rgba, factor: number): Rgba {
  const f = Math.max(1, Math.floor(factor));
  if (f === 1) return img;
  const w = Math.max(1, Math.floor(img.width / f));
  const h = Math.max(1, Math.floor(img.height / f));
  const out = new Uint8ClampedArray(w * h * 4);
  const n = f * f;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let yy = 0; yy < f; yy++) {
        let si = ((y * f + yy) * img.width + x * f) * 4;
        for (let xx = 0; xx < f; xx++, si += 4) {
          r += img.data[si];
          g += img.data[si + 1];
          b += img.data[si + 2];
          a += img.data[si + 3];
        }
      }
      const di = (y * w + x) * 4;
      out[di] = r / n;
      out[di + 1] = g / n;
      out[di + 2] = b / n;
      out[di + 3] = a / n;
    }
  }
  return { data: out, width: w, height: h };
}

function blank(w: number, h: number, gray = 255): Rgba {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = gray;
    data[i + 1] = gray;
    data[i + 2] = gray;
    data[i + 3] = 255;
  }
  return { data, width: w, height: h };
}

function paste(dst: Rgba, src: Rgba, dx: number, dy: number) {
  for (let y = 0; y < src.height && dy + y < dst.height; y++) {
    const s = y * src.width * 4;
    const d = ((dy + y) * dst.width + dx) * 4;
    const n = Math.min(src.width, dst.width - dx) * 4;
    dst.data.set(src.data.subarray(s, s + n), d);
  }
}

/** Draws a rectangle outline (used to mark the changed area inside a crop). */
function outline(img: Rgba, x: number, y: number, w: number, h: number, rgb: [number, number, number], t = 2) {
  const set = (px: number, py: number) => {
    if (px < 0 || py < 0 || px >= img.width || py >= img.height) return;
    const i = (py * img.width + px) * 4;
    img.data[i] = rgb[0];
    img.data[i + 1] = rgb[1];
    img.data[i + 2] = rgb[2];
    img.data[i + 3] = 255;
  };
  for (let k = 0; k < t; k++) {
    for (let px = x; px < x + w; px++) {
      set(px, y + k);
      set(px, y + h - 1 - k);
    }
    for (let py = y; py < y + h; py++) {
      set(x + k, py);
      set(x + w - 1 - k, py);
    }
  }
}

/**
 * Builds one old and one new image for the model: the largest changed drawing areas cropped at render
 * resolution (padded), stacked top to bottom in the same layout on both sides, each area outlined in red.
 */
export function composeChangeCrops(
  oldImg: Rgba,
  newImg: Rgba,
  boxes: DiffBoxEx[] | DiffBox[],
  opts: { maxAreas?: number; pad?: number; maxWidth?: number; maxHeight?: number } = {},
): { old: Rgba; new: Rgba; areas: DiffBox[] } | null {
  const maxAreas = opts.maxAreas ?? 4;
  const pad = opts.pad ?? 60;
  const maxWidth = opts.maxWidth ?? 1400;
  const maxHeight = opts.maxHeight ?? 2400;
  const drawing = (boxes as DiffBoxEx[]).filter((b) => !("region" in b) || b.region === "drawing");
  if (!drawing.length) return null;
  const picked = drawing.slice(0, maxAreas);
  const sxo = oldImg.width / newImg.width;
  const syo = oldImg.height / newImg.height;
  const pieces: { o: Rgba; n: Rgba; mark: { x: number; y: number; w: number; h: number }; f: number }[] = [];
  let totalH = 0;
  let width = 0;
  for (const b of picked) {
    const region = { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad };
    const n0 = cropRgba(newImg, region);
    const o0 = cropRgba(oldImg, { x: region.x * sxo, y: region.y * syo, w: region.w * sxo, h: region.h * syo });
    const f = Math.max(1, Math.ceil(n0.width / maxWidth), Math.ceil(n0.height / (maxHeight / 2)));
    const n = downscaleRgba(n0, f);
    const o = downscaleRgba(o0, f);
    if (pieces.length && totalH + n.height + 12 > maxHeight) break;
    const rx = Math.max(0, region.x);
    const ry = Math.max(0, region.y);
    pieces.push({ o, n, mark: { x: Math.round((b.x - rx) / f), y: Math.round((b.y - ry) / f), w: Math.round(b.w / f), h: Math.round(b.h / f) }, f });
    totalH += n.height + (pieces.length > 1 ? 12 : 0);
    width = Math.max(width, n.width, o.width);
  }
  const outO = blank(width, totalH);
  const outN = blank(width, totalH);
  let y = 0;
  for (const p of pieces) {
    paste(outO, p.o, 0, y);
    paste(outN, p.n, 0, y);
    outline(outO, p.mark.x, y + p.mark.y, p.mark.w, p.mark.h, [220, 38, 38]);
    outline(outN, p.mark.x, y + p.mark.y, p.mark.w, p.mark.h, [220, 38, 38]);
    y += p.n.height;
    if (y < totalH) {
      // Gray separator band between areas.
      for (let yy = y; yy < Math.min(totalH, y + 12); yy++) {
        for (let x = 0; x < width; x++) {
          const i = (yy * width + x) * 4;
          outO.data[i] = outO.data[i + 1] = outO.data[i + 2] = 160;
          outN.data[i] = outN.data[i + 1] = outN.data[i + 2] = 160;
        }
      }
      y += 12;
    }
  }
  return { old: outO, new: outN, areas: picked.slice(0, pieces.length).map(({ x, y, w, h }) => ({ x, y, w, h })) };
}

/** Plain-words location of a box on the sheet ("upper left", "center"), for summaries without AI. */
export function describeLocation(b: DiffBox, width: number, height: number): string {
  const cx = (b.x + b.w / 2) / width;
  const cy = (b.y + b.h / 2) / height;
  const v = cy < 0.33 ? "upper" : cy > 0.66 ? "lower" : "middle";
  const hz = cx < 0.33 ? "left" : cx > 0.66 ? "right" : "center";
  if (v === "middle" && hz === "center") return "center";
  return `${v} ${hz}`;
}
