// Automatic takeoff lines: turns Claude's partitions (linear feet per wall type), counts and areas into quantity lines,
// and derives gypsum board, studs, track and paint from them with the drywall calculator (src/lib/takeoff/drywall.ts).
// Pure (browser + Node): the server builds the lines after Claude's run, and the review desk re-derives the dependent
// lines when the reviewer corrects a length or the wall height.
//
// Units follow the customer's workspace: imperial (LF, SF, gallons, 4x8 ft boards, studs at 16 in) or metric (m, m²,
// litres, 1200 mm boards, studs at 600 mm). Every function takes `units` (default imperial, so imperial runs are
// unchanged); heights and lengths passed in are in that system's length unit (feet or metres).
import { calculateDrywall, calculateDrywallMetric, calculatePaint, calculatePaintMetric, type BoardSize, type MetricBoardSize } from "./drywall";

export type Units = "imperial" | "metric";

/** Wall height used when the sheet gives none. Stated on every line that depends on it, so the reviewer checks it. */
export const DEFAULT_WALL_HEIGHT_FT = 10;
/** Metric default: 2.7 m, a common commercial partition height (stated on every line, like the 10 ft default). */
export const DEFAULT_WALL_HEIGHT_M = 2.7;

export const M_PER_FT = 0.3048;

/** Length unit codes of a unit system. */
export const LENGTH_UNIT: Record<Units, "LF" | "M"> = { imperial: "LF", metric: "M" };
export const AREA_UNIT: Record<Units, "SF" | "M2"> = { imperial: "SF", metric: "M2" };

export const defaultWallHeight = (units: Units) => (units === "metric" ? DEFAULT_WALL_HEIGHT_M : DEFAULT_WALL_HEIGHT_FT);

export type AutoConfidence = "high" | "medium" | "low";

export type AutoPartition = {
  type: string;
  description: string;
  /** Linear feet. Metric runs fill this too (lengthM / 0.3048), so both are always valid. */
  lengthLf: number;
  /** Metres, on metric runs. */
  lengthM?: number;
  faces: number;
  layersPerFace: number;
  paintFaces: number;
  basis: string;
  confidence: AutoConfidence;
};

export type AutoItem = { item: string; unit: "LF" | "SF" | "EA" | "M" | "M2"; qty: number; category: string; basis: string; confidence: AutoConfidence };

/** What a line's meta holds. `by`, `basis` and `original` are the audit trail the desk and the customer see. */
export type AutoLineMeta = {
  by: "claude" | "reviewer";
  model?: string | null;
  basis: string;
  confidence?: AutoConfidence | null;
  category?: string;
  /** Partition lines: the inputs the derived lines are worked out from. */
  partition?: { type: string; faces: number; layersPerFace: number; paintFaces: number };
  /** Derived lines: which partition (or "paint" for the paint totals) and which quantity. */
  derived?: boolean;
  derivedFrom?: string;
  calc?: "board_sf" | "boards" | "studs" | "track" | "paint_sf" | "primer" | "finish";
  wallHeightFt?: number;
  /** Metric lines: the wall height in metres the line was worked out with. */
  wallHeightM?: number;
  units?: Units;
  edited?: boolean;
  original?: { item: string; unit: string; qty: number } | null;
  [k: string]: unknown;
};

export type AutoLine = { item: string; unit: string; qty: number; source: "ai" | "estimator"; meta: AutoLineMeta };

export function boardSizeFor(heightFt: number): BoardSize {
  if (heightFt <= 8) return "4x8";
  if (heightFt <= 10) return "4x10";
  return "4x12";
}

export function boardSizeForM(heightM: number): MetricBoardSize {
  if (heightM <= 2.4) return "1200x2400";
  if (heightM <= 2.7) return "1200x2700";
  return "1200x3000";
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Partition length in the run's units. */
const lengthIn = (p: { lengthLf: number; lengthM?: number }, units: Units) => (units === "metric" ? (p.lengthM ?? p.lengthLf * M_PER_FT) : p.lengthLf);

export const partitionItem = (p: Pick<AutoPartition, "type" | "description">) =>
  p.description && p.description.toLowerCase() !== p.type.toLowerCase() ? `${p.type}: ${p.description}` : p.type;

/** Board, stud and track lines for one partition type at a wall height. */
export function derivePartitionLines(
  p: { type: string; lengthLf: number; lengthM?: number; faces: number; layersPerFace: number },
  heightFt: number,
  model: string | null,
  heightNote: string,
  units: Units = "imperial",
  boardWord = "plasterboard",
): AutoLine[] {
  if (units === "metric") return derivePartitionLinesMetric(p, heightFt, model, heightNote, boardWord);
  if (!(p.lengthLf > 0) || !(heightFt > 0)) return [];
  const boardSize = boardSizeFor(heightFt);
  const d = calculateDrywall({ label: p.type, wallLengthFt: p.lengthLf, wallHeightFt: heightFt, faces: p.faces, layersPerFace: p.layersPerFace, boardSize });
  const meta = (calc: AutoLineMeta["calc"], rule: string): AutoLineMeta => ({
    by: "claude",
    model,
    basis: `${rule}. ${heightNote}`,
    derived: true,
    derivedFrom: p.type,
    calc,
    wallHeightFt: heightFt,
    category: "partition",
  });
  const byRule = (needle: string) => d.lines.find((l) => l.item.includes(needle));
  const board = byRule("gypsum board area");
  const boards = byRule("boards");
  const studs = byRule("metal studs");
  const track = byRule("top and bottom track");
  const out: AutoLine[] = [];
  if (board) out.push({ item: board.item, unit: "SF", qty: board.qty, source: "ai", meta: meta("board_sf", board.rule) });
  if (boards) out.push({ item: boards.item, unit: "BOARDS", qty: boards.qty, source: "ai", meta: meta("boards", boards.rule) });
  if (studs) out.push({ item: studs.item, unit: "EA", qty: studs.qty, source: "ai", meta: meta("studs", studs.rule) });
  if (track) out.push({ item: track.item, unit: "LF", qty: track.qty, source: "ai", meta: meta("track", track.rule) });
  return out;
}

/** Metric board, stud and track lines; heightM in metres. */
function derivePartitionLinesMetric(
  p: { type: string; lengthLf: number; lengthM?: number; faces: number; layersPerFace: number },
  heightM: number,
  model: string | null,
  heightNote: string,
  boardWord: string,
): AutoLine[] {
  const L = lengthIn(p, "metric");
  if (!(L > 0) || !(heightM > 0)) return [];
  const boardSize = boardSizeForM(heightM);
  const d = calculateDrywallMetric({ label: p.type, wallLengthM: L, wallHeightM: heightM, faces: p.faces, layersPerFace: p.layersPerFace, boardSize, boardWord });
  const meta = (calc: AutoLineMeta["calc"], rule: string): AutoLineMeta => ({
    by: "claude",
    model,
    basis: `${rule}. ${heightNote}`,
    derived: true,
    derivedFrom: p.type,
    calc,
    wallHeightM: heightM,
    units: "metric",
    category: "partition",
  });
  const [, board, boards] = d.lines;
  const studs = d.lines.find((l) => l.item.includes("metal studs"));
  const track = d.lines.find((l) => l.item.includes("top and bottom track"));
  const out: AutoLine[] = [];
  if (board) out.push({ item: board.item, unit: "M2", qty: board.qty, source: "ai", meta: meta("board_sf", board.rule) });
  if (boards) out.push({ item: boards.item, unit: "BOARDS", qty: boards.qty, source: "ai", meta: meta("boards", boards.rule) });
  if (studs) out.push({ item: studs.item, unit: "EA", qty: studs.qty, source: "ai", meta: meta("studs", studs.rule) });
  if (track) out.push({ item: track.item, unit: "M", qty: track.qty, source: "ai", meta: meta("track", track.rule) });
  return out;
}

/** Metric wall paint totals (m², litres); heightM in metres. */
function derivePaintLinesMetric(parts: { type: string; lengthLf: number; lengthM?: number; paintFaces: number }[], heightM: number, model: string | null, heightNote: string): AutoLine[] {
  const painted = parts.filter((p) => p.paintFaces > 0 && lengthIn(p, "metric") > 0);
  if (!painted.length || !(heightM > 0)) return [];
  const area = r1(painted.reduce((n, p) => n + lengthIn(p, "metric") * heightM * p.paintFaces, 0));
  const paint = calculatePaintMetric({ label: "Wall paint", areaM2: area });
  const how = painted.map((p) => `${p.type} ${r2(lengthIn(p, "metric"))} m x ${p.paintFaces} side${p.paintFaces > 1 ? "s" : ""}`).join(" + ");
  const meta = (calc: AutoLineMeta["calc"], rule: string): AutoLineMeta => ({
    by: "claude",
    model,
    basis: `${rule}. ${heightNote}`,
    derived: true,
    derivedFrom: "paint",
    calc,
    wallHeightM: heightM,
    units: "metric",
    category: "paint",
  });
  const out: AutoLine[] = [{ item: "Wall paint: area to paint", unit: "M2", qty: area, source: "ai", meta: meta("paint_sf", `(${how}) x ${r2(heightM)} m high`) }];
  for (const l of paint.lines.slice(1)) out.push({ item: l.item, unit: l.unit, qty: l.qty, source: "ai", meta: meta(l.item.includes("primer") ? "primer" : "finish", l.rule) });
  return out;
}

/** Wall paint totals (area, primer, finish) over every partition that gets paint. */
export function derivePaintLines(
  parts: { type: string; lengthLf: number; lengthM?: number; paintFaces: number }[],
  heightFt: number,
  model: string | null,
  heightNote: string,
  units: Units = "imperial",
): AutoLine[] {
  if (units === "metric") return derivePaintLinesMetric(parts, heightFt, model, heightNote);
  const painted = parts.filter((p) => p.paintFaces > 0 && p.lengthLf > 0);
  if (!painted.length || !(heightFt > 0)) return [];
  const area = r1(painted.reduce((n, p) => n + p.lengthLf * heightFt * p.paintFaces, 0));
  const paint = calculatePaint({ label: "Wall paint", areaSf: area });
  const how = painted.map((p) => `${p.type} ${r1(p.lengthLf)} LF x ${p.paintFaces} side${p.paintFaces > 1 ? "s" : ""}`).join(" + ");
  const meta = (calc: AutoLineMeta["calc"], rule: string): AutoLineMeta => ({
    by: "claude",
    model,
    basis: `${rule}. ${heightNote}`,
    derived: true,
    derivedFrom: "paint",
    calc,
    wallHeightFt: heightFt,
    category: "paint",
  });
  const out: AutoLine[] = [{ item: "Wall paint: area to paint", unit: "SF", qty: area, source: "ai", meta: meta("paint_sf", `(${how}) x ${r1(heightFt)} ft high`) }];
  for (const l of paint.lines.slice(1)) out.push({ item: l.item, unit: l.unit, qty: l.qty, source: "ai", meta: meta(l.item.includes("primer") ? "primer" : "finish", l.rule) });
  return out;
}

export function heightNote(heightFt: number, defaulted: boolean, basis: string | null, units: Units = "imperial") {
  if (units === "metric")
    return defaulted
      ? `Wall height ${r2(heightFt)} m is our default: the sheet gives none${basis ? ` (${basis.replace(/\.$/, "")})` : ""}. Check it.`
      : `Wall height ${r2(heightFt)} m${basis ? `: ${basis.replace(/\.$/, "")}` : ""}.`;
  return defaulted
    ? `Wall height ${r1(heightFt)} ft is our default: the sheet gives none${basis ? ` (${basis.replace(/\.$/, "")})` : ""}. Check it.`
    : `Wall height ${r1(heightFt)} ft${basis ? `: ${basis.replace(/\.$/, "")}` : ""}.`;
}

/** Every quantity line of an automatic takeoff, in table order: partitions with their derived lines, paint, then items. */
export function buildAutoLines(t: {
  partitions: AutoPartition[];
  items: AutoItem[];
  wallHeightFt: number | null;
  wallHeightBasis: string | null;
  model: string | null;
  /** Default imperial. Metric: partitions carry lengthM, wallHeightM is the height, lines are in m, m², L. */
  units?: Units;
  wallHeightM?: number | null;
  /** Board word for metric line names ("plasterboard" in the UK). */
  boardWord?: string;
}): { lines: AutoLine[]; wallHeightFt: number; wallHeightM: number; defaulted: boolean; units: Units } {
  const units: Units = t.units ?? "imperial";
  const metric = units === "metric";
  const given = metric ? (t.wallHeightM ?? (t.wallHeightFt != null ? r2(t.wallHeightFt * M_PER_FT) : null)) : t.wallHeightFt;
  const defaulted = given === null || given === undefined;
  const H = given ?? defaultWallHeight(units);
  const note = heightNote(H, defaulted, t.wallHeightBasis, units);
  const lines: AutoLine[] = [];
  for (const p of t.partitions) {
    lines.push({
      item: partitionItem(p),
      unit: LENGTH_UNIT[units],
      qty: metric ? r2(lengthIn(p, units)) : r1(p.lengthLf),
      source: "ai",
      meta: {
        by: "claude",
        model: t.model,
        basis: p.basis,
        confidence: p.confidence,
        category: "partition",
        partition: { type: p.type, faces: p.faces, layersPerFace: p.layersPerFace, paintFaces: p.paintFaces },
        ...(metric ? { units } : {}),
      },
    });
    lines.push(...derivePartitionLines(p, H, t.model, note, units, t.boardWord));
  }
  lines.push(...derivePaintLines(t.partitions, H, t.model, note, units));
  for (const i of t.items) {
    lines.push({ item: i.item, unit: i.unit, qty: i.qty, source: "ai", meta: { by: "claude", model: t.model, basis: i.basis, confidence: i.confidence, category: i.category, ...(metric ? { units } : {}) } });
  }
  return { lines, wallHeightFt: metric ? r2(H / M_PER_FT) : H, wallHeightM: metric ? H : r2(H * M_PER_FT), defaulted, units };
}

/**
 * Re-derives board, stud, track and paint lines from the partition lines as they are now (after the reviewer changed a
 * length or the wall height). Derived lines the reviewer typed over by hand are kept as they are.
 */
export function rederiveLines<L extends { item: string; unit: string; qty: number; meta?: Record<string, unknown> | null }>(
  lines: L[],
  heightFt: number,
  make: (l: AutoLine) => L,
  note: string,
  units: Units = "imperial",
  boardWord?: string,
): L[] {
  const meta = (l: L) => (l.meta ?? {}) as AutoLineMeta;
  const metric = units === "metric";
  const parts = lines
    .filter((l) => meta(l).partition && l.unit === LENGTH_UNIT[units])
    .map((l) => {
      const v = Number(l.qty) || 0;
      return { ...meta(l).partition!, lengthLf: metric ? v / M_PER_FT : v, ...(metric ? { lengthM: v } : {}) };
    });
  const fresh = new Map<string, AutoLine>();
  for (const p of parts) for (const d of derivePartitionLines(p, heightFt, null, note, units, boardWord)) fresh.set(`${d.meta.derivedFrom}|${d.meta.calc}`, d);
  for (const d of derivePaintLines(parts, heightFt, null, note, units)) fresh.set(`${d.meta.derivedFrom}|${d.meta.calc}`, d);
  return lines.map((l) => {
    const m = meta(l);
    if (!m.derived || m.edited) return l;
    const d = fresh.get(`${m.derivedFrom}|${m.calc}`);
    if (!d) return l;
    const changed = d.qty !== Number(l.qty);
    const next = make({ ...d, meta: { ...m, basis: d.meta.basis, ...(metric ? { wallHeightM: heightFt } : { wallHeightFt: heightFt }) } });
    return changed ? { ...next, meta: { ...(next.meta ?? {}), rederived: true } } : next;
  });
}
