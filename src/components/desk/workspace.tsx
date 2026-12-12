"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Copy, Eye, EyeOff, Play, RefreshCw, Sparkles } from "lucide-react";
import type { TakeoffSuggestion } from "@/lib/types";
import type { CalcLine } from "@/lib/takeoff/drywall";
import { errorMessage, retryTakeoff, startSheet, type DeliveryResult, type DeskSheetDetail } from "@/lib/client/api";
import { useDeskQueue, useDeskSheet, useWorkspace } from "@/lib/client/hooks";
import { revalidatePrefix } from "@/lib/client/use-get";
import { drawingOnly } from "@/lib/client/image";
import { dateOnly, dateTime, disciplineLabel, money, plural, qty, sheetLabel, spanLabel } from "@/lib/client/format";
import { defaultWallHeight } from "@/lib/takeoff/auto";
import { tradeWords } from "@/lib/domain/locale";
import { mergeSuggestions, NOTES_ITEM } from "@/lib/takeoff/assist";
import { findText, openPage, pageSize, pageTextOf, renderFullPage, type PdfPage, type TextHit } from "@/lib/client/pdf-view";
import {
  deliveryLines,
  itemMeasurements,
  KIND_UNIT,
  loadTakeoff,
  isEdited,
  newId,
  rederiveItems,
  seedFromAi,
  nextColor,
  resolveScale,
  saveTakeoff,
  SCALE_PRESETS,
  toQuantityInputs,
  UNIT_KIND,
  type MeasureKind,
  type Pt,
  type Space,
  type TakeoffItem,
  type TakeoffState,
  type Tool,
} from "@/lib/client/takeoff";
import { cn } from "@/lib/client/cn";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, Disclosure } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { Countdown } from "@/components/ui/countdown";
import { inputClass } from "@/components/ui/field";
import { ErrorState, Notice, Skeleton, Spinner } from "@/components/ui/states";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { RushChip, SheetStatusChip } from "@/components/status";
import { SheetViewer } from "./sheet-viewer";
import { ItemsPanel, type ItemActions } from "./items-panel";
import { SuggestionsPanel } from "./suggestions-panel";
import { DrywallPanel, type WallSource } from "./drywall-panel";
import { DeliverPanel } from "./deliver-panel";

type PanelTab = "items" | "tools";
type Detail = DeskSheetDetail;
type FindState = { label: string; tokens: string[]; hits: TextHit[]; missing: string[]; itemName: string };

const DEFAULT_NAMES: Record<MeasureKind, string> = { length: "Wall length", area: "Area", count: "Count" };

export function TakeoffWorkspace() {
  const params = useParams<{ id: string }>();
  const id = typeof params?.id === "string" ? params.id : null;
  const { detail, error, loading, refresh } = useDeskSheet(id);
  // While Claude works on the sheet (or it waits for the drawing), poll every 4 s so its lines appear on their own.
  const ai = detail?.sheet.ai;
  const open = detail ? ["queued", "in_progress", "review"].includes(detail.sheet.status) : false;
  const aiPending = open && !!ai && (ai.status === "running" || (ai.status === "waiting" && !!detail?.sheet.imageUrl));
  useDeskSheet(aiPending ? id : null, 4000);

  if (!detail) {
    if (error && !loading) {
      const missing = error.status === 404;
      return (
        <div className="mx-auto w-full max-w-xl px-4 py-12">
          <Card>
            <ErrorState
              title={missing ? "This sheet does not exist" : "The sheet did not load"}
              message={missing ? "It may belong to a sandbox that was reset. Pick a sheet from the queue." : error.message}
              onRetry={missing ? undefined : () => void refresh()}
            >
              <ButtonLink href="/desk" size="sm" className="mt-4">
                Back to the queue
              </ButtonLink>
            </ErrorState>
          </Card>
        </div>
      );
    }
    return <WorkspaceSkeleton />;
  }
  // A finished Claude run remounts the workspace once, so its lines load into the review table.
  return <Workspace key={`${detail.sheet.id}:${detail.sheet.ai?.finishedAt ?? ""}`} detail={detail} refresh={refresh} />;
}

export function WorkspaceSkeleton() {
  return (
    <div className="flex min-h-[70vh] flex-1 flex-col">
      <div className="flex items-center gap-4 border-b border-line bg-surface px-4 py-3">
        <Skeleton className="h-5 w-16" />
        <Skeleton className="h-6 w-72" />
      </div>
      <div className="flex flex-1 flex-col lg:flex-row">
        <div className="flex flex-1 items-center justify-center bg-[#e4e8ee]">
          <Spinner label="Loading the sheet" />
        </div>
        <div className="space-y-3 border-l border-line bg-surface p-4 lg:w-[440px]">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      </div>
    </div>
  );
}

function blockedReason(sheet: Detail["sheet"]): string | null {
  if (!sheet.tradeRelevant || sheet.status === "excluded") return "This sheet has no drywall or paint work, so it is not in the queue and is never billed.";
  if (sheet.status === "unchanged") return "The architect replaced this sheet, but nothing visible changed. There is nothing to re-measure and nothing to bill.";
  if (!sheet.dueAt) return "The customer has not submitted this sheet yet.";
  return null;
}

function kindText(sheet: Detail["sheet"]) {
  if (sheet.kind === "revised") return sheet.addendumNumber ? `Revised in Addendum ${sheet.addendumNumber}` : "Revised in an addendum";
  if (sheet.kind === "added") return "Added in an addendum";
  return "First takeoff";
}

function Workspace({ detail, refresh }: { detail: Detail; refresh: () => Promise<void> }) {
  const sheet = detail.sheet;
  const sheetId = sheet.id;
  const done = sheet.status === "delivered" || sheet.status === "credited";
  const blocked = blockedReason(sheet);
  const readOnly = done || !!blocked;
  const fileUrl = detail.setFileUrl;
  const pageIndex = detail.pageIndex ?? sheet.pageIndex;

  // Reading the workspace notes the sandbox clock (due times are decided on it).
  useWorkspace();
  const queue = useDeskQueue("mine");
  const nextHref = useMemo(() => {
    const next = (queue.sheets ?? []).find((s) => s.id !== sheetId);
    return next ? `/desk/sheets/${next.id}` : null;
  }, [queue.sheets, sheetId]);

  // Claude's lines are in the customer's units: feet for US customers, metres elsewhere. takeoff.wallHeightFt holds the
  // wall height in those units (metres on a metric sheet).
  const units: "imperial" | "metric" = sheet.ai?.units ?? sheet.unitSystem ?? "imperial";
  const metric = units === "metric";
  const boardWord = tradeWords(sheet.country).board;
  const aiHeight = (metric ? sheet.ai?.wallHeightM : sheet.ai?.wallHeightFt) ?? null;

  // ---------- takeoff state (kept in this browser until delivered) ----------
  const [takeoff, setTakeoff] = useState<TakeoffState>(() => {
    const local = loadTakeoff(sheetId);
    if (done || !sheet.ai || sheet.ai.status !== "done") return local;
    return seedFromAi(local, sheet.quantities, { finishedAt: sheet.ai.finishedAt, wallHeightFt: aiHeight });
  });
  useEffect(() => saveTakeoff(sheetId, takeoff), [sheetId, takeoff]);
  const [history, setHistory] = useState<string[]>([]);
  const [tool, setTool] = useState<Tool>("pan");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<PanelTab>("items");
  const [find, setFind] = useState<FindState | null>(null);
  const [findBusy, setFindBusy] = useState(false);
  const [showChanges, setShowChanges] = useState(true);
  const [showPrevious, setShowPrevious] = useState(false);
  const [delivery, setDelivery] = useState<DeliveryResult | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);

  // ---------- the drawing: PDF page (sharp view, text layer) and the base image ----------
  const [pdf, setPdf] = useState<{ page: PdfPage | null; error: string | null }>({ page: null, error: null });
  useEffect(() => {
    if (!fileUrl) return;
    let alive = true;
    let opened: PdfPage | null = null;
    openPage(fileUrl, pageIndex).then(
      (p) => {
        opened = p;
        if (alive) setPdf({ page: p, error: null });
      },
      (e: unknown) => {
        if (alive) setPdf({ page: null, error: errorMessage(e) });
      },
    );
    return () => {
      alive = false;
      opened?.cleanup();
    };
  }, [fileUrl, pageIndex]);

  const [rendered, setRendered] = useState<{ url: string | null; error: string | null }>({ url: null, error: null });
  useEffect(() => {
    if (sheet.imageUrl || !fileUrl || !pdf.page) return;
    let alive = true;
    let url: string | null = null;
    renderFullPage(fileUrl, pageIndex, 2400).then(
      (r) => {
        url = URL.createObjectURL(r.blob);
        if (alive) setRendered({ url, error: null });
        else URL.revokeObjectURL(url);
      },
      (e: unknown) => {
        if (alive) setRendered({ url: null, error: errorMessage(e) });
      },
    );
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [sheet.imageUrl, fileUrl, pdf.page, pageIndex]);

  // Sharper base image: the first time the estimator zooms past the stored image's resolution, render the whole page
  // at twice the stored width once, in the background (pdf.js draws in small slices, so the page stays usable). After
  // that, zooming and panning stay crisp at no extra cost. Region renders in the viewer cover even deeper zooms.
  const [hiRes, setHiRes] = useState<{ url: string | null; state: "idle" | "rendering" | "ready" | "failed" }>({ url: null, state: "idle" });
  const hiResStarted = useRef(false);
  const hiResUrl = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (hiResUrl.current) URL.revokeObjectURL(hiResUrl.current);
    },
    [],
  );
  function wantSharper() {
    if (hiResStarted.current || !fileUrl || !pdf.page) return;
    if (Math.min(window.screen.width, window.screen.height) < 700) return; // phones: memory
    hiResStarted.current = true;
    setHiRes({ url: null, state: "rendering" });
    renderFullPage(fileUrl, pageIndex, 4800).then(
      (r) => {
        const url = URL.createObjectURL(r.blob);
        hiResUrl.current = url;
        setHiRes({ url, state: "ready" });
      },
      () => setHiRes({ url: null, state: "failed" }),
    );
  }

  // Page size: from the stored text layer, else from the PDF, else the image itself (then only calibration works).
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const needImgSize = !detail.page && !!sheet.imageUrl && (!fileUrl || !!pdf.error);
  useEffect(() => {
    if (!needImgSize || !sheet.imageUrl) return;
    const img = new Image();
    img.onload = () => setImgSize({ w: img.naturalWidth, h: img.naturalHeight });
    img.src = sheet.imageUrl;
    return () => {
      img.onload = null;
    };
  }, [needImgSize, sheet.imageUrl]);

  const space = useMemo<Space | null>(() => {
    if (detail.page) return { w: detail.page.width, h: detail.page.height, unit: "pt" };
    if (pdf.page) {
      const s = pageSize(pdf.page);
      return { w: s.width, h: s.height, unit: "pt" };
    }
    if (imgSize) return { w: imgSize.w, h: imgSize.h, unit: "px" };
    return null;
  }, [detail.page, pdf.page, imgSize]);

  const previous = detail.previous;
  const previousImage = showPrevious && previous?.imageUrl ? previous.imageUrl : null;
  const baseSrc = previousImage ?? hiRes.url ?? sheet.imageUrl ?? rendered.url;
  const noDrawing = !sheet.imageUrl && (!fileUrl || !!pdf.error || !!rendered.error);
  const baseLabel = previousImage
    ? `Showing ${previous ? sheetLabel(previous) : "the previous version"}`
    : hiRes.state === "ready"
      ? "Sharp copy from the PDF"
      : hiRes.state === "rendering"
        ? "Drawing a sharper copy from the PDF…"
        : sheet.imageUrl
          ? "Stored image"
          : "Rendered from the PDF";

  const scale = useMemo(() => resolveScale(takeoff.scale, detail.scaleText ?? sheet.scaleText, space), [takeoff.scale, detail.scaleText, sheet.scaleText, space]);

  const changeBoxes = useMemo(() => {
    const c = sheet.change;
    const boxes = c ? drawingOnly(c.boxes) : [];
    if (!showChanges || !space || !c || !c.visiblyChanged || !boxes.length || !(c.width > 0)) return null;
    const k = space.w / c.width;
    const ky = c.height > 0 ? space.h / c.height : k;
    return boxes.map((b) => ({ x: b.x * k, y: b.y * ky, w: b.w * k, h: b.h * ky }));
  }, [sheet.change, showChanges, space]);

  // ---------- item and measurement actions ----------
  const activeItem = takeoff.items.find((i) => i.id === takeoff.activeItemId) ?? null;

  function addItem(p: Omit<TakeoffItem, "id" | "color">, activate: boolean) {
    const id = newId();
    setTakeoff((s) => ({ ...s, items: [...s.items, { ...p, id, color: nextColor(s.items) }], activeItemId: activate ? id : s.activeItemId }));
    return id;
  }

  function updateItem(id: string, patch: Partial<TakeoffItem>) {
    // Typing a number over a derived Claude line keeps it as typed (it is no longer re-worked out from the lengths).
    setTakeoff((s) => ({
      ...s,
      items: s.items.map((i) => (i.id === id ? { ...i, ...patch, ...(i.ai && patch.qty !== undefined ? { ai: { ...i.ai, rederived: false } } : {}) } : i)),
    }));
  }

  /** Claude line: measure it on the sheet instead of using Claude's number (the original stays with the delivery). */
  function remeasure(id: string) {
    const item = takeoff.items.find((i) => i.id === id);
    const kind = item ? UNIT_KIND[item.unit] : undefined;
    if (!item || !kind || readOnly) return;
    setTakeoff((s) => ({ ...s, items: s.items.map((i) => (i.id === id ? { ...i, mode: "measured", qty: null } : i)), activeItemId: id }));
    setSelectedId(null);
    setTool(kind);
  }

  /** Claude line: back to Claude's original name, unit and number. */
  function restore(id: string) {
    setTakeoff((s) => ({
      ...s,
      items: s.items.map((i) =>
        i.id === id && i.ai ? { ...i, name: i.ai.original.item, unit: i.ai.original.unit, qty: i.ai.original.qty, mode: "typed", basis: i.ai.basis, ai: { ...i.ai, rederived: false } } : i,
      ),
      measurements: s.measurements.filter((m) => m.itemId !== id),
    }));
  }

  async function rerunClaude() {
    setRerunning(true);
    setRerunError(null);
    try {
      await retryTakeoff(sheetId);
      await Promise.all([refresh(), revalidatePrefix("/api/desk/queue")]);
    } catch (e) {
      setRerunError(errorMessage(e));
    } finally {
      setRerunning(false);
    }
  }

  function removeItem(id: string) {
    setTakeoff((s) => ({
      ...s,
      items: s.items.filter((i) => i.id !== id),
      measurements: s.measurements.filter((m) => m.itemId !== id),
      activeItemId: s.activeItemId === id ? null : s.activeItemId,
    }));
    if (activeItem?.id === id) setTool("pan");
  }

  function activate(id: string) {
    const item = takeoff.items.find((i) => i.id === id);
    if (!item || readOnly) return;
    setTakeoff((s) => ({ ...s, activeItemId: id }));
    const kind = item.mode === "measured" ? UNIT_KIND[item.unit] : undefined;
    if (kind) setTool(kind);
  }

  /** Item new shapes of this kind go to: the active one if it matches, else the last matching one, else a new one. */
  function itemFor(kind: MeasureKind): string {
    const unit = KIND_UNIT[kind];
    if (activeItem && activeItem.mode === "measured" && activeItem.unit === unit) return activeItem.id;
    const last = [...takeoff.items].reverse().find((i) => i.mode === "measured" && i.unit === unit);
    if (last) {
      setTakeoff((s) => ({ ...s, activeItemId: last.id }));
      return last.id;
    }
    const n = takeoff.items.filter((i) => i.unit === unit).length + 1;
    return addItem({ name: `${DEFAULT_NAMES[kind]} ${n}`, unit, mode: "measured", qty: null, source: "estimator" }, true);
  }

  function pickTool(t: Tool) {
    setSelectedId(null);
    setTool(t);
    if (t === "length" || t === "area" || t === "count") itemFor(t);
  }

  function addMeasurement(kind: MeasureKind, points: Pt[]) {
    const itemId = itemFor(kind);
    const id = newId();
    setTakeoff((s) => ({ ...s, measurements: [...s.measurements, { id, itemId, kind, points }] }));
    setHistory((h) => [...h, id]);
  }

  function deleteMeasurement(id: string) {
    setTakeoff((s) => ({ ...s, measurements: s.measurements.filter((m) => m.id !== id) }));
    setSelectedId(null);
  }

  function undo() {
    const ids = new Set(takeoff.measurements.map((m) => m.id));
    const h = [...history];
    while (h.length && !ids.has(h[h.length - 1])) h.pop();
    const last = h.pop();
    setHistory(h);
    if (last) deleteMeasurement(last);
  }

  function calibrate(a: Pt, b: Pt, feet: number) {
    if (!space) return;
    const units = Math.hypot(b.x - a.x, b.y - a.y);
    if (!(units > 0)) return;
    setTakeoff((s) => ({ ...s, scale: { mode: "calibrated", feetPerUnit: feet / units, refFeet: feet, refUnits: units, spaceUnit: space.unit } }));
  }

  function applySuggestion(sg: TakeoffSuggestion) {
    const kind = UNIT_KIND[sg.unit];
    if (sg.qty == null && kind) {
      addItem({ name: sg.item, unit: sg.unit, mode: "measured", qty: null, source: "estimator", basis: sg.basis, confidence: sg.confidence, fromSuggestion: true }, true);
      setSelectedId(null);
      setTool(kind);
      return;
    }
    addItem(
      { name: sg.item, unit: sg.unit, mode: "typed", qty: sg.qty, source: sg.qty != null ? "ai" : "estimator", basis: sg.basis, confidence: sg.confidence, fromSuggestion: true },
      false,
    );
  }

  async function findOnSheet(label: string, tokens: string[], itemName: string) {
    if (!pdf.page || !fileUrl) return;
    setFindBusy(true);
    try {
      const text = await pageTextOf(fileUrl, pdf.page, pageIndex);
      const hits = findText(text, tokens);
      const missing = tokens.filter((t) => findText(text, [t]).length === 0);
      setFind({ label, tokens, hits, missing, itemName });
    } catch (e) {
      setFind({ label: `${label} (${errorMessage(e)})`, tokens, hits: [], missing: tokens, itemName });
    } finally {
      setFindBusy(false);
    }
  }

  function countHits() {
    if (!find || !find.hits.length) return;
    const existing = takeoff.items.find((i) => i.mode === "measured" && i.unit === "EA" && i.name.trim().toLowerCase() === find.itemName.trim().toLowerCase());
    const itemId = existing?.id ?? addItem({ name: find.itemName, unit: "EA", mode: "measured", qty: null, source: "estimator", basis: `Marked where the sheet text reads ${find.tokens.slice(0, 12).join(", ")}${find.tokens.length > 12 ? "…" : ""}` }, true);
    const marks = find.hits.map((h) => ({ id: newId(), itemId, kind: "count" as const, points: [{ x: h.x + h.w / 2, y: h.y + h.h / 2 }] }));
    setTakeoff((s) => ({ ...s, activeItemId: itemId, measurements: [...s.measurements, ...marks] }));
    setHistory((h) => [...h, ...marks.map((m) => m.id)]);
    setFind(null);
    setTab("items");
  }

  function addCalcLines(lines: CalcLine[], group: string) {
    setTakeoff((s) => {
      const kept = s.items.filter((i) => i.group !== group);
      const added: TakeoffItem[] = [];
      for (const l of lines) {
        added.push({ id: newId(), name: l.item, unit: l.unit, mode: "typed", qty: l.qty, source: "estimator", color: nextColor([...kept, ...added]), basis: l.rule, group });
      }
      return { ...s, items: [...kept, ...added] };
    });
    setTab("items");
  }

  function copyPrevious() {
    if (!previous) return;
    const from = `Copied from ${sheetLabel(previous)} as delivered${previous.deliveredAt ? ` on ${dateTime(previous.deliveredAt)}` : ""}. Re-check against the change.`;
    setTakeoff((s) => {
      const added: TakeoffItem[] = [];
      for (const q of previous.quantities) {
        added.push({ id: newId(), name: q.item, unit: q.unit, mode: "typed", qty: q.qty, source: "estimator", color: nextColor([...s.items, ...added]), basis: from });
      }
      return { ...s, items: [...s.items, ...added] };
    });
    setTab("items");
  }

  const actions: ItemActions = {
    addMeasured: (unit) => {
      const kind = UNIT_KIND[unit]!;
      const n = takeoff.items.filter((i) => i.unit === unit).length + 1;
      addItem({ name: `${DEFAULT_NAMES[kind]} ${n}`, unit, mode: "measured", qty: null, source: "estimator" }, true);
      setSelectedId(null);
      setTool(kind);
    },
    addTyped: () => addItem({ name: "", unit: "EA", mode: "typed", qty: null, source: "estimator" }, false),
    update: updateItem,
    remove: removeItem,
    activate,
    remeasure,
    restore,
  };

  // ---------- Claude's takeoff: derived lines follow the corrected lengths and wall height ----------
  const wallHeight = takeoff.wallHeightFt ?? aiHeight ?? defaultWallHeight(units);
  const hasClaude = takeoff.items.some((i) => i.ai);
  const effective = useMemo<TakeoffState>(
    () =>
      hasClaude
        ? {
            ...takeoff,
            items: rederiveItems(
              takeoff,
              scale.feetPerUnit,
              wallHeight,
              takeoff.wallHeightFt != null && takeoff.wallHeightFt !== aiHeight ? "set by the reviewer" : sheet.ai?.wallHeightBasis ?? null,
              units,
              metric ? boardWord : undefined,
            ),
          }
        : takeoff,
    [hasClaude, takeoff, scale.feetPerUnit, wallHeight, aiHeight, sheet.ai?.wallHeightBasis, units, metric, boardWord],
  );
  const claudeLines = effective.items.filter((i) => i.ai);
  const editedLines = claudeLines.filter((i) => {
    const v = deliveryLines({ ...effective, items: [i] }, scale.feetPerUnit)[0]?.qty ?? null;
    return isEdited(i, v);
  }).length;

  // ---------- delivery ----------
  const inputs = useMemo(() => toQuantityInputs(effective, scale, space), [effective, scale, space]);
  const lines = deliveryLines(effective, scale.feetPerUnit);
  const missing = lines.filter((l) => l.qty == null || !(l.qty > 0) || !l.item.name.trim()).length;

  async function onDelivered(r: DeliveryResult) {
    setDelivery(r);
    setTool("pan");
    await Promise.all([refresh(), revalidatePrefix("/api/desk/queue"), revalidatePrefix("/api/jobs"), revalidatePrefix("/api/billing")]);
  }

  async function start() {
    setStarting(true);
    setStartError(null);
    try {
      await startSheet(sheetId);
      await Promise.all([refresh(), revalidatePrefix("/api/desk/queue")]);
    } catch (e) {
      setStartError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  }

  const usedNames = useMemo(() => new Set(takeoff.items.map((i) => i.name.trim().toLowerCase())), [takeoff.items]);
  const walls: WallSource[] = takeoff.items
    .filter((i) => i.mode === "measured" && i.unit === "LF")
    .map((i) => {
      const line = lines.find((l) => l.item.id === i.id);
      return { id: i.id, name: i.name, lf: line?.qty ?? null, runs: itemMeasurements(takeoff, i.id).length };
    });
  const findReady = !!pdf.page && !!fileUrl;
  const suggestionCount = detail.assist ? mergeSuggestions(detail.assist.map((s) => ({ ...s }))).filter((s) => s.item !== NOTES_ITEM).length : null;
  const findNote = !fileUrl ? "The plan set PDF is not available, so its text cannot be searched." : pdf.error ? `The PDF did not open: ${pdf.error}` : !pdf.page ? "Opening the PDF…" : null;

  const scaleSelect = (
    <label
      className={cn(
        "flex items-center gap-1.5 rounded-md border bg-surface/95 py-0.5 pr-0.5 pl-2 text-[12px] shadow-card",
        scale.feetPerUnit ? "border-line" : "border-warn-line bg-warn-soft",
      )}
      title={scale.problem ?? "Drawing scale used for lengths and areas"}
    >
      <span className={scale.feetPerUnit ? "text-muted" : "font-medium text-warn"}>{scale.feetPerUnit ? "Scale" : "Set the scale"}</span>
      <select
        value={takeoff.scale.mode === "preset" ? takeoff.scale.text : takeoff.scale.mode}
        disabled={readOnly}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "printed") setTakeoff((s) => ({ ...s, scale: { mode: "printed" } }));
          else if (v === "calibrate") pickTool("calibrate");
          else if (v !== "calibrated") setTakeoff((s) => ({ ...s, scale: { mode: "preset", text: v } }));
        }}
        className={cn(inputClass, "h-7 w-auto max-w-[240px] border-0 bg-transparent px-1.5 font-mono text-[12px] shadow-none", !scale.feetPerUnit && "text-warn")}
      >
        <option value="printed">Title block: {detail.scaleText ?? sheet.scaleText ?? "none"}</option>
        {takeoff.scale.mode === "calibrated" ? <option value="calibrated">{scale.label}</option> : null}
        <optgroup label="Pick a scale">
          {SCALE_PRESETS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </optgroup>
        <option value="calibrate">Calibrate on a dimension…</option>
      </select>
    </label>
  );

  return (
    <div className="flex flex-1 flex-col lg:h-[calc(100dvh-57px)] lg:min-h-[500px] lg:flex-none">
      {/* Sheet header */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line bg-surface px-4 py-2.5 lg:flex-nowrap">
        <Link href="/desk" className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-2 hover:text-ink">
          <ArrowLeft className="size-4" aria-hidden />
          Queue
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h1 className="font-mono text-[17px] font-semibold tracking-tight text-ink">{sheetLabel(sheet)}</h1>
            <span className="truncate text-[14px] text-ink-2">{sheet.title ?? "Untitled sheet"}</span>
            <SheetStatusChip sheet={sheet} />
            {sheet.rush ? <RushChip /> : null}
          </div>
          <p className="mt-0.5 truncate text-[12px] text-muted">
            {sheet.companyName} · {sheet.jobName} · {kindText(sheet)} · {disciplineLabel(sheet.discipline)}
            {sheet.revisionDate ? ` · issued ${dateOnly(sheet.revisionDate)}` : ""}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2">
          {sheet.dueAt && !done ? (
            <div className="text-right text-[12px] leading-tight">
              <div className="text-muted">Promised by {dateTime(sheet.dueAt)}</div>
              <Countdown at={sheet.dueAt} className="text-[13px]" showIcon />
            </div>
          ) : null}
          {sheet.status === "queued" && !blocked ? (
            <div className="flex flex-col items-end">
              <Button
                variant={sheet.ai?.status === "running" ? "secondary" : "primary"}
                size="sm"
                loading={starting}
                onClick={() => void start()}
                icon={<Play className="size-3.5" aria-hidden />}
                title="Measure this sheet with the tools instead of waiting for Claude"
              >
                {sheet.ai?.status === "failed" || sheet.ai?.status === "running" ? "Take off by hand" : "Start takeoff"}
              </Button>
              {startError ? <p className="mt-1 max-w-[260px] text-right text-[12px] text-bad">{startError}</p> : null}
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Drawing */}
        <div className="relative h-[64vh] min-h-[380px] lg:h-auto lg:min-h-0 lg:flex-1">
          {space && !noDrawing ? (
            <SheetViewer
              space={space}
              baseSrc={baseSrc}
              baseNote={!sheet.imageUrl ? "Drawing the sheet from the plan set PDF" : null}
              baseLabel={baseLabel}
              onUpscaled={previousImage ? undefined : wantSharper}
              regionRenders={hiRes.state !== "rendering"}
              page={previousImage ? null : pdf.page}
              state={takeoff}
              feetPerUnit={scale.feetPerUnit}
              scaleControl={scaleSelect}
              tool={tool}
              onTool={pickTool}
              activeItem={activeItem}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onAdd={addMeasurement}
              onDelete={deleteMeasurement}
              onCalibrate={calibrate}
              onUndo={undo}
              canUndo={history.length > 0}
              hits={find?.hits ?? null}
              changeBoxes={previousImage ? null : changeBoxes}
              readOnly={readOnly}
            >
              {find ? (
                <div data-viewer-ui className="absolute bottom-14 left-1/2 z-20 w-[min(560px,calc(100%-24px))] -translate-x-1/2" style={{ cursor: "default" }}>
                  <div className="rounded-lg border border-[#f3c4a3] bg-surface p-3 shadow-pop">
                    <p className="text-[13px] text-ink">
                      Found {plural(find.hits.length, "text match", "text matches")} for {find.label}.
                    </p>
                    {find.missing.length ? (
                      <p className="mt-0.5 text-[12px] text-muted">
                        Not on this sheet&apos;s text: {find.missing.slice(0, 12).join(", ")}
                        {find.missing.length > 12 ? "…" : ""}
                      </p>
                    ) : null}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button size="xs" variant="primary" disabled={!find.hits.length || readOnly} onClick={countHits}>
                        Count all {find.hits.length} as &quot;{find.itemName}&quot;
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => setFind(null)}>
                        Clear
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}
            </SheetViewer>
          ) : (
            <div className="flex h-full items-center justify-center bg-[#e4e8ee] p-6">
              {noDrawing ? (
                <Card className="max-w-md">
                  <ErrorState
                    title="No drawing for this sheet"
                    message={
                      rendered.error ?? pdf.error ?? "The customer's browser did not store an image of this sheet, and the plan set PDF is not available."
                    }
                  />
                </Card>
              ) : (
                <Spinner label="Loading the drawing" />
              )}
            </div>
          )}
          {findBusy ? (
            <div className="pointer-events-none absolute right-3 top-3 z-20 rounded-md border border-line bg-surface px-3 py-1.5 shadow-pop">
              <Spinner label="Reading the sheet text" />
            </div>
          ) : null}
        </div>

        {/* Side panel */}
        <aside className="flex w-full flex-col border-t border-line bg-surface lg:min-h-0 lg:w-[440px] lg:border-t-0 lg:border-l xl:w-[480px]">
          {sheet.kind === "revised" ? (
            <div className="border-b border-line bg-accent-soft/50 px-4 py-3 text-[13px]">
              <p className="font-medium text-ink">{kindText(sheet)}</p>
              {sheet.architectQuote ? (
                <blockquote className="mt-1 border-l-2 border-accent-line pl-2.5 text-[12px] text-ink-2 italic">
                  &ldquo;{sheet.architectQuote}&rdquo;
                </blockquote>
              ) : null}
              {sheet.change?.summary ? <p className="mt-1.5 text-[12px] text-ink-2">What changed: {sheet.change.summary}</p> : null}
              <div className="mt-2 flex flex-wrap gap-1.5">
                {sheet.change && drawingOnly(sheet.change.boxes).length ? (
                  <Button size="xs" onClick={() => setShowChanges((v) => !v)} icon={showChanges ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}>
                    {showChanges ? "Hide changed areas" : `Show ${plural(drawingOnly(sheet.change.boxes).length, "changed area")}`}
                  </Button>
                ) : null}
                {previous?.imageUrl ? (
                  <Button size="xs" onClick={() => setShowPrevious((v) => !v)}>
                    {showPrevious ? "Show the new version" : `Show ${sheetLabel(previous)}`}
                  </Button>
                ) : null}
                {previous?.quantities.length && !readOnly ? (
                  <Button size="xs" onClick={copyPrevious} icon={<Copy className="size-3.5" aria-hidden />}>
                    Copy {plural(previous.quantities.length, "line")} from {sheetLabel(previous)}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          <Tabs
            idPrefix="desk"
            className="px-2"
            value={tab}
            onChange={setTab}
            items={[
              { key: "items", label: "Quantities", count: done && !takeoff.items.length ? sheet.quantities.length : takeoff.items.length },
              { key: "tools", label: "More tools" },
            ]}
          />
          <div className="min-h-0 flex-1 lg:overflow-y-auto">
            <TabPanel idPrefix="desk" value="items" active={tab}>
              {!done && !blocked && sheet.ai ? (
                <ClaudeStatus
                  ai={sheet.ai}
                  lines={claudeLines.length}
                  edited={editedLines}
                  wallHeight={wallHeight}
                  wallHeightSet={takeoff.wallHeightFt != null && takeoff.wallHeightFt !== aiHeight}
                  metric={metric}
                  onWallHeight={(h) => setTakeoff((s) => ({ ...s, wallHeightFt: h }))}
                  readOnly={readOnly}
                  rerunning={rerunning}
                  rerunError={rerunError}
                  onRerun={() => void rerunClaude()}
                  hasImage={!!sheet.imageUrl}
                />
              ) : null}
              {done && sheet.quantities.length ? <DeliveredQuantities sheet={sheet} hasLocal={takeoff.items.length > 0} /> : null}
              {!(done && sheet.quantities.length && !takeoff.items.length) ? (
                <ItemsPanel state={effective} feetPerUnit={scale.feetPerUnit} readOnly={readOnly} actions={actions} scaleProblem={scale.problem} />
              ) : null}
              {!readOnly ? (
                <p className="px-4 py-3 text-[12px] text-muted">
                  Something missing?{" "}
                  <button type="button" onClick={() => setTab("tools")} className="font-medium text-accent hover:underline">
                    More tools
                  </button>{" "}
                  has suggestions read from the sheet text and a drywall and paint calculator.
                </p>
              ) : null}
            </TabPanel>
            <TabPanel idPrefix="desk" value="tools" active={tab}>
              <div className="space-y-3 p-4">
                <p className="text-[12px] text-muted">Extra help for when Claude missed something. You do not need any of this to approve the sheet.</p>
                <Disclosure flush summary="Suggestions from the sheet text" hint={suggestionCount != null ? plural(suggestionCount, "line") : undefined}>
                  <SuggestionsPanel
                    sheetId={sheetId}
                    initial={detail.assist}
                    readOnly={readOnly}
                    usedNames={usedNames}
                    findReady={findReady}
                    findNote={findNote}
                    onUse={applySuggestion}
                    onFind={(label, tokens, itemName) => void findOnSheet(label, tokens, itemName)}
                  />
                </Disclosure>
                <Disclosure flush summary="Drywall and paint calculator" hint={walls.length ? `${plural(walls.length, "measured wall")}` : undefined}>
                  <DrywallPanel walls={walls} readOnly={readOnly} onAdd={addCalcLines} />
                </Disclosure>
              </div>
            </TabPanel>
          </div>

          <DeliverPanel sheet={sheet} inputs={inputs} missing={missing} blocked={blocked} result={delivery} onDelivered={onDelivered} nextHref={nextHref} />
        </aside>
      </div>
    </div>
  );
}

function DeliveredQuantities({ sheet, hasLocal }: { sheet: Detail["sheet"]; hasLocal: boolean }) {
  return (
    <div className="border-b border-line">
      <p className="px-4 pt-3 text-[12px] font-medium text-muted">Delivered to the customer</p>
      <table className="mt-1 w-full text-left text-[13px]">
        <tbody>
          {sheet.quantities.map((q, i) => (
            <tr key={`${q.item}-${i}`} className="border-t border-line first:border-t-0">
              <td className="px-4 py-2 text-ink">{q.item}</td>
              <td className="px-2 py-2 text-right font-mono whitespace-nowrap tabular">
                {qty(q.qty, 2)} {q.unit}
              </td>
              <td className="py-2 pr-4 text-right">
                <QuantitySourceChip q={q} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {sheet.priceCents != null ? (
        <p className="px-4 pb-3 text-[12px] text-muted">
          Billed {money(sheet.priceCents)}
          {sheet.late ? ", then credited back because it was late" : ""}.
        </p>
      ) : null}
      {hasLocal ? (
        <Notice tone="info" className="mx-4 mb-3">
          The takeoff lines and shapes below are this browser&apos;s working copy, kept for reference.
        </Notice>
      ) : null}
    </div>
  );
}

/** Who produced a delivered line: Claude (checked), Claude edited by the reviewer, or the reviewer. */
export function QuantitySourceChip({ q }: { q: Detail["sheet"]["quantities"][number] }) {
  if (q.by === "claude" && q.edited)
    return (
      <Chip tone="accent" title={q.original ? `Claude: ${q.original.qty} ${q.original.unit}` : "Changed by the reviewer"}>
        Claude, edited by reviewer
      </Chip>
    );
  if (q.by === "claude") return <Chip tone="ok">Claude, checked</Chip>;
  if (q.source === "ai") return <Chip tone="warn">Read from sheet text</Chip>;
  return <Chip>Reviewer</Chip>;
}

function ClaudeStatus({
  ai,
  lines,
  edited,
  wallHeight,
  wallHeightSet,
  metric,
  onWallHeight,
  readOnly,
  rerunning,
  rerunError,
  onRerun,
  hasImage,
}: {
  ai: NonNullable<Detail["sheet"]["ai"]>;
  lines: number;
  edited: number;
  wallHeight: number;
  wallHeightSet: boolean;
  metric: boolean;
  onWallHeight: (h: number | null) => void;
  readOnly: boolean;
  rerunning: boolean;
  rerunError: string | null;
  onRerun: () => void;
  hasImage: boolean;
}) {
  const took = ai.startedAt && ai.finishedAt ? spanLabel(new Date(ai.finishedAt).getTime() - new Date(ai.startedAt).getTime()) : null;
  const rerun = (label: string) => (
    <Button size="xs" loading={rerunning} onClick={onRerun} disabled={readOnly} icon={<RefreshCw className="size-3.5" aria-hidden />}>
      {label}
    </Button>
  );
  if (ai.status === "running" || ai.status === "waiting") {
    return (
      <div className="border-b border-line bg-accent-soft/50 px-4 py-3 text-[13px]">
        <div className="flex items-center gap-2 font-medium text-ink">
          <Spinner label="" />
          {ai.status === "running" ? "Claude Sonnet 5.5 is taking off this sheet" : hasImage ? "Starting Claude's takeoff" : "Waiting for the drawing image"}
        </div>
        <p className="mt-1 text-[12px] text-ink-2">
          {ai.status === "running"
            ? `Started ${ai.startedAt ? dateTime(ai.startedAt) : "just now"}. A sheet usually takes one to three minutes. Its lines appear here on their own; you can start measuring by hand meanwhile.`
            : "Claude starts as soon as the customer's browser stores the drawing image of this sheet."}
        </p>
        {rerunError ? <p className="mt-1 text-[12px] text-bad">{rerunError}</p> : null}
      </div>
    );
  }
  if (ai.status === "failed") {
    return (
      <div className="border-b border-warn-line bg-warn-soft/60 px-4 py-3 text-[13px]">
        <p className="font-medium text-warn">Claude could not take off this sheet</p>
        <p className="mt-1 text-[12px] text-ink-2">{ai.error ?? "No reason was given."}</p>
        <p className="mt-1 text-[12px] text-ink-2">Run it again, or take the sheet off by hand with the length, area and count tools.</p>
        <div className="mt-2 flex flex-wrap gap-2">{rerun("Run Claude again")}</div>
        {rerunError ? <p className="mt-1 text-[12px] text-bad">{rerunError}</p> : null}
      </div>
    );
  }
  return (
    <div className="border-b border-line bg-sunken/50 px-4 py-3 text-[13px]">
      <div className="flex items-start gap-2">
        <Sparkles className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-ink">
            {lines
              ? `Claude Sonnet 5.5 took off ${plural(lines, "line")}${took ? ` in ${took}` : ""}. Check each one against the drawing, then approve.`
              : `Claude Sonnet 5.5 found nothing to take off on this sheet${took ? ` (${took})` : ""}. Read its notes, and add a line by hand if something is missing.`}
          </p>
          <p className="mt-0.5 text-[12px] text-muted">{edited ? `${plural(edited, "line")} changed by you so far.` : "No line changed yet."}</p>
          <Disclosure
            inline
            className="mt-2"
            defaultOpen={!lines && ai.notes.length > 0}
            summary={ai.notes.length ? "Wall height, Claude's notes and re-run" : "Wall height and re-run"}
            hint={`${wallHeight} ${metric ? "m" : "ft"}${ai.notes.length ? ` · ${plural(ai.notes.length, "note")}` : ""}`}
          >
            <div className="mt-2 space-y-2">
              <p className="text-[12px] text-muted">Boards, studs, track and paint follow the wall lengths and this height.</p>
              <label className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="text-ink-2">Wall height</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min={metric ? 2 : 6}
                  max={metric ? 12 : 40}
                  step={metric ? "0.05" : "0.5"}
                  value={wallHeight}
                  disabled={readOnly}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    onWallHeight(e.target.value === "" || !Number.isFinite(n) || n <= 0 ? null : n);
                  }}
                  className={cn(inputClass, "h-7 w-20 px-2 text-right font-mono text-[12px] tabular")}
                />
                <span className="text-muted">{metric ? "m" : "ft"}</span>
                <span className="min-w-0 flex-1 text-muted">{wallHeightSet ? "set by you" : ai.wallHeightBasis ?? ""}</span>
              </label>
              {ai.notes.length ? (
                <ul className="list-disc space-y-0.5 pl-4 text-[12px] text-ink-2">
                  {ai.notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {rerun("Run Claude again")}
                <span className="text-[11px] text-faint">Replaces Claude&apos;s lines; lines you added stay.</span>
              </div>
            </div>
          </Disclosure>
          {rerunError ? <p className="mt-1 text-[12px] text-bad">{rerunError}</p> : null}
        </div>
      </div>
    </div>
  );
}
