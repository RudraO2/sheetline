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

// ---------- metric ----------
// Geometry is measured in feet (feetPerPoint, see scale.ts) and turned into metres at the edges, so imperial and metric
// takeoffs share one measuring path. 1 ft = 0.3048 m exactly.

export type LengthUnits = "imperial" | "metric";

export const M_PER_FT = 0.3048;
export const M2_PER_SF = M_PER_FT * M_PER_FT;

export const feetToMetres = (ft: number) => ft * M_PER_FT;
export const metresToFeet = (m: number) => m / M_PER_FT;
export const sfToM2 = (sf: number) => sf * M2_PER_SF;
export const m2ToSf = (m2: number) => m2 / M2_PER_SF;

/** Polyline length in real metres. */
export function polylineLengthM(points: Pt[], frame: RenderFrame, metresPerPoint: number): number {
  return polylineLengthPx(points) * pointsPerPixel(frame) * metresPerPoint;
}

/** Polygon area in real square metres. */
export function polygonAreaM2(points: Pt[], frame: RenderFrame, metresPerPoint: number): number {
  const mpp = pointsPerPixel(frame) * metresPerPoint;
  return polygonAreaPx(points) * mpp * mpp;
}

/** Parses "3.6", "3.6 m", "3600 mm", "3600mm", "360 cm", "3,6 m" into metres. Plain numbers are metres. */
export function parseMetres(input: string): number | null {
  const s = input.trim().toLowerCase().replace(/(\d),(\d)/g, "$1.$2").replace(/\s+/g, " ");
  const m = s.match(/^(-?\d*\.?\d+)\s*(mm|cm|m|metres?|meters?)?$/);
  if (!m) return null;
  const v = parseFloat(m[1]);
  if (!Number.isFinite(v)) return null;
  const u = m[2] ?? "m";
  return u === "mm" ? v / 1000 : u === "cm" ? v / 100 : v;
}

/** 3.456 -> "3.46 m". */
export function formatMetres(m: number, decimals = 2): string {
  return `${m.toFixed(decimals)} m`;
}

/** Parses a typed length in the workspace's units and returns feet (the measuring unit). Imperial also takes 12.5. */
export function parseLengthToFeet(input: string, units: LengthUnits): number | null {
  const t = input.trim();
  if (!t) return null;
  if (units === "metric") {
    // A metric workspace can still type feet and inches off an imperial drawing (13'-6").
    const ftIn = /['"]/.test(t) ? parseFeetInches(t) : null;
    if (ftIn != null) return ftIn;
    const m = parseMetres(t);
    return m == null ? null : metresToFeet(m);
  }
  return parseFeetInches(t) ?? (/^\d+(\.\d+)?$/.test(t) ? parseFloat(t) : null);
}

/** A length in feet shown in the workspace's units: 13'-6" or 4.11 m. */
export function formatLengthFromFeet(feet: number, units: LengthUnits, denominator = 16): string {
  return units === "metric" ? formatMetres(feetToMetres(feet)) : formatFeetInches(feet, denominator);
}
