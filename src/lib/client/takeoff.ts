// Takeoff workspace model for the estimator desk: takeoff items (what gets delivered), measurements drawn on the sheet,
// and the drawing scale. Geometry is stored in "sheet units": PDF points of the page as displayed when the page size is
// known (so the printed scale applies directly), otherwise image pixels (then the scale must be calibrated).
// Pure functions plus localStorage persistence, so a reload never loses an estimator's work.
import type { QuantityInput, TakeoffSuggestion } from "@/lib/types";
import { formatFeetInches, polygonAreaPx, polylineLengthPx, round, type Pt } from "@/lib/takeoff/geometry";
import { parseScale, type ParsedScale } from "@/lib/takeoff/scale";
import { qty } from "./format";

export type { Pt };

export type Tool = "pan" | "length" | "area" | "count" | "calibrate";
export type MeasureKind = "length" | "area" | "count";
export type ItemUnit = "LF" | "SF" | "EA" | "BOARDS" | "GAL" | "LB";
export const UNITS: ItemUnit[] = ["LF", "SF", "EA", "BOARDS", "GAL", "LB"];

export const UNIT_LABELS: Record<ItemUnit, string> = {
  LF: "linear feet",
  SF: "square feet",
  EA: "each",
  BOARDS: "boards",
  GAL: "gallons",
  LB: "pounds",
};

/** Unit a drawing tool produces. */
export const KIND_UNIT: Record<MeasureKind, ItemUnit> = { length: "LF", area: "SF", count: "EA" };
export const UNIT_KIND: Partial<Record<string, MeasureKind>> = { LF: "length", SF: "area", EA: "count" };

export type Space = { w: number; h: number; unit: "pt" | "px" };

/** One line of the delivered takeoff. Measured items add up their shapes; typed items carry their own number. */
export type TakeoffItem = {
  id: string;
  name: string;
  unit: string;
  mode: "measured" | "typed";
  qty: number | null; // typed items only
  source: "ai" | "estimator";
  color: string;
  basis?: string | null; // where the number or the item came from (AI basis, calculator rule)
  confidence?: TakeoffSuggestion["confidence"] | null;
  fromSuggestion?: boolean;
  group?: string | null; // calculator lines share a group so a re-run replaces them
};

export type Measurement = { id: string; itemId: string; kind: MeasureKind; points: Pt[] };

export type ScaleSetting =
  | { mode: "printed" }
  | { mode: "preset"; text: string }
  | { mode: "calibrated"; feetPerUnit: number; refFeet: number; refUnits: number; spaceUnit: Space["unit"] };

export type TakeoffState = {
  v: 1;
  items: TakeoffItem[];
  measurements: Measurement[];
  scale: ScaleSetting;
  activeItemId: string | null;
  updatedAt: number;
};

export const emptyTakeoff = (): TakeoffState => ({
  v: 1,
  items: [],
  measurements: [],
  scale: { mode: "printed" },
  activeItemId: null,
  updatedAt: 0,
});

// ---------- ids and colors ----------

export function newId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Strong colors that stay readable on black-and-white drawings. */
export const ITEM_COLORS = ["#1f5fd1", "#d9480f", "#2b8a3e", "#ae3ec9", "#c2255c", "#0b7285", "#b35c00", "#5f3dc4"];

export function nextColor(items: TakeoffItem[]) {
  const used = new Map<string, number>();
  for (const i of items) used.set(i.color, (used.get(i.color) ?? 0) + 1);
  let best = ITEM_COLORS[0];
  let min = Infinity;
  for (const c of ITEM_COLORS) {
    const n = used.get(c) ?? 0;
    if (n < min) {
      min = n;
      best = c;
    }
  }
  return best;
}

// ---------- scale ----------

/** Common drawing scales, smallest first. */
export const SCALE_PRESETS = [
  `1/16" = 1'-0"`,
  `3/32" = 1'-0"`,
  `1/8" = 1'-0"`,
  `3/16" = 1'-0"`,
  `1/4" = 1'-0"`,
  `3/8" = 1'-0"`,
  `1/2" = 1'-0"`,
  `3/4" = 1'-0"`,
  `1" = 1'-0"`,
  `1 1/2" = 1'-0"`,
  `3" = 1'-0"`,
  `1" = 10'-0"`,
  `1" = 20'-0"`,
  `1" = 30'-0"`,
  `1" = 40'-0"`,
  `1" = 50'-0"`,
  `1" = 100'-0"`,
];

export type ResolvedScale = {
  feetPerUnit: number | null;
  /** "1/8" = 1'-0"" or "Calibrated: 24'-6" over 196 pt" */
  label: string;
  source: "title block" | "picked" | "calibrated" | null;
  parsed: ParsedScale | null;
  /** Why there is no usable scale, in plain words. */
  problem: string | null;
};

export function resolveScale(setting: ScaleSetting, printedText: string | null, space: Space | null): ResolvedScale {
  if (setting.mode === "calibrated") {
    if (space && setting.spaceUnit !== space.unit)
      return { feetPerUnit: null, label: "Calibration out of date", source: null, parsed: null, problem: "The drawing changed since the calibration. Calibrate again." };
    return {
      feetPerUnit: setting.feetPerUnit,
      label: `Calibrated on ${formatFeetInches(setting.refFeet)}`,
      source: "calibrated",
      parsed: null,
      problem: null,
    };
  }
  const text = setting.mode === "preset" ? setting.text : printedText;
  const parsed = parseScale(text);
  const source = setting.mode === "preset" ? "picked" : "title block";
  if (!parsed) {
    return {
      feetPerUnit: null,
      label: text ? `"${text}"` : "No scale",
      source: null,
      parsed: null,
      problem: text
        ? `The title block says "${text}", which is not a single scale. Pick the scale of the plan you measure, or calibrate on a dimension.`
        : "The title block has no scale. Pick one, or calibrate on a dimension you can read.",
    };
  }
  if (!space || space.unit !== "pt") {
    return {
      feetPerUnit: null,
      label: parsed.text,
      source,
      parsed,
      problem: "The page size of this drawing is unknown, so the printed scale cannot be applied. Calibrate on a dimension.",
    };
  }
  return { feetPerUnit: parsed.feetPerPoint, label: parsed.text, source, parsed, problem: null };
}

// ---------- measuring ----------

export function measurementValue(m: Measurement, feetPerUnit: number | null): number | null {
  if (m.kind === "count") return 1;
  if (feetPerUnit == null) return null;
  if (m.kind === "length") return polylineLengthPx(m.points) * feetPerUnit;
  return polygonAreaPx(m.points) * feetPerUnit * feetPerUnit;
}

export function itemMeasurements(state: TakeoffState, itemId: string) {
  return state.measurements.filter((m) => m.itemId === itemId);
}

/** Quantity of one item: typed number, or the sum of its shapes (null when the scale is missing). */
export function itemQty(item: TakeoffItem, state: TakeoffState, feetPerUnit: number | null): number | null {
  if (item.mode === "typed") return item.qty;
  const ms = itemMeasurements(state, item.id);
  if (!ms.length) return 0;
  let sum = 0;
  for (const m of ms) {
    const v = measurementValue(m, feetPerUnit);
    if (v == null) return null;
    sum += v;
  }
  return sum;
}

/** Rounded the way the quantity is delivered: whole numbers for counts, boards and pounds, 1 decimal otherwise. */
export function deliveredQty(unit: string, value: number) {
  if (unit === "EA" || unit === "BOARDS" || unit === "LB") return Math.round(value);
  return round(value, unit === "GAL" ? 1 : 1);
}

export function formatQty(unit: string, value: number | null) {
  if (value == null) return "–";
  return `${qty(deliveredQty(unit, value), 1)} ${unit}`;
}

/** Label drawn on the sheet next to a shape. */
export function shapeLabel(m: Measurement, feetPerUnit: number | null) {
  const v = measurementValue(m, feetPerUnit);
  if (v == null) return "set scale";
  if (m.kind === "length") return formatFeetInches(v, 2);
  if (m.kind === "area") return `${qty(round(v, 0), 0)} SF`;
  return "";
}

/** Snaps the segment a→b to the nearest 45 degrees (hold Shift): walls are mostly square to the sheet. */
export function orthoSnap(a: Pt, b: Pt): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const step = Math.PI / 4;
  const ang = Math.round(Math.atan2(dy, dx) / step) * step;
  const ux = Math.cos(ang);
  const uy = Math.sin(ang);
  const proj = dx * ux + dy * uy;
  return { x: a.x + ux * proj, y: a.y + uy * proj };
}

/** Area-weighted centroid, for the area label. Falls back to the mean of the points. */
export function centroid(points: Pt[]): Pt {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    const f = p.x * q.y - q.x * p.y;
    a += f;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  if (Math.abs(a) < 1e-9) {
    const n = Math.max(1, points.length);
    return { x: points.reduce((s, p) => s + p.x, 0) / n, y: points.reduce((s, p) => s + p.y, 0) / n };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

// ---------- delivery ----------

export type DeliveryLine = { item: TakeoffItem; qty: number | null; measured: number };

export function deliveryLines(state: TakeoffState, feetPerUnit: number | null): DeliveryLine[] {
  return state.items.map((item) => ({ item, qty: itemQty(item, state, feetPerUnit), measured: itemMeasurements(state, item.id).length }));
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The body of POST /api/sheets/[id]/deliver. Lines without a number (or zero) are left out. */
export function toQuantityInputs(state: TakeoffState, scale: ResolvedScale, space: Space | null): QuantityInput[] {
  const out: QuantityInput[] = [];
  for (const { item, qty: value, measured } of deliveryLines(state, scale.feetPerUnit)) {
    if (value == null || !(value > 0) || !item.name.trim()) continue;
    const shapes = itemMeasurements(state, item.id);
    out.push({
      item: item.name.trim(),
      unit: item.unit,
      qty: deliveredQty(item.unit, value),
      source: item.source,
      meta: {
        method: item.mode === "measured" ? "measured on the sheet" : item.source === "ai" ? "read from the sheet text" : "entered by the estimator",
        basis: item.basis ?? null,
        confidence: item.confidence ?? null,
        ...(item.mode === "measured"
          ? {
              shapes: measured,
              scale: scale.label,
              scaleSource: scale.source,
              space: space ? { w: r2(space.w), h: r2(space.h), unit: space.unit } : null,
              geometry: shapes.slice(0, 200).map((m) => ({ kind: m.kind, points: m.points.map((p) => [r2(p.x), r2(p.y)]) })),
            }
          : {}),
      },
    });
  }
  return out;
}

// ---------- persistence ----------

const key = (sheetId: string) => `sheetline:takeoff:${sheetId}`;

export function loadTakeoff(sheetId: string): TakeoffState {
  if (typeof window === "undefined") return emptyTakeoff();
  try {
    const raw = window.localStorage.getItem(key(sheetId));
    if (!raw) return emptyTakeoff();
    const s = JSON.parse(raw) as Partial<TakeoffState>;
    if (s.v !== 1 || !Array.isArray(s.items) || !Array.isArray(s.measurements)) return emptyTakeoff();
    return {
      v: 1,
      items: s.items,
      measurements: s.measurements.filter((m) => Array.isArray(m.points)),
      scale: s.scale ?? { mode: "printed" },
      activeItemId: s.activeItemId ?? null,
      updatedAt: s.updatedAt ?? 0,
    };
  } catch {
    return emptyTakeoff();
  }
}

export function saveTakeoff(sheetId: string, state: TakeoffState) {
  try {
    window.localStorage.setItem(key(sheetId), JSON.stringify(state));
  } catch {
    // Storage full or blocked (private mode): the work stays in memory for this visit.
  }
}

// ---------- AI suggestions ----------

/** Text tokens in an AI basis that look like tags on the drawing ("101A", "B2", "W-3"), for "Find on sheet". */
export function tagTokens(basis: string): string[] {
  const after = basis.includes(":") ? basis.slice(basis.indexOf(":") + 1) : basis;
  const raw = after.split(/[,;]|\s+and\s+/i).map((t) => t.trim().replace(/[.)]+$/, "").replace(/^\(+/, ""));
  const out = new Set<string>();
  for (const t of raw) {
    if (!t || t.length > 8 || /\s/.test(t)) continue;
    if (!/\d/.test(t) && !/^[A-Z]{1,2}$/.test(t)) continue;
    out.add(t);
  }
  return [...out];
}
