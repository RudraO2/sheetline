// Drawing scale parsing. Pure (browser + Node).
//
// Architectural:  1/8" = 1'-0"   -> 1 paper inch = 8 real feet
// Engineering:    1" = 20'-0"    -> 1 paper inch = 20 real feet
// Metric ratio:   1:100          -> 1 paper unit = 100 real units
// A PDF point is 1/72 of a paper inch, so feetPerPoint = feetPerPaperInch / 72.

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
};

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
const FULL_RE = /^(?:scale\s*:?\s*)?full(?:\s+size)?$/i;

function fmtNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10000) / 10000);
}

function make(text: string, kind: ParsedScale["kind"], ratio: number): ParsedScale | null {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 100000) return null;
  const feetPerPaperInch = ratio / 12;
  return { text, kind, ratio, feetPerPaperInch, feetPerPoint: feetPerPaperInch / 72 };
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
    if (r >= 1) return make(`1:${r}`, "metric", r);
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
  return /^(?:scale\s*:?\s*)?1\s*:\s*\d{1,5}$/i.test(s);
}

/** Converts a measured paper distance in PDF points to real feet. */
export function pointsToFeet(points: number, scale: ParsedScale): number {
  return points * scale.feetPerPoint;
}
