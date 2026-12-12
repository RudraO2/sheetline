// Drawing scale parsing. Pure (browser + Node).
//
// Architectural:  1/8" = 1'-0"   -> 1 paper inch = 8 real feet
// Engineering:    1" = 20'-0"    -> 1 paper inch = 20 real feet
// Metric ratio:   1:100          -> 1 paper unit = 100 real units
// A PDF point is 1/72 of a paper inch, so feetPerPoint = feetPerPaperInch / 72.
// Metric ratios are unitless, so 1:100 works on a PDF of the intended paper size the same way. A metric note often names
// the paper it is drawn for ("1:100 @ A1"); when the PDF page is a different ISO size (an A1 drawing saved as A3), the
// printed ratio no longer holds on the page, and scaleForPage() corrects it from the page size.

export type ParsedScale = {
  /** Normalized display text, e.g. 1/8" = 1'-0" */
  text: string;
  kind: "architectural" | "engineering" | "metric" | "full";
  /** Real length / paper length, e.g. 96 for 1/8" = 1'-0". */
  ratio: number;
  /** Real feet per paper inch. */
  feetPerPaperInch: number;
  /** Real feet per PDF point (1 pt = 1/72 paper inch). */
  feetPerPoint: number;
  /** Real metres per PDF point (feetPerPoint x 0.3048). */
  metresPerPoint: number;
  /** ISO paper size the scale is drawn for ("1:100 @ A1"), when the note names one. */
  paper?: PaperSize | null;
};

export type PaperSize = "A0" | "A1" | "A2" | "A3" | "A4";

/** ISO 216 paper sizes in millimetres, short side x long side. */
export const PAPER_MM: Record<PaperSize, [number, number]> = { A0: [841, 1189], A1: [594, 841], A2: [420, 594], A3: [297, 420], A4: [210, 297] };

const MM_PER_PT = 25.4 / 72;
const FT_TO_M = 0.3048;

const NO_SCALE_RE = /^(?:scale\s*:?\s*)?(n\.?\s*t\.?\s*s\.?|not\s+to\s+scale|as\s+(?:indicated|noted|shown)|varies|none|no\s+scale)$/i;

/** Replaces typographic quotes and primes with plain ' and ". */
export function normalizeQuotes(s: string): string {
  return s
    .replace(/[″“”„ʺ˝〃]/g, '"')
    .replace(/[′‘’‛ʹʼ`´]/g, "'")
    .replace(/''/g, '"');
}

/** "1 1/2", "1-1/2", "3/16", "3", ".25" -> number */
export function parseMixedNumber(s: string): number | null {
  const t = s.trim();
  let m = t.match(/^(\d+)[\s-]+(\d+)\/(\d+)$/);
  if (m) return +m[3] === 0 ? null : +m[1] + +m[2] / +m[3];
  m = t.match(/^(\d+)\/(\d+)$/);
  if (m) return +m[2] === 0 ? null : +m[1] / +m[2];
  m = t.match(/^(\d*\.?\d+)$/);
  if (m) return +m[1];
  return null;
}

const PAPER = String.raw`(\d+[\s-]+\d+\/\d+|\d+\/\d+|\d*\.\d+|\d+)\s*(?:"|in(?:ch(?:es)?)?\.?)?`;
const REAL = String.raw`(\d+(?:\.\d+)?)\s*(?:'|ft\.?|feet|foot)\s*(?:-?\s*(\d+[\s-]+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)\s*(?:"|in(?:ch(?:es)?)?\.?)?)?`;
const ARCH_RE = new RegExp(String.raw`${PAPER}\s*=\s*${REAL}`, "i");
const METRIC_RE = /(?:^|[^\d/])1\s*:\s*(\d{1,5})(?!\s*\d)/;
const PAPER_RE = /(?:@|\bat\b|\bon\b|\()\s*(A[0-4])\b/i;
const FULL_RE = /^(?:scale\s*:?\s*)?full(?:\s+size)?$/i;

function fmtNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10000) / 10000);
}

function make(text: string, kind: ParsedScale["kind"], ratio: number, paper: PaperSize | null = null): ParsedScale | null {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 100000) return null;
  const feetPerPaperInch = ratio / 12;
  const feetPerPoint = feetPerPaperInch / 72;
  return { text, kind, ratio, feetPerPaperInch, feetPerPoint, metresPerPoint: feetPerPoint * FT_TO_M, ...(paper ? { paper } : {}) };
}

/** True for scales written in feet and inches (the drawing's own units are imperial). */
export function isImperialScale(s: ParsedScale | null | undefined): boolean {
  return !!s && (s.kind === "architectural" || s.kind === "engineering");
}

/** The ISO A size a page is, within 3% on both sides (either orientation). null for other sizes (ANSI, ARCH). */
export function paperSizeOf(pageWidthPt: number, pageHeightPt: number): PaperSize | null {
  const a = Math.min(pageWidthPt, pageHeightPt) * MM_PER_PT;
  const b = Math.max(pageWidthPt, pageHeightPt) * MM_PER_PT;
  for (const [k, [w, h]] of Object.entries(PAPER_MM) as [PaperSize, [number, number]][]) {
    if (Math.abs(a - w) / w < 0.03 && Math.abs(b - h) / h < 0.03) return k;
  }
  return null;
}

/**
 * The scale as it applies on this PDF page. A note like "1:100 @ A1" on a page that is not A1 (an A1 sheet saved or
 * printed as A3) is rescaled by the ratio of the paper sizes, so measuring the page still gives real lengths.
 * Pages of the intended size, scales without a paper size and imperial scales are returned unchanged.
 */
export function scaleForPage(s: ParsedScale, pageWidthPt: number | null | undefined, pageHeightPt: number | null | undefined): ParsedScale {
  if (!s.paper || !(Number(pageWidthPt) > 0) || !(Number(pageHeightPt) > 0)) return s;
  const pageLongMm = Math.max(pageWidthPt!, pageHeightPt!) * MM_PER_PT;
  const intendedLongMm = PAPER_MM[s.paper][1];
  const f = intendedLongMm / pageLongMm;
  if (Math.abs(f - 1) < 0.03) return s;
  const onPage = paperSizeOf(pageWidthPt!, pageHeightPt!);
  const ratio = s.ratio * f;
  const shown = Math.round(ratio);
  const adjusted = make(`${s.text} (page is ${onPage ?? `${Math.round(pageLongMm)} mm long`}, so 1:${shown} as printed)`, s.kind, ratio, s.paper);
  return adjusted ?? s;
}

/** Parses a scale note. Returns null for NTS / "As indicated" / unreadable text. */
export function parseScale(input: string | null | undefined): ParsedScale | null {
  if (!input) return null;
  const s = normalizeQuotes(input).replace(/\s+/g, " ").trim();
  if (!s || NO_SCALE_RE.test(s)) return null;
  if (FULL_RE.test(s)) return make("Full size", "full", 1);

  const a = s.match(ARCH_RE);
  if (a) {
    const paperIn = parseMixedNumber(a[1]);
    const feet = parseFloat(a[2]);
    const inches = a[3] ? parseMixedNumber(a[3]) ?? 0 : 0;
    if (paperIn && paperIn > 0) {
      const realIn = feet * 12 + inches;
      if (realIn <= 0) return null;
      const ratio = realIn / paperIn;
      // An inch mark must be present on the paper side unless the real side clearly has feet.
      const kind: ParsedScale["kind"] = ratio === 1 ? "full" : paperIn >= 1 && inches === 0 && feet >= 10 ? "engineering" : "architectural";
      const paperText = a[1].replace(/-/g, " ").replace(/\s+/g, " ").trim();
      const realText = inches ? `${fmtNumber(feet)}'-${a[3]!.replace(/\s+/g, " ").trim()}"` : `${fmtNumber(feet)}'-0"`;
      return make(`${paperText}" = ${realText}`, kind, ratio);
    }
  }
  // "1 inch = 20 feet" style is covered above. Metric last, so 1:100 inside other text is not mistaken.
  const m = s.match(METRIC_RE);
  if (m) {
    const r = parseInt(m[1], 10);
    const p = s.match(PAPER_RE);
    const paper = p ? (p[1].toUpperCase() as PaperSize) : null;
    if (r >= 1) return make(paper ? `1:${r} @ ${paper}` : `1:${r}`, "metric", r, paper);
  }
  return null;
}

/** True when the text is a scale note, including "As indicated" and NTS (which parse to null). */
export function looksLikeScale(input: string): boolean {
  const s = normalizeQuotes(input).replace(/\s+/g, " ").trim();
  if (s.length > 40) return false;
  if (NO_SCALE_RE.test(s) || FULL_RE.test(s)) return true;
  if (ARCH_RE.test(s)) {
    // Reject plain dimensions like 4' - 6" (no '=')
    return /=/.test(s);
  }
  return /^(?:scale\s*:?\s*)?1\s*:\s*\d{1,5}(?:\s*(?:@|at|on)\s*A[0-4]|\s*\(A[0-4]\))?$/i.test(s);
}

/** Converts a measured paper distance in PDF points to real metres. */
export function pointsToMetres(points: number, scale: ParsedScale): number {
  return points * scale.metresPerPoint;
}

/** Converts a measured paper distance in PDF points to real feet. */
export function pointsToFeet(points: number, scale: ParsedScale): number {
  return points * scale.feetPerPoint;
}
