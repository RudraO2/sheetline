"use client";
import { useState } from "react";
import { Check, ScanSearch, ScanText } from "lucide-react";
import type { TakeoffSuggestion } from "@/lib/types";
import { aiAssist, ApiError, errorMessage, type AssistResponse } from "@/lib/client/api";
import { qty } from "@/lib/client/format";
import { tagTokens, UNIT_KIND } from "@/lib/client/takeoff";
import { mergeSuggestions, NOTES_ITEM } from "@/lib/takeoff/assist";
import { cn } from "@/lib/client/cn";
import { Button } from "@/components/ui/button";
import { Chip, type Tone } from "@/components/ui/chip";
import { inputClass } from "@/components/ui/field";
import { Notice } from "@/components/ui/states";

const CONFIDENCE: Record<TakeoffSuggestion["confidence"], { label: string; tone: Tone }> = {
  high: { label: "High confidence", tone: "ok" },
  medium: { label: "Medium confidence", tone: "warn" },
  low: { label: "Low confidence", tone: "bad" },
};

export function SuggestionsPanel({
  sheetId,
  initial,
  readOnly,
  usedNames,
  findReady,
  findNote,
  onUse,
  onFind,
}: {
  sheetId: string;
  initial: TakeoffSuggestion[] | null;
  readOnly: boolean;
  usedNames: Set<string>;
  findReady: boolean;
  findNote: string | null;
  onUse: (s: TakeoffSuggestion) => void;
  onFind: (label: string, tokens: string[], itemName: string) => void;
}) {
  const [list, setList] = useState<TakeoffSuggestion[] | null>(initial);
  const [meta, setMeta] = useState<Omit<AssistResponse, "suggestions"> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; notReady: boolean } | null>(null);
  const [text, setText] = useState("");

  async function run(refresh = false) {
    setLoading(true);
    setError(null);
    try {
      const res = await aiAssist(sheetId, refresh);
      setList(Array.isArray(res.suggestions) ? res.suggestions : []);
      setMeta({ source: res.source, model: res.model ?? null, cached: res.cached, error: res.error ?? null });
    } catch (e) {
      setError({ message: errorMessage(e), notReady: e instanceof ApiError && e.notReady });
    } finally {
      setLoading(false);
    }
  }

  // Claude and the text rules can describe the same item; show it once. Notes are shown as notes, not as a quantity.
  const merged = list ? mergeSuggestions(list.map((s) => ({ ...s }))) : null;
  const lines = merged?.filter((s) => s.item !== NOTES_ITEM) ?? null;
  const notes = merged?.filter((s) => s.item === NOTES_ITEM) ?? [];
  const withQty = (lines ?? []).filter((s) => s.qty != null && !usedNames.has(s.item.trim().toLowerCase()));

  return (
    <div className="flex flex-col">
      <div className="border-b border-line px-4 py-3">
        <p className="text-[13px] text-ink-2">
          Claude Sonnet 5.5 looks at the drawing image and checks it against the sheet&apos;s text layer (partition legend, door and room tags,
          schedules). Each line says where it came from; you check it against the drawing and measure what it cannot count.
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={list ? "secondary" : "primary"}
            loading={loading}
            icon={<ScanText className="size-4" aria-hidden />}
            onClick={() => void run(!!list)}
          >
            {list ? "Ask the AI again" : "Read this sheet"}
          </Button>
          {withQty.length > 1 && !readOnly ? (
            <Button size="sm" variant="ghost" onClick={() => withQty.forEach((s) => onUse(s))}>
              Use all {withQty.length} with a number
            </Button>
          ) : null}
        </div>
        {meta?.source === "heuristic" ? (
          <Notice tone="warn" className="mt-3" title="Read by rules; AI unavailable right now">
            These lines come from the sheet&apos;s text layer and our counting rules, not the AI model. Check each one against the drawing, or ask the
            AI again in a while.
            {meta.error ? <span className="mt-1 block truncate text-[12px] text-muted" title={meta.error}>Model answer: {meta.error}</span> : null}
          </Notice>
        ) : meta?.source === "ai" ? (
          <p className="mt-2 text-[12px] text-muted">
            Checked by {meta.model ?? "the AI model"}
            {meta.cached ? ", saved from an earlier read" : ""}.
          </p>
        ) : null}
        {error ? (
          <Notice tone={error.notReady ? "warn" : "bad"} className="mt-3" title={error.notReady ? "The AI helper is not switched on yet" : "The AI helper did not answer"}>
            {error.notReady
              ? "POST /api/ai/assist is not available on this server yet. Measure by hand; nothing else depends on it."
              : `${error.message} Measuring by hand works without it.`}
          </Notice>
        ) : null}
      </div>

      {notes.length ? (
        <div className="border-b border-line bg-sunken/50 px-4 py-3">
          <p className="text-[12px] font-medium text-muted">{NOTES_ITEM}</p>
          {notes.map((n, i) => (
            <p key={i} className="mt-1 text-[13px] leading-snug text-ink-2">
              {n.basis}
            </p>
          ))}
        </div>
      ) : null}

      {lines && lines.length === 0 ? <p className="px-4 py-6 text-[13px] text-muted">No suggestions for this sheet. Neither the drawing nor its text had anything to count.</p> : null}

      {lines && lines.length > 0 ? (
        <ul className="divide-y divide-line">
          {lines.map((s, i) => {
            const used = usedNames.has(s.item.trim().toLowerCase());
            const kind = UNIT_KIND[s.unit];
            const tokens = kind === "count" ? tagTokens(s.basis) : [];
            const conf = CONFIDENCE[s.confidence] ?? CONFIDENCE.low;
            return (
              <li key={`${s.item}-${i}`} className="px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 text-[13px] font-medium text-ink">{s.item}</p>
                  <Chip tone={conf.tone} className="mt-px">
                    {conf.label}
                  </Chip>
                </div>
                <p className={cn("mt-1 font-mono text-[13px] tabular", s.qty == null ? "text-muted" : "text-ink")}>
                  {s.qty == null ? `Measure on the sheet (${s.unit})` : `${qty(s.qty, 2)} ${s.unit}`}
                </p>
                <p className="mt-1 text-[12px] leading-snug text-muted">{s.basis}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {used ? (
                    <span className="inline-flex items-center gap-1 text-[12px] font-medium text-ok">
                      <Check className="size-3.5" aria-hidden />
                      Added to the takeoff
                    </span>
                  ) : (
                    <Button size="xs" variant="primary" disabled={readOnly} onClick={() => onUse(s)}>
                      {s.qty == null && kind ? "Use and measure" : "Use"}
                    </Button>
                  )}
                  {tokens.length ? (
                    <Button
                      size="xs"
                      disabled={!findReady}
                      title={findReady ? undefined : findNote ?? undefined}
                      icon={<ScanSearch className="size-3.5" aria-hidden />}
                      onClick={() => onFind(`${tokens.length} tags from this line`, tokens, s.item)}
                    >
                      Show on sheet
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      <form
        className="border-t border-line px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          const tokens = text
            .split(/[,\s]+/)
            .map((t) => t.trim())
            .filter(Boolean);
          if (tokens.length) onFind(`"${text.trim()}"`, tokens, `Count: ${text.trim()}`);
        }}
      >
        <label htmlFor="find-text" className="text-[13px] font-medium text-ink">
          Find text on the sheet
        </label>
        <p className="mt-0.5 text-[12px] text-muted">Door tags, room numbers, partition tags. Separate several with commas.</p>
        <div className="mt-2 flex gap-2">
          <input
            id="find-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="101A, 101B, 102"
            className={cn(inputClass, "h-8 font-mono text-[13px]")}
          />
          <Button size="sm" type="submit" disabled={!findReady || !text.trim()} icon={<ScanSearch className="size-4" aria-hidden />}>
            Find
          </Button>
        </div>
        {!findReady && findNote ? <p className="mt-1.5 text-[12px] text-muted">{findNote}</p> : null}
      </form>
    </div>
  );
}
