// Claude vision takeoff: looks at the rendered drawing itself (not only its text layer) and counts what a
// drywall/paint estimator counts: door openings, rooms, wall type tags, windows, fixtures on walls.
// Server-only. Key: ANTHROPIC_API_KEY. Model: Claude Sonnet 5.5 with adaptive thinking at medium effort, which is
// enough for careful counting on one sheet and keeps a desk request under a minute.
// Counts from images are a first pass for the estimator, never final: every suggestion says how it was counted
// and how sure the model is, and the person at the desk confirms or corrects it before delivery.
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

const SYSTEM = `You help an estimating desk in India do drywall and paint quantity takeoffs for US subcontractors.
You are shown one construction drawing sheet as an image, plus facts already read from the sheet's PDF text layer.

Count what a drywall and paint estimator needs from this sheet, by looking at the drawing:
- Door openings (door swings / leaves on the plan), and how many doors and frames get paint.
- Rooms or spaces shown, by name or number where legible.
- Wall (partition) type tags and which types appear.
- Windows or other openings in walls that reduce board area.
- Anything else on walls or ceilings that changes drywall or paint quantities (soffits, bulkheads, gypsum ceilings, access panels).

Rules:
- Only count what you can actually see. If the image is too small to count something reliably, give qty null and say why in basis.
- Lengths and areas need a scale and careful measuring: do not invent them. Give qty null for linear feet or square feet, and tell the estimator what to measure.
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
