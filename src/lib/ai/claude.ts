// Claude vision takeoff: looks at the rendered drawing itself (not only its text layer) and counts what a
// drywall/paint estimator counts: door openings, rooms, wall type tags, windows, fixtures on walls.
// Server-only. Key: ANTHROPIC_API_KEY. Model: Claude Sonnet 5.5 with adaptive thinking at medium effort, which is
// enough for careful counting on one sheet and keeps a desk request under a minute.
// Every suggestion says how it was counted;
// the estimator reviews the sheet before delivery.
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { PNG } from "pngjs";
import type { SheetIndexEntry, TakeoffSuggestion } from "@/lib/types";
import { isImperialScale, parseScale } from "@/lib/takeoff/scale";

/** Takeoff units of the customer's workspace: imperial (LF, SF, gal) or metric (m, m², L). */
export type TakeoffUnits = "imperial" | "metric";
const M_PER_FT = 0.3048;

export const CLAUDE_VISION_MODEL = "claude-sonnet-5-5";

const visionSchema = (units: TakeoffUnits) =>
  z.object({
    sheet_kind: z.string(),
    suggestions: z.array(
      z.object({
        item: z.string(),
        unit: units === "metric" ? z.enum(["M", "M2", "EA", "BOARDS", "L"]) : z.enum(["LF", "SF", "EA", "BOARDS", "GAL"]),
        qty: z.number().nullable(),
        basis: z.string(),
        confidence: z.enum(["high", "medium", "low"]),
      }),
    ),
    notes_for_estimator: z.array(z.string()),
  });

/** Added to the user message on metric workspaces; the imperial prompt is unchanged. */
const METRIC_UNITS_NOTE = `Units: this customer works in metric. Give lengths in metres (unit M), areas in square metres (unit M2), paint in
litres (unit L) and counts as EA. If the drawing is in feet and inches, measure with its imperial scale, convert
(1 ft = 0.3048 m, 1 SF = 0.0929 m2) and say "converted from feet" in basis.`;

const SYSTEM = `You help an estimating desk in India do drywall and paint quantity takeoffs for subcontractors outside India.
You are shown one construction drawing sheet as an image, plus facts already read from the sheet's PDF text layer.

Count what a drywall and paint estimator needs from this sheet, by looking at the drawing:
- Door openings (door swings / leaves on the plan), and how many doors and frames get paint.
- Rooms or spaces shown, by name or number where legible.
- Wall (partition) type tags and which types appear.
- Windows or other openings in walls that reduce board area.
- Anything else on walls or ceilings that changes drywall or paint quantities (soffits, bulkheads, gypsum ceilings, access panels).

Rules:
- Always give a number for every item you list. Count everything you see on the drawing.
- For linear feet and square feet, measure from the drawing using the scale in the title block and give the quantity.
- Prefer the text-layer facts for exact tags and schedule values; use the image to count and to cross-check them. If your count disagrees with the schedule, say so in basis.
- basis: one plain sentence on how you counted, e.g. "Counted 6 door swings on the floor plan; door schedule lists 6 doors".
- confidence: high only when the count is clear and matches the text layer; low when the image is crowded or small.
- Plain English, no filler. At most 10 suggestions.`;

let client: Anthropic | null = null;
function anthropic(): Anthropic {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set");
  client ??= new Anthropic({ timeout: 90_000, maxRetries: 1 });
  return client;
}

export function claudeVisionAvailable(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

/** Counts takeoff items on a rendered sheet image with Claude. Throws on API or parse failure; callers fall back. */
export async function claudeVisionTakeoff(input: {
  pngBase64: string;
  sheet: Pick<SheetIndexEntry, "sheetNumber" | "title" | "discipline" | "scaleText">;
  textFacts: TakeoffSuggestion[];
  /** Workspace units; default imperial. */
  units?: TakeoffUnits;
}): Promise<{ suggestions: TakeoffSuggestion[]; notes: string[]; model: string }> {
  const units: TakeoffUnits = input.units ?? "imperial";
  const facts = input.textFacts.length
    ? input.textFacts.map((s) => `- ${s.item}: ${s.qty ?? "to measure"} ${s.unit} (${s.basis})`).join("\n")
    : "- none found in the text layer";
  const response = await anthropic().messages.parse({
    model: CLAUDE_VISION_MODEL,
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: zodOutputFormat(visionSchema(units)) },
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: input.pngBase64 } },
          {
            type: "text",
            text: `Sheet ${input.sheet.sheetNumber ?? "(no number)"}: ${input.sheet.title ?? "(no title)"}. Discipline: ${input.sheet.discipline}. Scale from the title block: ${input.sheet.scaleText ?? "not found"}.

Facts already read from the PDF text layer:
${facts}

Count the drywall and paint items on this sheet.${units === "metric" ? `\n\n${METRIC_UNITS_NOTE}` : ""}`,
          },
        ],
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new Error("Claude declined to read this sheet");
  const parsed = response.parsed_output;
  if (!parsed) throw new Error(`Claude returned no usable answer (stop: ${response.stop_reason})`);
  const suggestions: TakeoffSuggestion[] = parsed.suggestions.slice(0, 10).map((s) => ({
    item: s.item,
    unit: s.unit,
    qty: s.qty,
    basis: `Seen on the drawing by Claude: ${s.basis}`,
    confidence: s.confidence,
  }));
  return { suggestions, notes: parsed.notes_for_estimator.slice(0, 5), model: response.model };
}

// ---------- automatic takeoff (the whole sheet, reviewed by a person before delivery) ----------

const AutoSchema = z.object({
  sheet_kind: z.string(),
  scale_used: z.string().nullable(),
  wall_height_ft: z.number().nullable(),
  wall_height_from_sheet: z.boolean(),
  wall_height_basis: z.string(),
  partitions: z.array(
    z.object({
      type: z.string(),
      description: z.string(),
      length_lf: z.number(),
      faces: z.number(),
      layers_per_face: z.number(),
      paint_faces: z.number(),
      basis: z.string(),
      confidence: z.enum(["high", "medium", "low"]),
    }),
  ),
  items: z.array(
    z.object({
      item: z.string(),
      unit: z.enum(["LF", "SF", "EA"]),
      qty: z.number(),
      category: z.enum(["door", "frame", "room", "ceiling", "opening", "soffit", "patch", "paint", "other"]),
      basis: z.string(),
      confidence: z.enum(["high", "medium", "low"]),
    }),
  ),
  notes_for_reviewer: z.array(z.string()),
});

/** Metric run: lengths in metres, areas in m², wall height in metres, and which units the drawing itself uses. */
const AutoSchemaMetric = z.object({
  sheet_kind: z.string(),
  drawing_units: z.enum(["metric", "imperial", "unknown"]),
  scale_used: z.string().nullable(),
  wall_height_m: z.number().nullable(),
  wall_height_from_sheet: z.boolean(),
  wall_height_basis: z.string(),
  partitions: z.array(
    z.object({
      type: z.string(),
      description: z.string(),
      length_m: z.number(),
      faces: z.number(),
      layers_per_face: z.number(),
      paint_faces: z.number(),
      basis: z.string(),
      confidence: z.enum(["high", "medium", "low"]),
    }),
  ),
  items: z.array(
    z.object({
      item: z.string(),
      unit: z.enum(["M", "M2", "EA"]),
      qty: z.number(),
      category: z.enum(["door", "frame", "room", "ceiling", "opening", "soffit", "patch", "paint", "other"]),
      basis: z.string(),
      confidence: z.enum(["high", "medium", "low"]),
    }),
  ),
  notes_for_reviewer: z.array(z.string()),
});

export type ClaudeAutoTakeoff = {
  sheetKind: string;
  scaleUsed: string | null;
  /** Feet. Metric runs fill it too (converted), so imperial callers keep working. */
  wallHeightFt: number | null;
  /** Metres, on metric runs. */
  wallHeightM?: number | null;
  wallHeightBasis: string;
  /** lengthLf is always set; metric runs also set lengthM (the number Claude gave). */
  partitions: { type: string; description: string; lengthLf: number; lengthM?: number; faces: number; layersPerFace: number; paintFaces: number; basis: string; confidence: "high" | "medium" | "low" }[];
  items: { item: string; unit: "LF" | "SF" | "EA" | "M" | "M2"; qty: number; category: string; basis: string; confidence: "high" | "medium" | "low" }[];
  notes: string[];
  model: string;
  units?: TakeoffUnits;
  /** Units the drawing is dimensioned in, as Claude and the printed scale see it (metric runs only). */
  drawingUnits?: "metric" | "imperial" | "unknown";
};

const AUTO_SYSTEM = `You are the first estimator on a drywall and paint takeoff desk for subcontractors outside India. You do the whole takeoff of
one construction drawing sheet. An estimator in India proofreads every line you produce against the drawing before the
customer sees it or is billed, so be complete and honest about how you got each number.

You get the sheet as an image (and, for large sheets, its four quarters at full resolution so small tags and dimensions
are legible) and facts already read from the sheet's PDF text layer (door schedule rows, door tags, room names, wall
type legend, notes, ceiling heights).

How to read a floor plan:
- Partition type tags (small boxed or hexagon tags such as "S3A", "SF6A", "A", "1") sit on or next to wall runs. Read
  them in the full-resolution quarters and group wall runs by tag.
- New walls are usually drawn solid or hatched; existing walls lighter, grey or marked (E). Notes such as "new
  partition applied to face of existing partition" or "new stair enclosure partition" are new board work: take them off.
- Measure each wall run with the dimension strings and grid spacing printed on the plan (for example 24'-0" bays), or
  the drawing scale. Add up the runs per type and show the sum in basis.
- Count door swings and door tags in the new work area, one door and one frame each. Count rooms by their name and
  number tags.

Produce:
1. partitions: one entry per wall (partition) type that gets gypsum board on this sheet. length_lf is the total linear
   feet of that wall type measured on the plan with the drawing scale. faces = sides that get board (1 or 2).
   layers_per_face = layers of board per side (1 unless the legend says 2 layers). paint_faces = sides that get paint
   (0, 1 or 2). When walls carry no type tags, use type "Typical interior partition" and measure all new interior
   partitions together. Skip walls that are existing to remain, masonry or glass unless they get new board.
2. items: counts and areas: doors and frames to paint (EA), rooms or spaces (EA), gypsum board ceilings or soffits (SF),
   wall openings that reduce board (EA), patching (SF or EA), anything else that changes drywall or paint quantities.
3. wall_height_ft: the partition height in feet, from a ceiling height, wall section, legend note or the reflected
   ceiling plan, with wall_height_from_sheet true. A door height is not a wall height. If the sheet does not give a wall
   or ceiling height, return null with wall_height_from_sheet false and say so in wall_height_basis (the desk then uses
   a stated default).
4. Every item must have a quantity above zero. Something you noticed but could not quantify goes in notes_for_reviewer.

Rules:
- Every number must come from this sheet. Measure lengths with the scale printed on the sheet (scale_used). If there
  is no usable scale, estimate from door widths (a single door leaf is usually 3 ft) and say so in basis.
- Prefer the text-layer facts for exact tags and schedule values; use the image to count and to measure. If your count
  disagrees with the schedule, give your count and say so in basis.
- basis: one plain sentence a reviewer can check, e.g. "Type A walls along the corridor and rooms 101-104, measured at
  1/8 in = 1 ft: 46 + 38 + 52 + 40 ft".
- confidence: high only when the drawing is clear and matches the text layer; low when the image is crowded or small.
- Do not compute boards, studs, track or paint gallons; the desk software derives them from your lengths.
- If the sheet has no drywall or paint work (for example a site plan), return empty lists and explain in notes.
- Plain English, no filler. At most 12 partitions and 25 items. notes_for_reviewer: at most 5 short notes on what to
  double-check.`;

/**
 * Cuts the sheet render into four overlapping quarters at full resolution. The API scales a whole 2400 px sheet down
 * to about 1568 px, which makes wall type tags and dimensions on a 42 x 30 in sheet too small to read; each quarter
 * (about 1300 x 930 px) is sent at its own resolution. Returns [] when the image cannot be decoded.
 */
export function sheetQuarters(pngBase64: string): string[] {
  try {
    const src = PNG.sync.read(Buffer.from(pngBase64, "base64"));
    const { width: W, height: H } = src;
    if (W < 1600) return [];
    const ox = Math.round(W * 0.04);
    const oy = Math.round(H * 0.04);
    const hw = Math.ceil(W / 2);
    const hh = Math.ceil(H / 2);
    const boxes = [
      [0, 0],
      [hw - ox, 0],
      [0, hh - oy],
      [hw - ox, hh - oy],
    ].map(([x, y]) => ({ x, y, w: Math.min(W - x, hw + ox), h: Math.min(H - y, hh + oy) }));
    return boxes.map((b) => {
      const out = new PNG({ width: b.w, height: b.h });
      PNG.bitblt(src, out, b.x, b.y, b.w, b.h, 0, 0);
      return PNG.sync.write(out, { colorType: 2 }).toString("base64");
    });
  } catch {
    return [];
  }
}

const AUTO_SYSTEM_METRIC = `You are the first estimator on a drywall and paint takeoff desk for subcontractors outside India. You do the whole takeoff of
one construction drawing sheet. An estimator in India proofreads every line you produce against the drawing before the
customer sees it or is billed, so be complete and honest about how you got each number.

This customer works in METRIC units: every length in metres, every area in square metres, the wall height in metres.

You get the sheet as an image (and, for large sheets, its four quarters at full resolution so small tags and dimensions
are legible) and facts already read from the sheet's PDF text layer (door schedule rows, door tags, room names, wall
type legend, notes, ceiling heights).

How to read a floor plan:
- Partition type tags (small boxed or hexagon tags such as "S3A", "SF6A", "A", "1") sit on or next to wall runs. Read
  them in the full-resolution quarters and group wall runs by tag.
- New walls are usually drawn solid or hatched; existing walls lighter, grey or marked (E). Notes such as "new
  partition applied to face of existing partition" or "new stair enclosure partition" are new board work: take them off.
- Measure each wall run with the dimension strings and grid spacing printed on the plan, or the drawing scale. Add up
  the runs per type and show the sum in basis.
- Count door swings and door tags in the new work area, one door and one frame each. Count rooms by their name and
  number tags.

Produce:
1. partitions: one entry per wall (partition) type that gets plasterboard / gypsum board on this sheet. length_m is the
   total length in metres of that wall type measured on the plan with the drawing scale. faces = sides that get board
   (1 or 2). layers_per_face = layers of board per side (1 unless the legend says 2 layers). paint_faces = sides that
   get paint (0, 1 or 2). When walls carry no type tags, use type "Typical interior partition" and measure all new
   interior partitions together. Skip walls that are existing to remain, masonry or glass unless they get new board.
2. items: counts and areas: doors and frames to paint (EA), rooms or spaces (EA), board ceilings or bulkheads (M2),
   wall openings that reduce board (EA), patching (M2 or EA), anything else that changes drywall or paint quantities.
   Lengths use unit M, areas M2, counts EA.
3. wall_height_m: the partition height in metres, from a ceiling height, wall section, legend note or the reflected
   ceiling plan, with wall_height_from_sheet true. A door height is not a wall height. If the sheet does not give a wall
   or ceiling height, return null with wall_height_from_sheet false and say so in wall_height_basis (the desk then uses
   a stated default).
4. drawing_units: "metric" when the drawing is dimensioned in mm or m (scales like 1:50, 1:100), "imperial" when it is
   in feet and inches (scales like 1/8" = 1'-0"), "unknown" when you cannot tell.
5. Every item must have a quantity above zero. Something you noticed but could not quantify goes in notes_for_reviewer.

Rules:
- Every number must come from this sheet. Measure lengths with the scale printed on the sheet (scale_used). A metric
  scale note may name the paper size ("1:100 @ A1"); the page you see is that sheet. If there is no usable scale,
  estimate from door widths (a single door leaf is usually about 0.9 m) and say so in basis.
- If the drawing is in feet and inches, measure in feet with its imperial scale, then convert to metres
  (1 ft = 0.3048 m, 1 SF = 0.0929 m2) and say "converted from feet" in basis with the feet figure, e.g.
  "Type A walls measured at 1/8 in = 1 ft: 176 ft, converted from feet = 53.6 m".
- Prefer the text-layer facts for exact tags and schedule values; use the image to count and to measure. If your count
  disagrees with the schedule, give your count and say so in basis.
- basis: one plain sentence a reviewer can check, e.g. "Type A walls along the corridor and rooms 101-104, measured at
  1:100: 14.2 + 11.6 + 15.8 + 12.2 m".
- confidence: high only when the drawing is clear and matches the text layer; low when the image is crowded or small.
- Do not compute boards, studs, track or paint litres; the desk software derives them from your lengths.
- If the sheet has no drywall or paint work (for example a site plan), return empty lists and explain in notes.
- Plain English, no filler. At most 12 partitions and 25 items. notes_for_reviewer: at most 5 short notes on what to
  double-check.`;

let autoClient: Anthropic | null = null;
function anthropicAuto(): Anthropic {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set");
  // One attempt with a long timeout: the background run has about 5 minutes on the server, and the desk can retry.
  autoClient ??= new Anthropic({ timeout: 200_000, maxRetries: 0 });
  return autoClient;
}

/**
 * The whole takeoff of one sheet by Claude Sonnet 5.5: partitions with linear feet, counts and areas, wall height.
 * Throws on API or parse failure; the caller records the error and leaves the sheet for a manual takeoff.
 */
export async function claudeAutoTakeoff(input: {
  pngBase64: string;
  sheet: Pick<SheetIndexEntry, "sheetNumber" | "title" | "discipline" | "scaleText">;
  textFacts: TakeoffSuggestion[];
  factsDigest: string;
  /** Workspace units; default imperial (the imperial prompt and schema are unchanged). */
  units?: TakeoffUnits;
}): Promise<ClaudeAutoTakeoff> {
  if (input.units === "metric") return claudeAutoTakeoffMetric(input);
  const facts = input.textFacts.length
    ? input.textFacts.map((s) => `- ${s.item}: ${s.qty ?? "to measure"} ${s.unit} (${s.basis})`).join("\n")
    : "- no countable facts found in the text layer";
  const quarters = sheetQuarters(input.pngBase64);
  const quarterNames = ["top-left", "top-right", "bottom-left", "bottom-right"];
  const response = await anthropicAuto().messages.parse({
    model: CLAUDE_VISION_MODEL,
    max_tokens: 32000,
    thinking: { type: "adaptive" },
    output_config: { effort: "high", format: zodOutputFormat(AutoSchema) },
    system: AUTO_SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: quarters.length ? "Image 1: the whole sheet, scaled down." : "The sheet:" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: input.pngBase64 } },
          ...quarters.flatMap((q, i) => [
            { type: "text" as const, text: `Image ${i + 2}: the ${quarterNames[i]} quarter of the same sheet at full resolution (quarters overlap by a few percent; do not count anything twice).` },
            { type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: q } },
          ]),
          {
            type: "text",
            text: `Sheet ${input.sheet.sheetNumber ?? "(no number)"}: ${input.sheet.title ?? "(no title)"}. Discipline: ${input.sheet.discipline}. Scale from the title block: ${input.sheet.scaleText ?? "not found"}.

Countable facts from the PDF text layer:
${facts}

Text layer digest (legend, notes, schedule, rooms):
${input.factsDigest || "(empty)"}

Do the drywall and paint takeoff of this sheet.`,
          },
        ],
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new Error("Claude declined to read this sheet");
  if (response.stop_reason === "max_tokens") throw new Error("Claude ran out of room before finishing the takeoff");
  const p = response.parsed_output;
  if (!p) throw new Error(`Claude returned no usable takeoff (stop: ${response.stop_reason})`);
  const okNum = (n: number) => Number.isFinite(n) && n >= 0;
  const clampInt = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number.isFinite(n) ? n : lo)));
  return {
    sheetKind: p.sheet_kind,
    scaleUsed: p.scale_used,
    wallHeightFt: p.wall_height_from_sheet && p.wall_height_ft !== null && p.wall_height_ft >= 7.5 && p.wall_height_ft <= 40 ? p.wall_height_ft : null,
    wallHeightBasis: p.wall_height_basis,
    partitions: p.partitions
      .filter((w) => okNum(w.length_lf) && w.length_lf > 0)
      .slice(0, 12)
      .map((w) => ({
        type: w.type.trim() || "Partition",
        description: w.description.trim(),
        lengthLf: Math.round(w.length_lf * 10) / 10,
        faces: clampInt(w.faces, 1, 2),
        layersPerFace: clampInt(w.layers_per_face, 1, 3),
        paintFaces: clampInt(w.paint_faces, 0, 2),
        basis: w.basis,
        confidence: w.confidence,
      })),
    items: p.items
      .filter((i) => okNum(i.qty) && i.qty > 0)
      .slice(0, 25)
      .map((i) => ({ item: i.item.trim(), unit: i.unit, qty: Math.round(i.qty * 10) / 10, category: i.category, basis: i.basis, confidence: i.confidence })),
    notes: p.notes_for_reviewer.slice(0, 5),
    model: response.model,
  };
}

/** The metric run: same job, lengths in metres. Imperial drawings are measured in feet and converted, and say so. */
async function claudeAutoTakeoffMetric(input: {
  pngBase64: string;
  sheet: Pick<SheetIndexEntry, "sheetNumber" | "title" | "discipline" | "scaleText">;
  textFacts: TakeoffSuggestion[];
  factsDigest: string;
}): Promise<ClaudeAutoTakeoff> {
  const facts = input.textFacts.length
    ? input.textFacts.map((s) => `- ${s.item}: ${s.qty ?? "to measure"} ${s.unit} (${s.basis})`).join("\n")
    : "- no countable facts found in the text layer";
  const printed = parseScale(input.sheet.scaleText);
  const scaleLine = printed
    ? isImperialScale(printed)
      ? `${input.sheet.scaleText} (feet and inches: measure in feet, then convert to metres)`
      : input.sheet.scaleText
    : (input.sheet.scaleText ?? "not found");
  const quarters = sheetQuarters(input.pngBase64);
  const quarterNames = ["top-left", "top-right", "bottom-left", "bottom-right"];
  const response = await anthropicAuto().messages.parse({
    model: CLAUDE_VISION_MODEL,
    max_tokens: 32000,
    thinking: { type: "adaptive" },
    output_config: { effort: "high", format: zodOutputFormat(AutoSchemaMetric) },
    system: AUTO_SYSTEM_METRIC,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: quarters.length ? "Image 1: the whole sheet, scaled down." : "The sheet:" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: input.pngBase64 } },
          ...quarters.flatMap((q, i) => [
            { type: "text" as const, text: `Image ${i + 2}: the ${quarterNames[i]} quarter of the same sheet at full resolution (quarters overlap by a few percent; do not count anything twice).` },
            { type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: q } },
          ]),
          {
            type: "text",
            text: `Sheet ${input.sheet.sheetNumber ?? "(no number)"}: ${input.sheet.title ?? "(no title)"}. Discipline: ${input.sheet.discipline}. Scale from the title block: ${scaleLine}.

Countable facts from the PDF text layer:
${facts}

Text layer digest (legend, notes, schedule, rooms):
${input.factsDigest || "(empty)"}

Do the drywall and paint takeoff of this sheet in metres and square metres.`,
          },
        ],
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new Error("Claude declined to read this sheet");
  if (response.stop_reason === "max_tokens") throw new Error("Claude ran out of room before finishing the takeoff");
  const p = response.parsed_output;
  if (!p) throw new Error(`Claude returned no usable takeoff (stop: ${response.stop_reason})`);
  const okNum = (n: number) => Number.isFinite(n) && n >= 0;
  const clampInt = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number.isFinite(n) ? n : lo)));
  const r2 = (n: number) => Math.round(n * 100) / 100;
  // The drawing is imperial when the printed scale is in feet, or Claude says so.
  const drawingUnits: "metric" | "imperial" | "unknown" = isImperialScale(printed) ? "imperial" : printed?.kind === "metric" ? "metric" : p.drawing_units;
  const converted = drawingUnits === "imperial";
  const note = (basis: string) =>
    converted && !/convert/i.test(basis) ? `${basis.replace(/\.?\s*$/, ".")} Measured on an imperial drawing in feet and converted to metres (1 ft = 0.3048 m).` : basis;
  const heightM = p.wall_height_from_sheet && p.wall_height_m !== null && p.wall_height_m >= 2.2 && p.wall_height_m <= 12 ? r2(p.wall_height_m) : null;
  const notes = p.notes_for_reviewer.slice(0, converted ? 4 : 5);
  if (converted) notes.unshift("This drawing is in feet and inches; Claude measured in feet and converted to metres. Check the scale before approving.");
  return {
    sheetKind: p.sheet_kind,
    scaleUsed: p.scale_used,
    wallHeightFt: heightM === null ? null : r2(heightM / M_PER_FT),
    wallHeightM: heightM,
    wallHeightBasis: p.wall_height_basis,
    partitions: p.partitions
      .filter((w) => okNum(w.length_m) && w.length_m > 0)
      .slice(0, 12)
      .map((w) => {
        const m = r2(w.length_m);
        return {
          type: w.type.trim() || "Partition",
          description: w.description.trim(),
          lengthM: m,
          lengthLf: Math.round((m / M_PER_FT) * 10) / 10,
          faces: clampInt(w.faces, 1, 2),
          layersPerFace: clampInt(w.layers_per_face, 1, 3),
          paintFaces: clampInt(w.paint_faces, 0, 2),
          basis: note(w.basis),
          confidence: w.confidence,
        };
      }),
    items: p.items
      .filter((i) => okNum(i.qty) && i.qty > 0)
      .slice(0, 25)
      .map((i) => ({
        item: i.item.trim(),
        unit: i.unit,
        qty: i.unit === "EA" ? Math.round(i.qty * 10) / 10 : r2(i.qty),
        category: i.category,
        basis: i.unit === "EA" ? i.basis : note(i.basis),
        confidence: i.confidence,
      })),
    notes,
    model: response.model,
    units: "metric",
    drawingUnits,
  };
}
