// Measuring on a rendered sheet. Pure (browser + Node).
//
// The desk measures on a PNG render. A render pixel covers (pageWidthPt / renderWidthPx) PDF points, and the
// drawing scale turns points into real feet (feetPerPoint, see scale.ts). So:
//   feet per pixel = (pageWidthPt / renderWidthPx) * feetPerPoint
// Example: a 42 in (3024 pt) sheet rendered 2400 px wide at 1/8" = 1'-0": 1.26 pt/px * 0.1111 ft/pt = 0.14 ft/px.
import { normalizeQuotes, parseMixedNumber } from "./scale";

export type Pt = { x: number; y: number };

/** How a render maps to the PDF page. Points per pixel = pageWidthPt / renderWidthPx. */
export type RenderFrame = { renderWidthPx: number; pageWidthPt: number };

export function pointsPerPixel(f: RenderFrame): number {
  if (!(f.renderWidthPx > 0) || !(f.pageWidthPt > 0)) throw new Error("Render width and page width must be positive.");
  return f.pageWidthPt / f.renderWidthPx;
}

export function feetPerPixel(f: RenderFrame, feetPerPoint: number): number {
  return pointsPerPixel(f) * feetPerPoint;
}

export function distancePx(a: Pt, b: Pt): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Polyline length in render pixels (open path). */
export function polylineLengthPx(points: Pt[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) len += distancePx(points[i - 1], points[i]);
  return len;
}

/** Polyline length in real feet. */
export function polylineLengthFt(points: Pt[], frame: RenderFrame, feetPerPoint: number): number {
  return polylineLengthPx(points) * feetPerPixel(frame, feetPerPoint);
}

/** Polygon area in square render pixels (shoelace; the polygon closes itself). */
export function polygonAreaPx(points: Pt[]): number {
  if (points.length < 3) return 0;
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** Polygon area in real square feet. */
export function polygonAreaSf(points: Pt[], frame: RenderFrame, feetPerPoint: number): number {
  const fpp = feetPerPixel(frame, feetPerPoint);
  return polygonAreaPx(points) * fpp * fpp;
}

/** Polygon perimeter in real feet (closed). */
export function polygonPerimeterFt(points: Pt[], frame: RenderFrame, feetPerPoint: number): number {
  if (points.length < 2) return 0;
  return polylineLengthFt([...points, points[0]], frame, feetPerPoint);
}

/**
 * Calibrates from a known dimension: the estimator draws over a dimension string (for example 130'-0") and types
 * its value. Returns feet per PDF point, to use instead of the printed scale (catches "not to scale" reprints).
 */
export function calibrateFeetPerPoint(measuredPx: number, realFeet: number, frame: RenderFrame): number {
  if (!(measuredPx > 0) || !(realFeet > 0)) throw new Error("Measured length and real length must be positive.");
  return realFeet / (measuredPx * pointsPerPixel(frame));
}

/** Parses 13'-0", 4' - 6", 10', 6", 5'-3 1/2", 12.5' into decimal feet. Returns null when unreadable. */
export function parseFeetInches(input: string): number | null {
  const s = normalizeQuotes(input).replace(/\s+/g, " ").trim();
  let m = s.match(/^(-?\d+(?:\.\d+)?)\s*'\s*(?:-?\s*(\d+(?:[\s-]+\d+\/\d+)?|\d+\/\d+|\d*\.\d+)\s*"?)?$/);
  if (m) {
    const feet = parseFloat(m[1]);
    const inches = m[2] ? parseMixedNumber(m[2]) ?? 0 : 0;
    return feet + (feet < 0 ? -inches : inches) / 12;
  }
  m = s.match(/^(\d+(?:[\s-]+\d+\/\d+)?|\d+\/\d+|\d*\.\d+)\s*"$/);
  if (m) {
    const inches = parseMixedNumber(m[1]);
    return inches === null ? null : inches / 12;
  }
  return null;
}

/** 13.5 -> 13'-6". Rounds to the nearest 1/16 inch by default. */
export function formatFeetInches(feet: number, denominator = 16): string {
  const sign = feet < 0 ? "-" : "";
  let totalIn = Math.round(Math.abs(feet) * 12 * denominator) / denominator;
  let ft = Math.floor(totalIn / 12);
  let inch = totalIn - ft * 12;
  if (inch >= 12) {
    ft += 1;
    inch -= 12;
  }
  totalIn = inch;
  const whole = Math.floor(totalIn);
  const frac = Math.round((totalIn - whole) * denominator);
  let fracText = "";
  if (frac) {
    let n = frac;
    let d = denominator;
    while (n % 2 === 0 && d % 2 === 0) {
      n /= 2;
      d /= 2;
    }
    fracText = `${whole ? " " : ""}${n}/${d}`;
  }
  return `${sign}${ft}'-${whole || !fracText ? whole : ""}${fracText}"`;
}

/** Rounds to a sensible number of decimals for display and billing evidence. */
export function round(n: number, decimals = 1): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}
