"use client";
import { Hash, Pentagon, Plus, Ruler, RotateCcw, Trash2, Type } from "lucide-react";
import { cn } from "@/lib/client/cn";
import { qty } from "@/lib/client/format";
import {
  deliveredQty,
  isEdited,
  itemMeasurements,
  itemQty,
  UNIT_KIND,
  UNIT_LABELS,
  UNITS,
  type ItemUnit,
  type TakeoffItem,
  type TakeoffState,
} from "@/lib/client/takeoff";
import { Button } from "@/components/ui/button";
import { MoreText } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { inputClass } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/states";

export type ItemActions = {
  addMeasured: (unit: "LF" | "SF" | "EA") => void;
  addTyped: () => void;
  update: (id: string, patch: Partial<TakeoffItem>) => void;
  remove: (id: string) => void;
  activate: (id: string) => void;
  /** Claude lines: measure this line on the sheet instead of Claude's number. */
  remeasure?: (id: string) => void;
  /** Claude lines: go back to Claude's original value. */
  restore?: (id: string) => void;
};

const CONFIDENCE: Record<string, string> = { high: "high confidence", medium: "medium confidence", low: "low confidence" };

function SourceChip({ item, value }: { item: TakeoffItem; value: number | null }) {
  if (item.ai) {
    const edited = isEdited(item, value == null ? null : deliveredQty(item.unit, value));
    if (item.mode === "measured")
      return (
        <Chip tone="accent" title="Claude's number replaced by the reviewer's measurement on the sheet">
          Re-measured by reviewer
        </Chip>
      );
    if (item.ai.rederived && edited)
      return (
        <Chip tone="accent" title="Worked out again from the corrected wall length or height">
          Re-worked out
        </Chip>
      );
    if (edited)
      return (
        <Chip tone="accent" title="The reviewer changed Claude's line. Claude's original value is kept with the delivery.">
          Edited by reviewer
        </Chip>
      );
    return (
      <Chip tone="warn" title={`Taken off by Claude Sonnet 5.5${item.ai.confidence ? `, ${CONFIDENCE[item.ai.confidence]}` : ""}. Check it against the drawing.`}>
        {item.ai.calc?.derived ? "Claude, derived" : "Claude"}
        {item.ai.confidence && !item.ai.calc?.derived ? ` · ${item.ai.confidence}` : ""}
      </Chip>
    );
  }
  if (item.mode === "measured")
    return (
      <Chip tone="accent" title="Measured on the sheet by the estimator">
        Measured
      </Chip>
    );
  if (item.source === "ai")
    return (
      <Chip tone="warn" title="Number read from the sheet text (by the AI model or by our counting rules). Check it against the drawing before delivering.">
        Read from sheet text
      </Chip>
    );
  return <Chip title="Added by the reviewer">Reviewer</Chip>;
}

export function ItemsPanel({
  state,
  feetPerUnit,
  readOnly,
  actions,
  scaleProblem,
}: {
  state: TakeoffState;
  feetPerUnit: number | null;
  readOnly: boolean;
  actions: ItemActions;
  scaleProblem: string | null;
}) {
  const items = state.items;
  return (
    <div className="flex flex-col">
      {scaleProblem && items.some((i) => i.mode === "measured" && i.unit !== "EA") ? (
        <p className="border-b border-warn-line bg-warn-soft px-4 py-2 text-[12px] text-warn">{scaleProblem}</p>
      ) : null}
      {items.length === 0 ? (
        <EmptyState title="No takeoff lines yet" className="py-8">
          Claude&apos;s lines appear here when its takeoff is ready. You can also measure on the sheet with a tool or add a typed line. Each
          line here is one quantity the customer receives.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-line">
          {items.map((item) => {
            const value = itemQty(item, state, feetPerUnit);
            const shapes = itemMeasurements(state, item.id).length;
            const active = item.id === state.activeItemId;
            const kind = UNIT_KIND[item.unit];
            const missing = value == null || !(value > 0);
            return (
              <li key={item.id} className={cn("px-4 py-3", active && "bg-accent-soft/60")}>
                <div className="flex items-start gap-2.5">
                  <button
                    type="button"
                    title={item.mode === "measured" ? "Measure this line on the sheet" : undefined}
                    disabled={readOnly || item.mode !== "measured"}
                    onClick={() => actions.activate(item.id)}
                    className={cn(
                      "mt-2 size-3 shrink-0 rounded-full ring-2 ring-offset-1 transition",
                      active ? "ring-accent" : "ring-transparent",
                      item.mode === "measured" && !readOnly && "cursor-pointer hover:ring-line-strong",
                    )}
                    style={{ background: item.color }}
                    aria-label={`Measure ${item.name} on the sheet`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <input
                        value={item.name}
                        onChange={(e) => actions.update(item.id, { name: e.target.value })}
                        disabled={readOnly}
                        aria-label="Item"
                        placeholder="Item, e.g. Partition type A"
                        className={cn(inputClass, "h-8 flex-1 px-2 text-[13px] font-medium")}
                      />
                      <select
                        value={item.unit}
                        onChange={(e) => actions.update(item.id, { unit: e.target.value })}
                        disabled={readOnly || item.mode === "measured"}
                        aria-label="Unit"
                        title={UNIT_LABELS[item.unit as ItemUnit] ?? item.unit}
                        className={cn(inputClass, "h-8 w-[84px] px-2 font-mono text-[12px]")}
                      >
                        {(UNITS as string[]).includes(item.unit) ? null : <option value={item.unit}>{item.unit}</option>}
                        {UNITS.map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                      {item.mode === "measured" ? (
                        <span className={cn("font-mono text-[14px] font-semibold tabular", missing ? "text-muted" : "text-ink")}>
                          {value == null ? "set the scale" : `${qty(deliveredQty(item.unit, value), 1)} ${item.unit}`}
                        </span>
                      ) : (
                        <label className="flex items-center gap-1.5">
                          <span className="sr-only">Quantity</span>
                          <input
                            type="number"
                            inputMode="decimal"
                            min={0}
                            step="any"
                            value={item.qty ?? ""}
                            disabled={readOnly}
                            onChange={(e) => {
                              const n = e.target.value === "" ? null : Number(e.target.value);
                              actions.update(item.id, { qty: n != null && Number.isFinite(n) ? n : null });
                            }}
                            placeholder="Qty"
                            className={cn(inputClass, "h-8 w-28 px-2 text-right font-mono text-[13px] tabular", missing && "border-warn-line")}
                          />
                          <span className="font-mono text-[12px] text-muted">{item.unit}</span>
                        </label>
                      )}
                      <SourceChip item={item} value={value} />
                      {item.mode === "measured" ? (
                        <span className="text-[12px] text-muted">
                          {shapes ? `${shapes} ${kind === "count" ? (shapes === 1 ? "mark" : "marks") : shapes === 1 ? "shape" : "shapes"}` : "Nothing measured yet"}
                        </span>
                      ) : null}
                      {item.mode === "measured" && !readOnly && !active ? (
                        <button type="button" onClick={() => actions.activate(item.id)} className="text-[12px] font-medium text-accent hover:underline">
                          Measure
                        </button>
                      ) : null}
                      {item.ai && !readOnly && item.mode === "typed" && UNIT_KIND[item.unit] && actions.remeasure ? (
                        <button type="button" onClick={() => actions.remeasure?.(item.id)} className="text-[12px] font-medium text-accent hover:underline">
                          Re-measure
                        </button>
                      ) : null}
                      {item.ai && !readOnly && actions.restore && isEdited(item, value == null ? null : deliveredQty(item.unit, value)) ? (
                        <button
                          type="button"
                          onClick={() => actions.restore?.(item.id)}
                          className="inline-flex items-center gap-1 text-[12px] font-medium text-ink-2 hover:text-ink"
                          title="Go back to Claude's value"
                        >
                          <RotateCcw className="size-3" aria-hidden />
                          Claude&apos;s value
                        </button>
                      ) : null}
                      {!readOnly ? (
                        <button
                          type="button"
                          onClick={() => actions.remove(item.id)}
                          className="ml-auto inline-flex items-center gap-1 text-[12px] text-muted hover:text-bad"
                          aria-label={`Remove ${item.name}`}
                        >
                          <Trash2 className="size-3.5" aria-hidden />
                          Remove
                        </button>
                      ) : null}
                    </div>
                    {item.basis ? <MoreText className="mt-1">{item.basis}</MoreText> : null}
                    {item.ai && isEdited(item, value == null ? null : deliveredQty(item.unit, value)) ? (
                      <p className="mt-0.5 text-[12px] text-faint">
                        Claude: {item.ai.original.item !== item.name ? `${item.ai.original.item}, ` : ""}
                        <span className="font-mono tabular">
                          {qty(item.ai.original.qty, 1)} {item.ai.original.unit}
                        </span>
                      </p>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!readOnly ? (
        <div className="flex flex-wrap gap-1.5 border-t border-line px-4 py-3">
          <Button size="xs" icon={<Ruler className="size-3.5" aria-hidden />} onClick={() => actions.addMeasured("LF")}>
            Length
          </Button>
          <Button size="xs" icon={<Pentagon className="size-3.5" aria-hidden />} onClick={() => actions.addMeasured("SF")}>
            Area
          </Button>
          <Button size="xs" icon={<Hash className="size-3.5" aria-hidden />} onClick={() => actions.addMeasured("EA")}>
            Count
          </Button>
          <Button size="xs" icon={<Type className="size-3.5" aria-hidden />} onClick={actions.addTyped}>
            Typed line
          </Button>
          <span className="ml-auto flex items-center text-[11px] text-faint">
            <Plus className="mr-1 size-3" aria-hidden />
            new line
          </span>
        </div>
      ) : null}
    </div>
  );
}
