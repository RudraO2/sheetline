// Automatic takeoff lines: turns Claude's partitions (linear feet per wall type), counts and areas into quantity lines,
// and derives gypsum board, studs, track and paint from them with the drywall calculator (src/lib/takeoff/drywall.ts).
// Pure (browser + Node): the server builds the lines after Claude's run, and the review desk re-derives the dependent
// lines when the reviewer corrects a length or the wall height.
import { calculateDrywall, calculatePaint, type BoardSize } from "./drywall";

/** Wall height used when the sheet gives none. Stated on every line that depends on it, so the reviewer checks it. */
export const DEFAULT_WALL_HEIGHT_FT = 10;

export type AutoConfidence = "high" | "medium" | "low";

export type AutoPartition = {
  type: string;
  description: string;
  lengthLf: number;
  faces: number;
  layersPerFace: number;
  paintFaces: number;
  basis: string;
  confidence: AutoConfidence;
};

export type AutoItem = { item: string; unit: "LF" | "SF" | "EA"; qty: number; category: string; basis: string; confidence: AutoConfidence };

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

const r1 = (n: number) => Math.round(n * 10) / 10;

export const partitionItem = (p: Pick<AutoPartition, "type" | "description">) =>
  p.description && p.description.toLowerCase() !== p.type.toLowerCase() ? `${p.type}: ${p.description}` : p.type;

/** Board, stud and track lines for one partition type at a wall height. */
export function derivePartitionLines(p: { type: string; lengthLf: number; faces: number; layersPerFace: number }, heightFt: number, model: string | null, heightNote: string): AutoLine[] {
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

/** Wall paint totals (area, primer, finish) over every partition that gets paint. */
export function derivePaintLines(parts: { type: string; lengthLf: number; paintFaces: number }[], heightFt: number, model: string | null, heightNote: string): AutoLine[] {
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

export function heightNote(heightFt: number, defaulted: boolean, basis: string | null) {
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
}): { lines: AutoLine[]; wallHeightFt: number; defaulted: boolean } {
  const defaulted = t.wallHeightFt === null;
  const H = t.wallHeightFt ?? DEFAULT_WALL_HEIGHT_FT;
  const note = heightNote(H, defaulted, t.wallHeightBasis);
  const lines: AutoLine[] = [];
  for (const p of t.partitions) {
    lines.push({
      item: partitionItem(p),
      unit: "LF",
      qty: r1(p.lengthLf),
      source: "ai",
      meta: {
        by: "claude",
        model: t.model,
        basis: p.basis,
        confidence: p.confidence,
        category: "partition",
        partition: { type: p.type, faces: p.faces, layersPerFace: p.layersPerFace, paintFaces: p.paintFaces },
      },
    });
    lines.push(...derivePartitionLines(p, H, t.model, note));
  }
  lines.push(...derivePaintLines(t.partitions, H, t.model, note));
  for (const i of t.items) {
    lines.push({ item: i.item, unit: i.unit, qty: i.qty, source: "ai", meta: { by: "claude", model: t.model, basis: i.basis, confidence: i.confidence, category: i.category } });
  }
  return { lines, wallHeightFt: H, defaulted };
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
): L[] {
  const meta = (l: L) => (l.meta ?? {}) as AutoLineMeta;
  const parts = lines
    .filter((l) => meta(l).partition && l.unit === "LF")
    .map((l) => ({ ...meta(l).partition!, lengthLf: Number(l.qty) || 0 }));
  const fresh = new Map<string, AutoLine>();
  for (const p of parts) for (const d of derivePartitionLines(p, heightFt, null, note)) fresh.set(`${d.meta.derivedFrom}|${d.meta.calc}`, d);
  for (const d of derivePaintLines(parts, heightFt, null, note)) fresh.set(`${d.meta.derivedFrom}|${d.meta.calc}`, d);
  return lines.map((l) => {
    const m = meta(l);
    if (!m.derived || m.edited) return l;
    const d = fresh.get(`${m.derivedFrom}|${m.calc}`);
    if (!d) return l;
    const changed = d.qty !== Number(l.qty);
    const next = make({ ...d, meta: { ...m, basis: d.meta.basis, wallHeightFt: heightFt } });
    return changed ? { ...next, meta: { ...(next.meta ?? {}), rederived: true } } : next;
  });
}
