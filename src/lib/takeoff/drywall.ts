// Drywall and paint quantity math. Pure (browser + Node). The desk UI imports calculateDrywall / calculatePaint.
//
// Rules of thumb used as DEFAULTS (every one is an input the estimator can change):
// - Boards: board SF = wall LF x height x faces x layers, minus openings; boards = board SF x (1 + waste) / board area.
// - Metal studs: one stud every `studSpacingIn` (16 in o.c.) along the wall, plus one to close each run, plus waste.
// - Track: top and bottom track = 2 x wall LF, plus waste; sold in 10 ft pieces.
// - Joint tape: about 370 LF of paper tape per 1,000 SF of board (common estimating figure).
// - Joint compound: about 140 lb of ready-mixed all-purpose compound per 1,000 SF of board for a level 4 finish
//   (common estimating figure; a 4.5 gal pail weighs about 62 lb). Check the manufacturer's coverage chart.
// - Paint: gallons = area x coats / coverage per gallon (default 350 SF per gallon per coat, check the product data).

export type BoardSize = "4x8" | "4x10" | "4x12";
export const BOARD_AREA_SF: Record<BoardSize, number> = { "4x8": 32, "4x10": 40, "4x12": 48 };

export type CalcUnit = "LF" | "SF" | "EA" | "BOARDS" | "GAL" | "LB";

export type CalcLine = {
  item: string;
  unit: CalcUnit;
  qty: number;
  /** How the number was worked out, in plain words. */
  rule: string;
};

export type DrywallInput = {
  /** e.g. "Partition type A" */
  label?: string;
  wallLengthFt: number;
  wallHeightFt: number;
  /** Sides of the wall that get board: 1 or 2. */
  faces: number;
  /** Layers of board per face (1 or 2; 2 for many rated walls). */
  layersPerFace: number;
  boardSize: BoardSize;
  /** Waste on boards, studs and track, percent. Default 10. */
  wastePct?: number;
  /** Door and window area to deduct, per face, SF. Default 0. */
  openingsSfPerFace?: number;
  /** Include studs and track. Default true. */
  framing?: boolean;
  /** Stud spacing in inches. Default 16. */
  studSpacingIn?: number;
  /** Separate straight runs in the measured length (each needs a closing stud). Default 1. */
  runs?: number;
  /** Track piece length, feet. Default 10. */
  trackPieceFt?: number;
  /** LF of joint tape per 1,000 SF of board. Default 370. */
  tapeLfPer1000Sf?: number;
  /** Pounds of ready-mixed compound per 1,000 SF of board. Default 140. */
  compoundLbPer1000Sf?: number;
};

export type DrywallResult = {
  wallAreaSf: number; // one face, before deductions
  boardAreaSf: number; // all faces and layers, after deductions, before waste
  boards: number;
  studs: number;
  studLf: number;
  trackLf: number;
  trackPieces: number;
  tapeLf: number;
  compoundLb: number;
  compoundPails: number;
  lines: CalcLine[];
};

const r1 = (n: number) => Math.round(n * 10) / 10;

function check(name: string, v: number, min = 0) {
  if (!Number.isFinite(v) || v < min) throw new Error(`${name} must be a number of at least ${min}.`);
}

export function calculateDrywall(input: DrywallInput): DrywallResult {
  const label = input.label?.trim() || "Wall";
  const L = input.wallLengthFt;
  const H = input.wallHeightFt;
  const faces = input.faces;
  const layers = input.layersPerFace;
  const waste = (input.wastePct ?? 10) / 100;
  const openings = input.openingsSfPerFace ?? 0;
  const spacing = input.studSpacingIn ?? 16;
  const runs = Math.max(1, Math.round(input.runs ?? 1));
  const pieceFt = input.trackPieceFt ?? 10;
  const tapeRate = input.tapeLfPer1000Sf ?? 370;
  const mudRate = input.compoundLbPer1000Sf ?? 140;
  check("Wall length", L);
  check("Wall height", H);
  check("Faces", faces, 1);
  check("Layers", layers, 1);
  check("Waste", waste);
  check("Openings", openings);
  check("Stud spacing", spacing, 1);
  const boardArea = BOARD_AREA_SF[input.boardSize];
  if (!boardArea) throw new Error("Board size must be 4x8, 4x10 or 4x12.");

  const wallAreaSf = L * H;
  const netFace = Math.max(0, wallAreaSf - openings);
  const boardAreaSf = netFace * faces * layers;
  const boards = boardAreaSf > 0 ? Math.ceil((boardAreaSf * (1 + waste)) / boardArea) : 0;
  const framing = input.framing ?? true;
  const studsRaw = L > 0 ? Math.ceil((L * 12) / spacing) + runs : 0;
  const studs = framing ? Math.ceil(studsRaw * (1 + waste)) : 0;
  const studLf = r1(studs * H);
  const trackLf = framing ? r1(2 * L * (1 + waste)) : 0;
  const trackPieces = framing ? Math.ceil(trackLf / pieceFt) : 0;
  // Tape and mud are for the outer layer only (inner layers of multi-layer walls are not finished).
  const finishedSf = netFace * faces;
  const tapeLf = Math.ceil((finishedSf * tapeRate) / 1000);
  const compoundLb = Math.ceil((finishedSf * mudRate) / 1000);
  const compoundPails = Math.ceil(compoundLb / 62);

  const lines: CalcLine[] = [
    { item: `${label}: wall area, one face`, unit: "SF", qty: r1(wallAreaSf), rule: `${r1(L)} LF x ${r1(H)} ft high` },
    {
      item: `${label}: gypsum board area`,
      unit: "SF",
      qty: r1(boardAreaSf),
      rule: `${r1(wallAreaSf)} SF${openings ? ` - ${r1(openings)} SF openings` : ""} x ${faces} face${faces > 1 ? "s" : ""} x ${layers} layer${layers > 1 ? "s" : ""}`,
    },
    {
      item: `${label}: ${input.boardSize} boards`,
      unit: "BOARDS",
      qty: boards,
      rule: `${r1(boardAreaSf)} SF + ${Math.round(waste * 100)}% waste / ${boardArea} SF per board, rounded up`,
    },
  ];
  if (framing) {
    lines.push(
      {
        item: `${label}: metal studs at ${spacing} in o.c., ${r1(H)} ft`,
        unit: "EA",
        qty: studs,
        rule: `${r1(L)} LF x 12 / ${spacing} in + ${runs} to close ${runs > 1 ? "runs" : "the run"}, + ${Math.round(waste * 100)}% waste`,
      },
      { item: `${label}: top and bottom track`, unit: "LF", qty: trackLf, rule: `2 x ${r1(L)} LF + ${Math.round(waste * 100)}% waste (${trackPieces} pieces of ${pieceFt} ft)` },
    );
  }
  lines.push(
    { item: `${label}: joint tape`, unit: "LF", qty: tapeLf, rule: `rule of thumb: ${tapeRate} LF of tape per 1,000 SF finished (${r1(finishedSf)} SF)` },
    {
      item: `${label}: joint compound, ready-mixed`,
      unit: "LB",
      qty: compoundLb,
      rule: `rule of thumb: ${mudRate} lb per 1,000 SF finished (${r1(finishedSf)} SF), about ${compoundPails} pail${compoundPails === 1 ? "" : "s"} of 62 lb`,
    },
  );
  return { wallAreaSf: r1(wallAreaSf), boardAreaSf: r1(boardAreaSf), boards, studs, studLf, trackLf, trackPieces, tapeLf, compoundLb, compoundPails, lines };
}

export type PaintInput = {
  label?: string;
  /** Area to paint, SF (for walls: LF x height x faces, minus openings). */
  areaSf: number;
  /** Finish coats. Default 2. */
  coats?: number;
  /** Primer coats (new drywall usually 1). Default 1. */
  primerCoats?: number;
  /** SF per gallon per coat for the finish paint. Default 350. */
  coverageSfPerGal?: number;
  /** SF per gallon per coat for primer. Default 300. */
  primerCoverageSfPerGal?: number;
  /** Waste percent. Default 5. */
  wastePct?: number;
};

export type PaintResult = { areaSf: number; finishGal: number; primerGal: number; lines: CalcLine[] };

export function calculatePaint(input: PaintInput): PaintResult {
  const label = input.label?.trim() || "Paint";
  const area = input.areaSf;
  const coats = input.coats ?? 2;
  const primerCoats = input.primerCoats ?? 1;
  const cov = input.coverageSfPerGal ?? 350;
  const pcov = input.primerCoverageSfPerGal ?? 300;
  const waste = (input.wastePct ?? 5) / 100;
  check("Area", area);
  check("Coats", coats);
  check("Primer coats", primerCoats);
  check("Coverage", cov, 1);
  check("Primer coverage", pcov, 1);
  const finishGal = Math.ceil(((area * coats) / cov) * (1 + waste) * 10) / 10;
  const primerGal = Math.ceil(((area * primerCoats) / pcov) * (1 + waste) * 10) / 10;
  const lines: CalcLine[] = [{ item: `${label}: area to paint`, unit: "SF", qty: r1(area), rule: "measured" }];
  if (primerCoats > 0)
    lines.push({ item: `${label}: primer`, unit: "GAL", qty: primerGal, rule: `${r1(area)} SF x ${primerCoats} coat / ${pcov} SF per gallon + ${Math.round(waste * 100)}% waste` });
  if (coats > 0)
    lines.push({ item: `${label}: finish paint`, unit: "GAL", qty: finishGal, rule: `${r1(area)} SF x ${coats} coats / ${cov} SF per gallon + ${Math.round(waste * 100)}% waste` });
  return { areaSf: r1(area), finishGal, primerGal, lines };
}

/** Wall paint area from a measured wall: LF x height x faces, minus openings per face. */
export function wallPaintArea(wallLengthFt: number, wallHeightFt: number, faces: number, openingsSfPerFace = 0): number {
  return Math.max(0, wallLengthFt * wallHeightFt - openingsSfPerFace) * faces;
}
