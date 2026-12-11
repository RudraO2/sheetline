"use client";
import { Hash, Pentagon, Plus, Ruler, Trash2, Type } from "lucide-react";
import { cn } from "@/lib/client/cn";
import { qty } from "@/lib/client/format";
import {
  deliveredQty,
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
import { Chip } from "@/components/ui/chip";
import { inputClass } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/states";

export type ItemActions = {
  addMeasured: (unit: "LF" | "SF" | "EA") => void;
  addTyped: () => void;
  update: (id: string, patch: Partial<TakeoffItem>) => void;
  remove: (id: string) => void;
  activate: (id: string) => void;
};

function SourceChip({ item }: { item: TakeoffItem }) {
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
  return <Chip title="Entered by the estimator">Estimator</Chip>;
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
          Pick a tool and measure on the sheet, use a line the AI read from the sheet text, or add a typed line. Each line here is one
          quantity the customer receives.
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
                      <SourceChip item={item} />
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
                    {item.basis ? <p className="mt-1 text-[12px] leading-snug text-muted">{item.basis}</p> : null}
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
