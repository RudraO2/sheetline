"use client";
// Drawing viewer for the takeoff workspace. The sheet image sits on a stage measured in sheet units (PDF points when the
// page size is known); the view maps sheet units to screen pixels (screen = t + s * unit). Overlays are drawn in screen
// space so lines and labels stay crisp at any zoom. When the stored PNG would be upscaled, the visible part of the PDF
// page is rendered again at device resolution, so drawing lines stay sharp like in the PDF itself.
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Crosshair, Hand, Hash, Maximize, Minus, Pentagon, Plus, Ruler, Undo2 } from "lucide-react";
import { formatFeetInches, parseFeetInches, polygonAreaPx, polylineLengthPx, type Pt } from "@/lib/takeoff/geometry";
import { renderRegion, type PdfPage, type RegionTask, type TextHit, type View } from "@/lib/client/pdf-view";
import {
  centroid,
  orthoSnap,
  shapeLabel,
  type MeasureKind,
  type Measurement,
  type Space,
  type TakeoffItem,
  type TakeoffState,
  type Tool,
} from "@/lib/client/takeoff";
import { qty } from "@/lib/client/format";
import { cn } from "@/lib/client/cn";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/field";
import { Spinner } from "@/components/ui/states";

type Size = { w: number; h: number };
type Limits = { min: number; max: number; fit: number };

const TOOLS: { key: Tool; label: string; shortcut: string; icon: typeof Hand }[] = [
  { key: "pan", label: "Pan and select", shortcut: "V", icon: Hand },
  { key: "length", label: "Length", shortcut: "L", icon: Ruler },
  { key: "area", label: "Area", shortcut: "A", icon: Pentagon },
  { key: "count", label: "Count", shortcut: "C", icon: Hash },
  { key: "calibrate", label: "Calibrate scale", shortcut: "K", icon: Crosshair },
];

const HINTS: Record<Tool, string> = {
  pan: "Drag to move, scroll to zoom. Click a shape to select it, then press Delete to remove it.",
  length: "Click each corner along the wall. Double-click or press Enter to finish. Hold Shift for square lines.",
  area: "Click the corners of the area. Click the first point, double-click or press Enter to close it.",
  count: "Click each item to count it (door tags, outlets, fixtures). Each click adds one.",
  calibrate: "Click both ends of a dimension you can read on the sheet, then type its real length.",
};

const HIT_COLOR = "#e8590c";
const CHANGE_COLOR = "#e03131";

function fitView(size: Size, space: Space): View {
  const s = Math.min(size.w / space.w, size.h / space.h) * 0.96;
  return { s, tx: (size.w - space.w * s) / 2, ty: (size.h - space.h * s) / 2 };
}

function zoomAround(v: View, factor: number, cx: number, cy: number, lim: Limits): View {
  const s = Math.min(lim.max, Math.max(lim.min, v.s * factor));
  const k = s / v.s;
  return { s, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k };
}

const toScreen = (p: Pt, v: View): Pt => ({ x: v.tx + p.x * v.s, y: v.ty + p.y * v.s });
const toUnits = (p: Pt, v: View): Pt => ({ x: (p.x - v.tx) / v.s, y: (p.y - v.ty) / v.s });
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

function segDist(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

function inside(p: Pt, poly: Pt[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

const pts = (list: Pt[]) => list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

/** Drops points that sit on top of the previous one (double clicks). */
function dedupe(list: Pt[], minUnits: number) {
  const out: Pt[] = [];
  for (const p of list) if (!out.length || dist(out[out.length - 1], p) > minUnits) out.push(p);
  return out;
}

function Label({ at, text, color, anchor = "middle" }: { at: Pt; text: string; color: string; anchor?: "start" | "middle" | "end" }) {
  if (!text) return null;
  return (
    <text
      x={at.x}
      y={at.y}
      textAnchor={anchor}
      dominantBaseline="central"
      fontSize={11.5}
      fontWeight={600}
      fill={color}
      stroke="#ffffff"
      strokeWidth={3.5}
      strokeLinejoin="round"
      paintOrder="stroke"
      className="font-mono"
    >
      {text}
    </text>
  );
}

export type SheetViewerProps = {
  space: Space;
  baseSrc: string | null;
  baseNote?: string | null;
  /** Where the image on screen comes from, for the status line. */
  baseLabel?: string;
  /** Called while the view shows the image larger than its pixels (the parent can provide a sharper one). */
  onUpscaled?: () => void;
  /** Allow sharp re-renders of the visible region at deep zoom (off while a sharper base image is being drawn). */
  regionRenders?: boolean;
  page: PdfPage | null;
  state: TakeoffState;
  feetPerUnit: number | null;
  /** Scale picker shown at the bottom left of the drawing. */
  scaleControl: ReactNode;
  tool: Tool;
  onTool: (t: Tool) => void;
  activeItem: TakeoffItem | null;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onAdd: (kind: MeasureKind, points: Pt[]) => void;
  onDelete: (id: string) => void;
  onCalibrate: (a: Pt, b: Pt, feet: number) => void;
  onUndo: () => void;
  canUndo: boolean;
  hits: TextHit[] | null;
  changeBoxes: { x: number; y: number; w: number; h: number }[] | null;
  readOnly: boolean;
  children?: ReactNode;
};

export function SheetViewer(props: SheetViewerProps) {
  const {
    space,
    baseSrc,
    baseNote,
    baseLabel,
    onUpscaled,
    regionRenders = true,
    page,
    state,
    feetPerUnit,
    scaleControl,
    tool,
    onTool,
    activeItem,
    selectedId,
    onSelect,
    onAdd,
    onDelete,
    onCalibrate,
    onUndo,
    canUndo,
    hits,
    changeBoxes,
    readOnly,
    children,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const hdCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [view, setView] = useState<View | null>(null); // null = fit to the window
  const [natural, setNatural] = useState<Size | null>(null);
  const [draft, setDraft] = useState<Pt[]>([]);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [shift, setShift] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const [panning, setPanning] = useState(false);
  const [calPrompt, setCalPrompt] = useState(false);
  const [calText, setCalText] = useState("");
  const [calError, setCalError] = useState<string | null>(null);
  const [hd, setHd] = useState<{ v: View; w: number; h: number } | null>(null);
  const [hdBusy, setHdBusy] = useState(false);
  const [hdFailed, setHdFailed] = useState(false);

  // A draft belongs to the tool it was started with: when the parent switches tools, drop it.
  const [draftTool, setDraftTool] = useState<Tool>(tool);
  if (draftTool !== tool) {
    setDraftTool(tool);
    setDraft([]);
    setCalPrompt(false);
  }

  const fit = useMemo(() => (size ? fitView(size, space) : null), [size, space]);
  const limits = useMemo<Limits | null>(() => (fit ? { min: fit.s * 0.5, max: Math.max(fit.s * 40, 6), fit: fit.s } : null), [fit]);
  const v = view ?? fit;

  // Latest values for native listeners and rapid events (several wheel events can arrive between renders).
  const viewRef = useRef<View | null>(null);
  const limitsRef = useRef<Limits | null>(null);
  const spaceDownRef = useRef(false);
  useEffect(() => {
    viewRef.current = v;
    limitsRef.current = limits;
  });

  const applyView = (next: View) => {
    viewRef.current = next;
    setView(next);
  };

  // Size of the viewer.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const r = entry.contentRect;
      if (r.width > 0 && r.height > 0) setSize({ w: Math.round(r.width), h: Math.round(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Wheel: zoom at the cursor (mouse wheel, trackpad pinch), pan with two-finger scroll.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const cur = viewRef.current;
      const lim = limitsRef.current;
      if (!cur || !lim) return;
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const lines = e.deltaMode === 1;
      const dx = lines ? e.deltaX * 16 : e.deltaX;
      const dy = lines ? e.deltaY * 16 : e.deltaY;
      const zoom = e.ctrlKey || e.metaKey || lines || (dx === 0 && Math.abs(dy) >= 40 && Number.isInteger(dy));
      const next = zoom
        ? zoomAround(cur, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0018)), cx, cy, lim)
        : { ...cur, tx: cur.tx - (e.shiftKey ? dy : dx), ty: cur.ty - (e.shiftKey ? 0 : dy) };
      viewRef.current = next;
      setView(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Sharp view: re-render the visible part of the PDF page when the stored image would be upscaled.
  const dpr = typeof window === "undefined" ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  const imageRes = natural ? natural.w / space.w : 0; // image pixels per sheet unit
  const upscaled = !!v && imageRes > 0 && v.s * dpr > imageRes * 1.08;
  const needHd = !!page && !!v && space.unit === "pt" && !hdFailed && regionRenders && (imageRes === 0 ? !baseSrc : upscaled);
  useEffect(() => {
    if (upscaled) onUpscaled?.();
  }, [upscaled, onUpscaled]);
  const taskRef = useRef<RegionTask | null>(null);
  useEffect(() => {
    if (!page || !v || !size || !needHd) return;
    const timer = window.setTimeout(() => {
      taskRef.current?.cancel();
      const task = renderRegion(page, v, size, dpr);
      taskRef.current = task;
      setHdBusy(true);
      task.promise
        .then((canvas) => {
          if (taskRef.current !== task) return;
          const target = hdCanvasRef.current;
          if (target) {
            target.width = canvas.width;
            target.height = canvas.height;
            target.getContext("2d")?.drawImage(canvas, 0, 0);
            setHd({ v, w: size.w, h: size.h });
          }
          canvas.width = 0;
          canvas.height = 0;
          setHdBusy(false);
        })
        .catch((err: unknown) => {
          if (taskRef.current !== task) return;
          setHdBusy(false);
          const name = (err as { name?: string })?.name ?? "";
          if (!/Cancel/i.test(name)) setHdFailed(true);
        });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [page, v, size, needHd, dpr]);
  useEffect(() => () => taskRef.current?.cancel(), []);

  // ---------- pointer input ----------

  type Gesture = { id: number; mode: "press" | "pan"; sx: number; sy: number; v0: View; forced: boolean };
  const gestureRef = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, Pt>());
  const pinchRef = useRef<{ d0: number; mid0: Pt; v0: View } | null>(null);
  const lastClick = useRef<{ t: number; p: Pt } | null>(null);

  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = containerRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const clampToSheet = (p: Pt): Pt => ({ x: Math.max(0, Math.min(space.w, p.x)), y: Math.max(0, Math.min(space.h, p.y)) });

  function hitTest(sp: Pt, cur: View): string | null {
    let best: { id: string; d: number } | null = null;
    for (const m of state.measurements) {
      const sc = m.points.map((p) => toScreen(p, cur));
      let d = Infinity;
      if (m.kind === "count") d = Math.max(0, dist(sp, sc[0]) - 8);
      else {
        const closed = m.kind === "area";
        for (let i = 1; i < sc.length; i++) d = Math.min(d, segDist(sp, sc[i - 1], sc[i]));
        if (closed && sc.length > 2) {
          d = Math.min(d, segDist(sp, sc[sc.length - 1], sc[0]));
          if (inside(sp, sc)) d = Math.min(d, 4);
        }
      }
      if (d <= 7 && (!best || d < best.d)) best = { id: m.id, d };
    }
    return best?.id ?? null;
  }

  function finishDraft(list = draft) {
    const minUnits = v ? 2 / v.s : 0.5;
    const clean = dedupe(list, minUnits);
    if (tool === "length" && clean.length >= 2) onAdd("length", clean);
    if (tool === "area" && clean.length >= 3) onAdd("area", clean);
    setDraft([]);
  }

  function cancelDraft() {
    setDraft([]);
    setCalPrompt(false);
    setCalError(null);
  }

  /** Switching tools keeps a shape that is already complete; an unfinished one is dropped. */
  function switchTool(next: Tool) {
    if ((tool === "length" && draft.length >= 2) || (tool === "area" && draft.length >= 3)) finishDraft();
    else cancelDraft();
    onTool(next);
  }

  function click(sp: Pt, shiftKey: boolean, t: number) {
    const cur = viewRef.current;
    if (!cur) return;
    const prev = lastClick.current;
    const dbl = !!prev && t - prev.t < 350 && dist(prev.p, sp) < 8;
    lastClick.current = { t, p: sp };
    if (tool === "pan") {
      onSelect(hitTest(sp, cur));
      return;
    }
    if (readOnly) return;
    let u = clampToSheet(toUnits(sp, cur));
    if (tool === "count") {
      onAdd("count", [u]);
      return;
    }
    if (tool === "calibrate") {
      if (calPrompt) return;
      if (draft.length === 0) setDraft([u]);
      else {
        const b = shiftKey ? orthoSnap(draft[0], u) : u;
        if (dist(toScreen(draft[0], cur), toScreen(b, cur)) < 6) return;
        setDraft([draft[0], b]);
        setCalPrompt(true);
        setCalText("");
        setCalError(null);
      }
      return;
    }
    // length / area
    if (dbl) {
      finishDraft();
      return;
    }
    if (draft.length && shiftKey) u = orthoSnap(draft[draft.length - 1], u);
    if (tool === "area" && draft.length >= 3 && dist(sp, toScreen(draft[0], cur)) < 10) {
      finishDraft();
      return;
    }
    setDraft([...draft, u]);
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest("[data-viewer-ui]")) return;
    const el = containerRef.current;
    if (!el || !viewRef.current) return;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Some pointers cannot be captured (synthetic or already released); the gesture still works without it.
    }
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinchRef.current = { d0: Math.max(1, dist(a, b)), mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, v0: viewRef.current };
      gestureRef.current = null;
      setPanning(true);
      return;
    }
    const forced = e.button === 1 || e.button === 2 || spaceDownRef.current;
    gestureRef.current = { id: e.pointerId, mode: forced ? "pan" : "press", sx: p.x, sy: p.y, v0: viewRef.current, forced };
    if (forced) setPanning(true);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const p = local(e);
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, p);
    const pinch = pinchRef.current;
    const lim = limitsRef.current;
    if (pinch && pointers.current.size >= 2 && lim) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.max(1, dist(a, b));
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const s = Math.min(lim.max, Math.max(lim.min, pinch.v0.s * (d / pinch.d0)));
      const k = s / pinch.v0.s;
      applyView({ s, tx: mid.x - (pinch.mid0.x - pinch.v0.tx) * k, ty: mid.y - (pinch.mid0.y - pinch.v0.ty) * k });
      return;
    }
    const g = gestureRef.current;
    if (g && g.id === e.pointerId) {
      const dx = p.x - g.sx;
      const dy = p.y - g.sy;
      if (g.mode === "press" && Math.hypot(dx, dy) > 4) {
        g.mode = "pan";
        setPanning(true);
      }
      if (g.mode === "pan") applyView({ ...g.v0, tx: g.v0.tx + dx, ty: g.v0.ty + dy });
    }
    if (e.pointerType !== "touch" && tool !== "pan" && viewRef.current) {
      setCursor(toUnits(p, viewRef.current));
      if (e.shiftKey !== shift) setShift(e.shiftKey);
    }
  }

  function endPointer(e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) {
    pointers.current.delete(e.pointerId);
    const el = containerRef.current;
    try {
      if (el?.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    } catch {
      // already released
    }
    if (pinchRef.current) {
      if (pointers.current.size < 2) {
        pinchRef.current = null;
        gestureRef.current = null;
        setPanning(false);
      }
      return;
    }
    const g = gestureRef.current;
    gestureRef.current = null;
    setPanning(false);
    if (!g || g.id !== e.pointerId || cancelled) return;
    if (g.mode === "press" && !g.forced) click(local(e), e.shiftKey, e.timeStamp);
  }

  // ---------- keyboard ----------

  useEffect(() => {
    const isField = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true']");
    const zoomCenter = (factor: number) => {
      const cur = viewRef.current;
      const lim = limitsRef.current;
      const el = containerRef.current;
      if (!cur || !lim || !el) return;
      applyView(zoomAround(cur, factor, el.clientWidth / 2, el.clientHeight / 2, lim));
    };
    const onKey = (e: KeyboardEvent) => {
      if (isField(e.target)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (draft.length) setDraft(draft.slice(0, -1));
        else onUndo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      switch (e.key) {
        case "Escape":
          if (draft.length || calPrompt) cancelDraft();
          else if (selectedId) onSelect(null);
          else if (tool !== "pan") onTool("pan");
          break;
        case "Enter":
          if (draft.length && (tool === "length" || tool === "area")) {
            e.preventDefault();
            finishDraft();
          }
          break;
        case "Backspace":
        case "Delete":
          if (draft.length && !calPrompt) setDraft(draft.slice(0, -1));
          else if (selectedId && !readOnly) onDelete(selectedId);
          else return;
          e.preventDefault();
          break;
        case " ":
          e.preventDefault();
          if (!spaceDownRef.current) {
            spaceDownRef.current = true;
            setSpaceDown(true);
          }
          break;
        case "+":
        case "=":
          zoomCenter(1.25);
          break;
        case "-":
        case "_":
          zoomCenter(0.8);
          break;
        case "0":
        case "f":
        case "F":
          setView(null);
          break;
        case "Shift":
          setShift(true);
          break;
        default: {
          const k = e.key.toLowerCase();
          const map: Record<string, Tool> = { v: "pan", h: "pan", l: "length", a: "area", c: "count", k: "calibrate" };
          const next = map[k];
          if (next && (next === "pan" || !readOnly)) switchTool(next);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " ") {
        spaceDownRef.current = false;
        setSpaceDown(false);
      }
      if (e.key === "Shift") setShift(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  });

  // ---------- drawing ----------

  const colorOf = useMemo(() => new Map(state.items.map((i) => [i.id, i.color])), [state.items]);
  const countIndex = useMemo(() => {
    const per = new Map<string, number>();
    const out = new Map<string, number>();
    for (const m of state.measurements) {
      if (m.kind !== "count") continue;
      const n = (per.get(m.itemId) ?? 0) + 1;
      per.set(m.itemId, n);
      out.set(m.id, n);
    }
    return out;
  }, [state.measurements]);

  const draftColor = activeItem?.color ?? "#1f5fd1";
  const lastDraft = draft[draft.length - 1];
  const liveCursor = cursor && lastDraft && shift ? orthoSnap(lastDraft, cursor) : cursor;

  function renderShape(m: Measurement, cur: View) {
    const color = colorOf.get(m.itemId) ?? "#1f5fd1";
    const sel = m.id === selectedId;
    const sc = m.points.map((p) => toScreen(p, cur));
    if (m.kind === "count") {
      const c = sc[0];
      return (
        <g key={m.id}>
          {sel ? <circle cx={c.x} cy={c.y} r={13} fill="none" stroke={color} strokeWidth={2} strokeDasharray="3 2" /> : null}
          <circle cx={c.x} cy={c.y} r={8.5} fill={color} stroke="#fff" strokeWidth={1.5} opacity={0.92} />
          <text x={c.x} y={c.y} textAnchor="middle" dominantBaseline="central" fontSize={9} fontWeight={700} fill="#fff" className="font-mono">
            {countIndex.get(m.id) ?? ""}
          </text>
        </g>
      );
    }
    const label = shapeLabel(m, feetPerUnit);
    if (m.kind === "area") {
      const c = toScreen(centroid(m.points), cur);
      return (
        <g key={m.id}>
          <polygon points={pts(sc)} fill={color} fillOpacity={sel ? 0.24 : 0.13} stroke={color} strokeWidth={sel ? 3.2 : 2} strokeLinejoin="round" />
          {sc.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={sel ? 3.5 : 2.5} fill="#fff" stroke={color} strokeWidth={1.5} />
          ))}
          <Label at={c} text={label} color={color} />
        </g>
      );
    }
    let li = 1;
    let best = -1;
    for (let i = 1; i < sc.length; i++) {
      const d = dist(sc[i - 1], sc[i]);
      if (d > best) {
        best = d;
        li = i;
      }
    }
    const a = sc[li - 1];
    const b = sc[li];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 10 };
    return (
      <g key={m.id}>
        {sel ? <polyline points={pts(sc)} fill="none" stroke={color} strokeOpacity={0.25} strokeWidth={10} strokeLinecap="round" strokeLinejoin="round" /> : null}
        <polyline points={pts(sc)} fill="none" stroke={color} strokeWidth={sel ? 3.2 : 2.4} strokeLinecap="round" strokeLinejoin="round" />
        {sc.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r={sel ? 3.5 : 2.4} fill="#fff" stroke={color} strokeWidth={1.5} />
        ))}
        <Label at={mid} text={label} color={color} />
      </g>
    );
  }

  function renderDraft(cur: View) {
    if (!draft.length) return null;
    const sc = draft.map((p) => toScreen(p, cur));
    const withCursor = liveCursor && !calPrompt ? [...draft, liveCursor] : draft;
    const scc = withCursor.map((p) => toScreen(p, cur));
    if (tool === "calibrate") {
      const a = sc[0];
      const b = scc[scc.length - 1];
      const lenUnits = withCursor.length > 1 ? dist(withCursor[0], withCursor[withCursor.length - 1]) : 0;
      return (
        <g>
          <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#0e1726" strokeWidth={2} strokeDasharray="6 3" />
          <circle cx={a.x} cy={a.y} r={4} fill="#fff" stroke="#0e1726" strokeWidth={2} />
          {withCursor.length > 1 ? <circle cx={b.x} cy={b.y} r={4} fill="#fff" stroke="#0e1726" strokeWidth={2} /> : null}
          {feetPerUnit != null && lenUnits > 0 ? (
            <Label at={{ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 12 }} text={`now reads ${formatFeetInches(lenUnits * feetPerUnit, 2)}`} color="#0e1726" />
          ) : null}
        </g>
      );
    }
    if (tool === "area") {
      const area = withCursor.length >= 3 && feetPerUnit != null ? polygonAreaPx(withCursor) * feetPerUnit * feetPerUnit : null;
      const c = toScreen(centroid(withCursor), cur);
      const nearFirst = liveCursor && draft.length >= 3 && dist(toScreen(liveCursor, cur), sc[0]) < 10;
      return (
        <g>
          <polygon points={pts(scc)} fill={draftColor} fillOpacity={0.1} stroke={draftColor} strokeWidth={2} strokeDasharray="6 3" />
          {sc.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={i === 0 && nearFirst ? 6 : 3} fill="#fff" stroke={draftColor} strokeWidth={2} />
          ))}
          {area != null ? <Label at={c} text={`${qty(Math.round(area), 0)} SF`} color={draftColor} /> : null}
        </g>
      );
    }
    // length
    const total = feetPerUnit != null ? polylineLengthPx(withCursor) * feetPerUnit : null;
    const segFt = feetPerUnit != null && liveCursor && lastDraft ? dist(lastDraft, liveCursor) * feetPerUnit : null;
    const end = scc[scc.length - 1];
    return (
      <g>
        <polyline points={pts(sc)} fill="none" stroke={draftColor} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
        {liveCursor ? (
          <line x1={sc[sc.length - 1].x} y1={sc[sc.length - 1].y} x2={end.x} y2={end.y} stroke={draftColor} strokeWidth={2} strokeDasharray="6 3" />
        ) : null}
        {sc.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r={3} fill="#fff" stroke={draftColor} strokeWidth={2} />
        ))}
        {total != null ? (
          <Label
            at={{ x: end.x + 14, y: end.y - 14 }}
            anchor="start"
            text={segFt != null && draft.length > 1 ? `${formatFeetInches(segFt, 2)}  (total ${formatFeetInches(total, 2)})` : formatFeetInches(total, 2)}
            color={draftColor}
          />
        ) : null}
      </g>
    );
  }

  function applyCalibration() {
    if (draft.length < 2) return;
    const raw = calText.trim();
    const ft = parseFeetInches(raw) ?? (/^\d+(\.\d+)?$/.test(raw) ? parseFloat(raw) : null);
    if (ft == null || !(ft > 0)) {
      setCalError(`Type a length like 24'-6" or 24.5`);
      return;
    }
    onCalibrate(draft[0], draft[1], ft);
    setDraft([]);
    setCalPrompt(false);
    setCalError(null);
    onTool("pan");
  }

  const zoomPct = v && fit ? Math.round((v.s / fit.s) * 100) : 100;
  const hdTransform = hd && v ? `translate(${v.tx - hd.v.tx * (v.s / hd.v.s)}px, ${v.ty - hd.v.ty * (v.s / hd.v.s)}px) scale(${v.s / hd.v.s})` : undefined;
  const cursorStyle = panning ? "grabbing" : spaceDown || tool === "pan" ? "grab" : readOnly ? "default" : "crosshair";
  const zoomBy = (f: number) => {
    const cur = viewRef.current;
    const lim = limitsRef.current;
    if (!cur || !lim || !size) return;
    applyView(zoomAround(cur, f, size.w / 2, size.h / 2, lim));
  };

  return (
    <div
      ref={containerRef}
      className="relative h-full min-h-[360px] w-full touch-none overflow-hidden bg-[#e4e8ee] select-none"
      style={{ cursor: cursorStyle }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => endPointer(e, false)}
      onPointerCancel={(e) => endPointer(e, true)}
      onPointerLeave={() => setCursor(null)}
      onContextMenu={(e) => e.preventDefault()}
      role="application"
      aria-label="Drawing sheet. Use the toolbar or keys V, L, A, C, K to pick a tool."
    >
      {v ? (
        <div
          className="absolute top-0 left-0 origin-top-left bg-white shadow-[0_1px_4px_rgb(16_24_40/0.18)]"
          style={{ width: space.w, height: space.h, transform: `translate(${v.tx}px, ${v.ty}px) scale(${v.s})` }}
        >
          {baseSrc ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={baseSrc}
              alt="Drawing sheet"
              draggable={false}
              className="block h-full w-full"
              onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            />
          ) : null}
        </div>
      ) : null}

      <canvas
        ref={hdCanvasRef}
        aria-hidden
        className="pointer-events-none absolute top-0 left-0 origin-top-left"
        style={{ width: hd?.w ?? 0, height: hd?.h ?? 0, transform: hdTransform, display: hd && needHd ? "block" : "none" }}
      />

      {v ? (
        <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
          {changeBoxes?.map((b, i) => {
            const a = toScreen({ x: b.x, y: b.y }, v);
            return (
              <rect
                key={`c${i}`}
                x={a.x - 4}
                y={a.y - 4}
                width={b.w * v.s + 8}
                height={b.h * v.s + 8}
                rx={6}
                fill={CHANGE_COLOR}
                fillOpacity={0.05}
                stroke={CHANGE_COLOR}
                strokeWidth={1.8}
                strokeDasharray="7 4"
              />
            );
          })}
          {state.measurements.map((m) => renderShape(m, v))}
          {hits?.map((h, i) => {
            const a = toScreen({ x: h.x, y: h.y }, v);
            return (
              <rect
                key={`h${i}`}
                x={a.x - 4}
                y={a.y - 4}
                width={Math.max(10, h.w * v.s + 8)}
                height={Math.max(10, h.h * v.s + 8)}
                rx={4}
                fill={HIT_COLOR}
                fillOpacity={0.14}
                stroke={HIT_COLOR}
                strokeWidth={2}
              />
            );
          })}
          {renderDraft(v)}
        </svg>
      ) : null}

      {!baseSrc ? (
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="rounded-lg border border-line bg-surface px-4 py-3 shadow-card">
            <Spinner label={baseNote ?? "Loading the drawing"} />
          </div>
        </div>
      ) : null}

      {/* Tools */}
      <div data-viewer-ui className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-2" style={{ cursor: "default" }}>
        <div role="toolbar" aria-label="Takeoff tools" className="flex items-center gap-0.5 rounded-lg border border-line bg-surface/95 p-1 shadow-pop backdrop-blur">
          {TOOLS.map((t) => {
            const Icon = t.icon;
            const on = tool === t.key;
            const disabled = readOnly && t.key !== "pan";
            return (
              <button
                key={t.key}
                type="button"
                title={`${t.label} (${t.shortcut})`}
                aria-label={t.label}
                aria-pressed={on}
                disabled={disabled}
                onClick={() => switchTool(t.key)}
                className={cn(
                  "flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                  on ? "bg-accent text-white" : "text-ink-2 hover:bg-sunken hover:text-ink",
                )}
              >
                <Icon className="size-4" aria-hidden />
                <span className="hidden xl:inline">{t.label === "Pan and select" ? "Pan" : t.label === "Calibrate scale" ? "Calibrate" : t.label}</span>
              </button>
            );
          })}
          <span className="mx-1 h-5 w-px bg-line" aria-hidden />
          <button
            type="button"
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            disabled={readOnly || (!canUndo && !draft.length)}
            onClick={() => (draft.length ? setDraft(draft.slice(0, -1)) : onUndo())}
            className="flex size-8 items-center justify-center rounded-md text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-40"
          >
            <Undo2 className="size-4" aria-hidden />
          </button>
        </div>
        {activeItem && tool !== "pan" && tool !== "calibrate" ? (
          <div className="flex h-10 items-center gap-2 rounded-lg border border-line bg-surface/95 px-3 text-[12px] shadow-pop backdrop-blur">
            <span className="size-2.5 rounded-full" style={{ background: activeItem.color }} aria-hidden />
            <span className="text-muted">Measuring</span>
            <span className="max-w-[220px] truncate font-medium text-ink">{activeItem.name}</span>
            <span className="font-mono text-muted">{activeItem.unit}</span>
          </div>
        ) : null}
      </div>

      {/* Hint and draft controls */}
      {!readOnly && (tool !== "pan" || draft.length) && !calPrompt ? (
        <div data-viewer-ui className="absolute top-16 left-3 z-10 max-w-[min(560px,calc(100%-24px))]" style={{ cursor: "default" }}>
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface/95 px-3 py-2 text-[12px] text-ink-2 shadow-pop backdrop-blur">
            <span className="min-w-0 flex-1">{HINTS[tool]}</span>
            {draft.length && (tool === "length" || tool === "area") ? (
              <span className="flex gap-1.5">
                <Button size="xs" variant="primary" onClick={() => finishDraft()} disabled={draft.length < (tool === "area" ? 3 : 2)}>
                  Finish
                </Button>
                <Button size="xs" onClick={() => setDraft(draft.slice(0, -1))}>
                  Undo point
                </Button>
                <Button size="xs" variant="ghost" onClick={cancelDraft}>
                  Cancel
                </Button>
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Calibration prompt */}
      {calPrompt && draft.length === 2 ? (
        <div data-viewer-ui className="absolute top-16 left-3 z-20 w-[320px]" style={{ cursor: "default" }}>
          <form
            className="rounded-lg border border-line bg-surface p-3 shadow-pop"
            onSubmit={(e) => {
              e.preventDefault();
              applyCalibration();
            }}
          >
            <label htmlFor="cal-len" className="text-[13px] font-medium text-ink">
              Real length of the line you drew
            </label>
            <p className="mt-0.5 text-[12px] text-muted">Read it off the dimension string, for example 24&apos;-6&quot;.</p>
            <div className="mt-2 flex gap-2">
              <input
                id="cal-len"
                autoFocus
                value={calText}
                onChange={(e) => setCalText(e.target.value)}
                placeholder={`24'-6"`}
                className={cn(inputClass, "h-8 font-mono")}
                aria-invalid={calError ? true : undefined}
              />
              <Button size="sm" variant="primary" type="submit">
                Apply
              </Button>
              <Button size="sm" variant="ghost" onClick={cancelDraft}>
                Cancel
              </Button>
            </div>
            {calError ? <p className="mt-1.5 text-[12px] text-bad">{calError}</p> : null}
          </form>
        </div>
      ) : null}

      {/* Selected shape */}
      {selectedId && tool === "pan" && !readOnly ? (
        <div data-viewer-ui className="absolute top-16 left-3 z-10" style={{ cursor: "default" }}>
          <div className="flex items-center gap-2 rounded-lg border border-line bg-surface/95 px-3 py-1.5 text-[12px] shadow-pop">
            <span className="text-ink-2">Shape selected</span>
            <Button size="xs" variant="danger" onClick={() => onDelete(selectedId)}>
              Delete
            </Button>
            <Button size="xs" variant="ghost" onClick={() => onSelect(null)}>
              Done
            </Button>
          </div>
        </div>
      ) : null}

      {/* Scale and render status */}
      <div data-viewer-ui className="absolute bottom-3 left-3 z-10 flex flex-wrap items-center gap-2 text-[12px]" style={{ cursor: "default" }}>
        {scaleControl}
        {baseSrc ? (
          <span className="hidden rounded-md border border-line bg-surface/95 px-2 py-1 text-muted shadow-card sm:inline">
            {hdBusy ? "Sharpening this view…" : needHd && hd && !hdFailed ? "Sharp view from the PDF" : baseLabel ?? "Stored image"}
          </span>
        ) : null}
      </div>

      {/* Zoom */}
      <div data-viewer-ui className="absolute right-3 bottom-3 z-10 flex items-center gap-0.5 rounded-lg border border-line bg-surface/95 p-1 shadow-pop" style={{ cursor: "default" }}>
        <button type="button" aria-label="Zoom out (-)" title="Zoom out (-)" onClick={() => zoomBy(0.8)} className="flex size-7 items-center justify-center rounded-md text-ink-2 hover:bg-sunken">
          <Minus className="size-4" aria-hidden />
        </button>
        <span className="w-12 text-center font-mono text-[12px] text-ink-2 tabular" aria-live="polite">
          {zoomPct}%
        </span>
        <button type="button" aria-label="Zoom in (+)" title="Zoom in (+)" onClick={() => zoomBy(1.25)} className="flex size-7 items-center justify-center rounded-md text-ink-2 hover:bg-sunken">
          <Plus className="size-4" aria-hidden />
        </button>
        <button type="button" aria-label="Fit the sheet (F)" title="Fit the sheet (F)" onClick={() => setView(null)} className="flex size-7 items-center justify-center rounded-md text-ink-2 hover:bg-sunken">
          <Maximize className="size-4" aria-hidden />
        </button>
      </div>

      {children}
    </div>
  );
}
