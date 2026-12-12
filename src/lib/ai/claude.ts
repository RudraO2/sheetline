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
import type { SheetIndexEntry, TakeoffSuggestion } from "@/lib/types";

export const CLAUDE_VISION_MODEL = "claude-sonnet-5-5";

const VisionSchema = z.object({
  sheet_kind: z.string(),
  suggestions: z.array(
    z.object({
      item: z.string(),
      unit: z.enum(["LF", "SF", "EA", "BOARDS", "GAL"]),
      qty: z.number().nullable(),
      basis: z.string(),
      confidence: z.enum(["high", "medium", "low"]),
    }),
  ),
  notes_for_estimator: z.array(z.string()),
});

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
}): Promise<{ suggestions: TakeoffSuggestion[]; notes: string[]; model: string }> {
  const facts = input.textFacts.length
    ? input.textFacts.map((s) => `- ${s.item}: ${s.qty ?? "to measure"} ${s.unit} (${s.basis})`).join("\n")
    : "- none found in the text layer";
  const response = await anthropic().messages.parse({
    model: CLAUDE_VISION_MODEL,
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: zodOutputFormat(VisionSchema) },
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

Count the drywall and paint items on this sheet.`,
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

export type ClaudeAutoTakeoff = {
  sheetKind: string;
  scaleUsed: string | null;
  wallHeightFt: number | null;
  wallHeightBasis: string;
  partitions: { type: string; description: string; lengthLf: number; faces: number; layersPerFace: number; paintFaces: number; basis: string; confidence: "high" | "medium" | "low" }[];
  items: { item: string; unit: "LF" | "SF" | "EA"; qty: number; category: string; basis: string; confidence: "high" | "medium" | "low" }[];
  notes: string[];
  model: string;
};

const AUTO_SYSTEM = `You are the first estimator on a drywall and paint takeoff desk for subcontractors outside India. You do the whole takeoff of
one construction drawing sheet. An estimator in India proofreads every line you produce against the drawing before the
customer sees it or is billed, so be complete and honest about how you got each number.

You get the sheet as an image and facts already read from the sheet's PDF text layer (door schedule rows, door tags,
room names, wall type legend, notes, ceiling heights).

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
}): Promise<ClaudeAutoTakeoff> {
  const facts = input.textFacts.length
    ? input.textFacts.map((s) => `- ${s.item}: ${s.qty ?? "to measure"} ${s.unit} (${s.basis})`).join("\n")
    : "- no countable facts found in the text layer";
  const response = await anthropicAuto().messages.parse({
    model: CLAUDE_VISION_MODEL,
    max_tokens: 24000,
    thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: zodOutputFormat(AutoSchema) },
    system: AUTO_SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: input.pngBase64 } },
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
