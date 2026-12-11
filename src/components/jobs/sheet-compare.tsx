"use client";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import type { DiffBox, SheetChange } from "@/lib/types";
import { drawingOnly, unionBox } from "@/lib/client/image";
import { cn } from "@/lib/client/cn";
import { Segmented } from "@/components/ui/tabs";

type Mode = "swipe" | "old" | "new" | "side";
type LoadState = "loading" | "ready" | "error";

/** Load state of a drawing URL. A full 2400 px render can take many seconds on a slow connection. */
function useImageState(url: string | null): LoadState {
  const [state, setState] = useState<{ url: string | null; status: LoadState }>({ url: null, status: "ready" });
  useEffect(() => {
    if (!url) return;
    let alive = true;
    const img = new Image();
    img.onload = () => alive && setState({ url, status: "ready" });
    img.onerror = () => alive && setState({ url, status: "error" });
    img.src = url;
    return () => {
      alive = false;
    };
  }, [url]);
  if (!url) return "ready";
  return state.url === url ? state.status : "loading";
}
type Zoom = "change" | "sheet";

const CHANGE_STROKE = "#c2410c";

function Boxes({ boxes, show, strokeWidth }: { boxes: DiffBox[]; show: boolean; strokeWidth: number }) {
  if (!show) return null;
  return (
    <g aria-hidden>
      {boxes.map((b, i) => (
        <rect
          key={i}
          x={b.x}
          y={b.y}
          width={b.w}
          height={b.h}
          fill={CHANGE_STROKE}
          fillOpacity={0.08}
          stroke={CHANGE_STROKE}
          strokeWidth={strokeWidth}
          rx={strokeWidth}
        />
      ))}
    </g>
  );
}

function Frame({
  vb,
  children,
  label,
  className,
}: {
  vb: DiffBox;
  children: ReactNode;
  label: string;
  className?: string;
}) {
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
      preserveAspectRatio="xMidYMid meet"
      className={cn("block h-auto max-h-[72vh] w-full bg-white", className)}
      style={{ aspectRatio: `${vb.w} / ${vb.h}` }}
    >
      {children}
    </svg>
  );
}

/**
 * Old and new render of one sheet in the same pixel space, with the changed regions outlined.
 * Swipe (slider), old only, new only, or side by side; zoomed to the changed area or the whole sheet.
 */
export function SheetCompare({
  oldUrl,
  newUrl,
  change,
  sheetLabel,
  oldLabel = "Before",
  newLabel = "After",
}: {
  oldUrl: string | null;
  newUrl: string | null;
  change: Pick<SheetChange, "boxes" | "width" | "height">;
  sheetLabel: string;
  oldLabel?: string;
  newLabel?: string;
}) {
  const clipId = useId().replace(/:/g, "");
  // Revision stamps and plot dates also differ between versions; only changes in the drawing area are shown.
  const boxes = useMemo(() => drawingOnly(change.boxes), [change.boxes]);
  const [mode, setMode] = useState<Mode>(oldUrl ? "swipe" : "new");
  const [zoom, setZoom] = useState<Zoom>(boxes.length ? "change" : "sheet");
  const [split, setSplit] = useState(50);
  const [showBoxes, setShowBoxes] = useState(true);
  const W = change.width || 2400;
  const H = change.height || 1714;
  const full: DiffBox = { x: 0, y: 0, w: W, h: H };
  const focus = useMemo(() => unionBox(boxes, W, H, 0.03), [boxes, W, H]);
  const vb = zoom === "change" && focus ? focus : full;
  const stroke = Math.max(2, vb.w / 400);
  const effectiveMode: Mode = !oldUrl && mode !== "new" ? "new" : mode;
  const oldState = useImageState(oldUrl);
  const newState = useImageState(newUrl);
  const loadingImages = oldState === "loading" || newState === "loading";
  const failedImages = oldState === "error" || newState === "error";

  const image = (url: string | null) =>
    url ? <image href={url} x={0} y={0} width={W} height={H} preserveAspectRatio="xMidYMin meet" /> : null;

  return (
    <div className="overflow-hidden rounded-lg border border-line bg-sunken/40">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-3 py-2">
        <Segmented<Mode>
          label="Comparison view"
          size="xs"
          value={effectiveMode}
          onChange={setMode}
          options={[
            { key: "swipe", label: "Swipe" },
            { key: "old", label: oldLabel },
            { key: "new", label: newLabel },
            { key: "side", label: "Side by side" },
          ]}
        />
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-[12px] text-ink-2">
            <input type="checkbox" checked={showBoxes} onChange={(e) => setShowBoxes(e.target.checked)} className="accent-[var(--color-accent)]" />
            Outline changes
          </label>
          <Segmented<Zoom>
            label="Zoom"
            size="xs"
            value={zoom}
            onChange={setZoom}
            options={[
              { key: "change", label: "Changed area" },
              { key: "sheet", label: "Whole sheet" },
            ]}
          />
        </div>
      </div>

      {!oldUrl ? (
        <p className="border-b border-line bg-warn-soft px-3 py-1.5 text-[12px] text-ink-2">
          The previous version has no stored drawing, so only the new sheet is shown.
        </p>
      ) : null}

      {effectiveMode === "side" ? (
        <div className="grid gap-px bg-line md:grid-cols-2">
          <figure className="bg-white">
            <figcaption className="border-b border-line bg-surface px-3 py-1 text-[12px] font-medium text-muted">{oldLabel}</figcaption>
            <Frame vb={vb} label={`${sheetLabel}, ${oldLabel.toLowerCase()}`}>
              {image(oldUrl)}
              <Boxes boxes={boxes} show={showBoxes} strokeWidth={stroke} />
            </Frame>
          </figure>
          <figure className="bg-white">
            <figcaption className="border-b border-line bg-surface px-3 py-1 text-[12px] font-medium text-muted">{newLabel}</figcaption>
            <Frame vb={vb} label={`${sheetLabel}, ${newLabel.toLowerCase()}`}>
              {image(newUrl)}
              <Boxes boxes={boxes} show={showBoxes} strokeWidth={stroke} />
            </Frame>
          </figure>
        </div>
      ) : (
        <div className="relative">
          <Frame vb={vb} label={`${sheetLabel}: ${effectiveMode === "swipe" ? `${oldLabel} left of the line, ${newLabel} right of it` : effectiveMode === "old" ? oldLabel : newLabel}`}>
            {effectiveMode === "swipe" ? (
              <>
                <defs>
                  <clipPath id={`old-${clipId}`}>
                    <rect x={vb.x} y={vb.y} width={(vb.w * split) / 100} height={vb.h} />
                  </clipPath>
                </defs>
                {image(newUrl)}
                <g clipPath={`url(#old-${clipId})`}>
                  <rect x={vb.x} y={vb.y} width={vb.w} height={vb.h} fill="#fff" />
                  {image(oldUrl)}
                </g>
                <line
                  x1={vb.x + (vb.w * split) / 100}
                  x2={vb.x + (vb.w * split) / 100}
                  y1={vb.y}
                  y2={vb.y + vb.h}
                  stroke="var(--color-accent)"
                  strokeWidth={stroke}
                />
              </>
            ) : (
              image(effectiveMode === "old" ? oldUrl : newUrl)
            )}
            <Boxes boxes={boxes} show={showBoxes} strokeWidth={stroke} />
          </Frame>
          {loadingImages ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
              <span className="inline-flex items-center gap-2 rounded-full border border-line bg-surface/95 px-3 py-1 text-[12px] text-ink-2 shadow-pop">
                <span className="size-3 animate-spin rounded-full border-2 border-line border-t-accent" aria-hidden />
                Loading the full-size drawings
              </span>
            </div>
          ) : null}
          {effectiveMode === "swipe" ? (
            <>
              <span className="pointer-events-none absolute top-2 left-2 rounded bg-ink/80 px-1.5 py-0.5 text-[11px] font-medium text-white">
                {oldLabel}
              </span>
              <span className="pointer-events-none absolute top-2 right-2 rounded bg-ink/80 px-1.5 py-0.5 text-[11px] font-medium text-white">
                {newLabel}
              </span>
              <input
                type="range"
                min={0}
                max={100}
                step={0.5}
                value={split}
                onChange={(e) => setSplit(Number(e.target.value))}
                aria-label={`Swipe between ${oldLabel.toLowerCase()} and ${newLabel.toLowerCase()}`}
                className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
              />
            </>
          ) : null}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-3 py-1.5 text-[12px] text-muted">
        <span>
          {boxes.length
            ? `${boxes.length} changed ${boxes.length === 1 ? "region" : "regions"} outlined`
            : "No changed pixels found between the two versions"}
          {loadingImages ? <span className="ml-2 text-ink-2">Loading the drawings…</span> : null}
          {failedImages ? <span className="ml-2 text-bad">A drawing did not load. Reload the page to try again.</span> : null}
        </span>
        <span className="font-mono tabular">
          {W} × {H} px
        </span>
      </div>
    </div>
  );
}
