// Takeoff workspace model for the estimator desk: takeoff items (what gets delivered), measurements drawn on the sheet,
// and the drawing scale. Geometry is stored in "sheet units": PDF points of the page as displayed when the page size is
// known (so the printed scale applies directly), otherwise image pixels (then the scale must be calibrated).
// Pure functions plus localStorage persistence, so a reload never loses an estimator's work.
import type { QuantityCalc, QuantityInput, QuantityView, TakeoffSuggestion } from "@/lib/types";
import { heightNote, rederiveLines } from "@/lib/takeoff/auto";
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
  /** Set on lines Claude produced: its original value (kept as the audit when the reviewer changes the line). */
  ai?: AiOrigin | null;
};

export type AiOrigin = {
  original: { item: string; unit: string; qty: number };
  model: string | null;
  basis: string | null;
  confidence: TakeoffSuggestion["confidence"] | null;
  calc: QuantityCalc | null;
  /** Re-worked out from a corrected length or wall height (not typed over). */
  rederived?: boolean;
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
  /** ai.finishedAt of the Claude run the Claude lines were loaded from (a newer run reloads them). */
  aiSeed?: string | null;
  /** Wall height the derived lines use (from Claude, or corrected by the reviewer). */
  wallHeightFt?: number | null;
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
    const delivered = deliveredQty(item.unit, value);
    const edited = isEdited(item, delivered);
    out.push({
      item: item.name.trim(),
      unit: item.unit,
      qty: delivered,
      // Claude's line stays "ai" until the reviewer changes it; then it is the reviewer's line, with Claude's value kept.
      source: item.ai ? (edited ? "estimator" : "ai") : item.source,
      meta: {
        by: item.ai ? "claude" : "reviewer",
        ...(item.ai
          ? { model: item.ai.model, edited, original: edited ? item.ai.original : null, rederived: item.ai.rederived ?? false, ...(item.ai.calc ?? {}) }
          : {}),
        method: item.ai
          ? edited
            ? item.mode === "measured"
              ? "taken off by Claude, re-measured by the reviewer"
              : "taken off by Claude, changed by the reviewer"
            : "taken off by Claude, checked by the reviewer"
          : item.mode === "measured"
            ? "measured on the sheet"
            : item.source === "ai"
              ? "read from the sheet text"
              : "entered by the estimator",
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

// ---------- Claude's takeoff in the review table ----------

const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.051, Math.abs(b) * 0.0005);

/** True when the reviewer changed a Claude line: name, unit, number, or re-measured it on the sheet. */
export function isEdited(item: TakeoffItem, value: number | null = item.qty): boolean {
  if (!item.ai) return false;
  const o = item.ai.original;
  if (item.mode === "measured") return true;
  if (item.name.trim() !== o.item.trim() || item.unit !== o.unit) return true;
  return value == null || !near(value, o.qty);
}

/**
 * Loads Claude's lines (the sheet's stored quantities) into the working copy. Lines the reviewer added by hand stay;
 * Claude lines from an earlier run are replaced. Runs once per Claude run (state.aiSeed).
 */
export function seedFromAi(state: TakeoffState, quantities: QuantityView[], run: { finishedAt: string | null; wallHeightFt: number | null }): TakeoffState {
  const fromClaude = quantities.filter((q) => q.by === "claude");
  if (!fromClaude.length || !run.finishedAt || state.aiSeed === run.finishedAt) return state;
  const kept = state.items.filter((i) => !i.ai);
  const added: TakeoffItem[] = [];
  for (const q of fromClaude) {
    const original = q.original ?? { item: q.item, unit: q.unit, qty: q.qty };
    added.push({
      id: newId(),
      name: q.item,
      unit: q.unit,
      mode: "typed",
      qty: q.qty,
      source: "ai",
      color: nextColor([...kept, ...added]),
      basis: q.basis ?? null,
      confidence: q.confidence ?? null,
      ai: { original, model: q.model ?? null, basis: q.basis ?? null, confidence: q.confidence ?? null, calc: q.calc ?? null },
    });
  }
  const keptIds = new Set(kept.map((i) => i.id));
  return {
    ...state,
    items: [...added, ...kept],
    measurements: state.measurements.filter((m) => keptIds.has(m.itemId)),
    activeItemId: state.activeItemId && keptIds.has(state.activeItemId) ? state.activeItemId : null,
    aiSeed: run.finishedAt,
    wallHeightFt: run.wallHeightFt ?? state.wallHeightFt ?? null,
  };
}

/**
 * Re-works out boards, studs, track and paint from the partition lengths as they are now and the wall height.
 * Derived lines the reviewer typed over stay as typed. Measured partition lengths use the measured value.
 */
export function rederiveItems(
  state: TakeoffState,
  feetPerUnit: number | null,
  heightFt: number,
  heightBasis: string | null,
  /** Metric: heightFt is in metres and Claude's lines are in m and m². */
  units: "imperial" | "metric" = "imperial",
  boardWord?: string,
): TakeoffItem[] {
  const metric = units === "metric";
  if (!(heightFt > 0)) return state.items;
  const lines = state.items.map((i) => {
    const value = itemQty(i, state, feetPerUnit);
    const calc = i.ai?.calc ?? null;
    const typedOver = !!i.ai && !!calc?.derived && i.mode === "typed" && !i.ai.rederived && isEdited(i);
    return { item: i.name, unit: i.unit, qty: value ?? 0, meta: { ...(calc ?? {}), partition: i.ai && calc?.partition ? calc.partition : undefined, edited: typedOver } as Record<string, unknown> };
  });
  const note = heightNote(heightFt, false, heightBasis, units);
  const next = rederiveLines(lines, heightFt, (l) => ({ item: l.item, unit: l.unit, qty: l.qty, meta: l.meta as Record<string, unknown> }), note, units, boardWord);
  return state.items.map((i, k) => {
    const n = next[k];
    if (!i.ai?.calc?.derived || n === lines[k] || !n) return i;
    const prevHeight = metric ? i.ai.calc.wallHeightM : i.ai.calc.wallHeightFt;
    if (near(Number(n.qty), Number(i.qty ?? NaN)) && (prevHeight ?? heightFt) === heightFt) return i;
    const basis = typeof n.meta?.basis === "string" ? (n.meta.basis as string) : i.basis;
    return { ...i, qty: Number(n.qty), basis, ai: { ...i.ai, rederived: true, calc: { ...i.ai.calc, ...(metric ? { wallHeightM: heightFt } : { wallHeightFt: heightFt }) } } };
  });
}

export type { QuantityCalc };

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
      aiSeed: s.aiSeed ?? null,
      wallHeightFt: s.wallHeightFt ?? null,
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
