"use client";
import { useMemo, useState, type ReactNode } from "react";
import { Calculator } from "lucide-react";
import { BOARD_AREA_SF, calculateDrywall, calculatePaint, wallPaintArea, type BoardSize, type CalcLine } from "@/lib/takeoff/drywall";
import { formatFeetInches, parseFeetInches } from "@/lib/takeoff/geometry";
import { qty } from "@/lib/client/format";
import { cn } from "@/lib/client/cn";
import { Button } from "@/components/ui/button";
import { Disclosure, MoreText } from "@/components/ui/card";
import { inputClass, Switch } from "@/components/ui/field";
import { Notice } from "@/components/ui/states";
import { Segmented } from "@/components/ui/tabs";

export type WallSource = { id: string; name: string; lf: number | null; runs: number };

const HEIGHTS = [`8'-0"`, `9'-0"`, `10'-0"`, `12'-0"`, `14'-0"`];

function feet(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const v = parseFeetInches(t) ?? (/^\d+(\.\d+)?$/.test(t) ? parseFloat(t) : null);
  return v != null && v > 0 ? v : null;
}

function num(text: string, fallback: number) {
  const n = Number(text);
  return text.trim() === "" || !Number.isFinite(n) ? fallback : n;
}

function Row({ label, htmlFor, children, hint }: { label: string; htmlFor?: string; children: ReactNode; hint?: string }) {
  return (
    <div className="grid grid-cols-[132px_1fr] items-center gap-x-3 gap-y-1">
      <label htmlFor={htmlFor} className="text-[12px] font-medium text-ink-2">
        {label}
      </label>
      <div className="min-w-0">{children}</div>
      {hint ? <p className="col-start-2 text-[11px] text-muted">{hint}</p> : null}
    </div>
  );
}

/** Boards, studs, track, tape, compound and paint from a measured wall, with every rule spelled out. */
export function DrywallPanel({ walls, readOnly, onAdd }: { walls: WallSource[]; readOnly: boolean; onAdd: (lines: CalcLine[], group: string) => void }) {
  const [picked, setPicked] = useState<string | null>(null); // null: the first measured wall, if any
  const source = picked ?? walls[0]?.id ?? "typed";
  const [typedLength, setTypedLength] = useState("");
  const [height, setHeight] = useState("");
  const [faces, setFaces] = useState<"1" | "2">("2");
  const [layers, setLayers] = useState<"1" | "2">("1");
  const [board, setBoard] = useState<BoardSize>("4x12");
  const [waste, setWaste] = useState("10");
  const [openings, setOpenings] = useState("0");
  const [framing, setFraming] = useState(true);
  const [spacing, setSpacing] = useState<"16" | "24">("16");
  const [paint, setPaint] = useState(true);
  const [coats, setCoats] = useState("2");
  const [primer, setPrimer] = useState("1");
  const [coverage, setCoverage] = useState("350");
  const [added, setAdded] = useState<string | null>(null);

  const wall = walls.find((w) => w.id === source) ?? null;
  const lengthFt = wall ? wall.lf : feet(typedLength);
  const heightFt = feet(height);
  const label = (wall?.name.trim() || "Wall").slice(0, 60);

  const result = useMemo(() => {
    if (lengthFt == null || !(lengthFt > 0)) return { lines: null, error: wall ? "This line has nothing measured yet, or the scale is missing." : "Type the wall length." };
    if (heightFt == null) return { lines: null, error: "Enter the wall height from the wall sections or the partition schedule." };
    try {
      const dw = calculateDrywall({
        label,
        wallLengthFt: lengthFt,
        wallHeightFt: heightFt,
        faces: Number(faces),
        layersPerFace: Number(layers),
        boardSize: board,
        wastePct: num(waste, 10),
        openingsSfPerFace: num(openings, 0),
        framing,
        studSpacingIn: Number(spacing),
        runs: wall ? Math.max(1, wall.runs) : 1,
      });
      const lines: CalcLine[] = [...dw.lines];
      if (paint) {
        const area = wallPaintArea(lengthFt, heightFt, Number(faces), num(openings, 0));
        const p = calculatePaint({ label: `${label} paint`, areaSf: area, coats: num(coats, 2), primerCoats: num(primer, 1), coverageSfPerGal: num(coverage, 350) });
        lines.push(...p.lines.map((l, i) => (i === 0 ? { ...l, rule: `${qty(lengthFt, 1)} LF x ${formatFeetInches(heightFt)} x ${faces} face${faces === "2" ? "s" : ""}${num(openings, 0) ? " - openings" : ""}` } : l)));
      }
      return { lines, error: null };
    } catch (e) {
      return { lines: null, error: e instanceof Error ? e.message : "These inputs do not work." };
    }
  }, [lengthFt, heightFt, label, faces, layers, board, waste, openings, framing, spacing, paint, coats, primer, coverage, wall]);

  return (
    <div className="flex flex-col">
      <div className="border-b border-line px-4 py-3 text-[13px] text-ink-2">
        Turns a measured wall into board, framing and paint counts. Defaults are common rules of thumb; every rule is shown.
      </div>
      <div className="space-y-3 px-4 py-4">
        <Row label="Wall length" htmlFor="dw-src">
          <select id="dw-src" value={source} onChange={(e) => setPicked(e.target.value)} className={cn(inputClass, "h-8 text-[13px]")} disabled={readOnly}>
            {walls.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name || "Unnamed line"} ({w.lf == null ? "no scale" : `${qty(w.lf, 1)} LF`})
              </option>
            ))}
            <option value="typed">Type a length</option>
          </select>
        </Row>
        {source === "typed" || !wall ? (
          <Row label="Length, feet" htmlFor="dw-len">
            <input id="dw-len" value={typedLength} onChange={(e) => setTypedLength(e.target.value)} placeholder={`124'-6" or 124.5`} className={cn(inputClass, "h-8 font-mono text-[13px]")} disabled={readOnly} />
          </Row>
        ) : null}
        <Row label="Wall height" htmlFor="dw-h" hint="From the wall sections or the partition schedule.">
          <div className="flex flex-wrap items-center gap-1.5">
            <input id="dw-h" value={height} onChange={(e) => setHeight(e.target.value)} placeholder={`10'-0"`} className={cn(inputClass, "h-8 w-24 font-mono text-[13px]")} disabled={readOnly} />
            {HEIGHTS.map((h) => (
              <button
                key={h}
                type="button"
                disabled={readOnly}
                onClick={() => setHeight(h)}
                className={cn("h-6 rounded border px-1.5 font-mono text-[11px]", height === h ? "border-accent bg-accent-soft text-accent" : "border-line text-muted hover:text-ink")}
              >
                {h}
              </button>
            ))}
          </div>
        </Row>
        <Disclosure
          inline
          summary="Board, framing and paint settings"
          hint={`${faces === "2" ? "2 sides" : "1 side"}, ${layers === "2" ? "2 layers" : "1 layer"}, ${board.replace("x", " x ")} ft, ${waste || 0}% waste`}
        >
          <div className="mt-3 space-y-3">
            <Row label="Faces with board">
              <Segmented size="xs" label="Faces" value={faces} onChange={setFaces} options={[{ key: "1", label: "1 side" }, { key: "2", label: "2 sides" }]} />
            </Row>
            <Row label="Layers per face">
              <Segmented size="xs" label="Layers" value={layers} onChange={setLayers} options={[{ key: "1", label: "1 layer" }, { key: "2", label: "2 layers" }]} />
            </Row>
            <Row label="Board size">
              <Segmented
                size="xs"
                label="Board size"
                value={board}
                onChange={setBoard}
                options={(Object.keys(BOARD_AREA_SF) as BoardSize[]).map((b) => ({ key: b, label: `${b.replace("x", " x ")} ft` }))}
              />
            </Row>
            <Row label="Waste, %" htmlFor="dw-w">
              <input id="dw-w" type="number" min={0} value={waste} onChange={(e) => setWaste(e.target.value)} className={cn(inputClass, "h-8 w-24 font-mono text-[13px]")} disabled={readOnly} />
            </Row>
            <Row label="Openings per face, SF" htmlFor="dw-o" hint="Doors and windows to deduct, one face.">
              <input id="dw-o" type="number" min={0} value={openings} onChange={(e) => setOpenings(e.target.value)} className={cn(inputClass, "h-8 w-24 font-mono text-[13px]")} disabled={readOnly} />
            </Row>
            <div className="rounded-md border border-line px-3 py-2.5">
              <Switch checked={framing} onChange={setFraming} label="Metal studs and track" description="Studs on center plus one per run, top and bottom track." disabled={readOnly} />
              {framing ? (
                <div className="mt-2 pl-12">
                  <Segmented size="xs" label="Stud spacing" value={spacing} onChange={setSpacing} options={[{ key: "16", label: '16" o.c.' }, { key: "24", label: '24" o.c.' }]} />
                </div>
              ) : null}
            </div>
            <div className="rounded-md border border-line px-3 py-2.5">
              <Switch checked={paint} onChange={setPaint} label="Paint" description="Primer and finish coats on the boarded faces." disabled={readOnly} />
              {paint ? (
                <div className="mt-2 grid grid-cols-3 gap-2 pl-12">
                  <label className="text-[11px] text-muted">
                    Finish coats
                    <input type="number" min={0} value={coats} onChange={(e) => setCoats(e.target.value)} className={cn(inputClass, "mt-0.5 h-7 font-mono text-[12px]")} disabled={readOnly} />
                  </label>
                  <label className="text-[11px] text-muted">
                    Primer coats
                    <input type="number" min={0} value={primer} onChange={(e) => setPrimer(e.target.value)} className={cn(inputClass, "mt-0.5 h-7 font-mono text-[12px]")} disabled={readOnly} />
                  </label>
                  <label className="text-[11px] text-muted">
                    SF per gallon
                    <input type="number" min={1} value={coverage} onChange={(e) => setCoverage(e.target.value)} className={cn(inputClass, "mt-0.5 h-7 font-mono text-[12px]")} disabled={readOnly} />
                  </label>
                </div>
              ) : null}
            </div>
          </div>
        </Disclosure>
      </div>

      <div className="border-t border-line px-4 py-3">
        {result.lines ? (
          <>
            <table className="w-full text-left text-[12px]">
              <thead>
                <tr className="text-muted">
                  <th className="pb-1.5 font-medium">Line</th>
                  <th className="pb-1.5 text-right font-medium">Qty</th>
                </tr>
              </thead>
              <tbody>
                {result.lines.map((l) => (
                  <tr key={l.item} className="border-t border-line align-top">
                    <td className="py-1.5 pr-2">
                      <div className="text-ink">{l.item.replace(`${label}: `, "")}</div>
                      <MoreText>{l.rule}</MoreText>
                    </td>
                    <td className="py-1.5 text-right font-mono whitespace-nowrap text-ink tabular">
                      {qty(l.qty, 1)} {l.unit}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="primary"
                disabled={readOnly}
                icon={<Calculator className="size-4" aria-hidden />}
                onClick={() => {
                  onAdd(result.lines!, `calc:${label}`);
                  setAdded(label);
                }}
              >
                Add {result.lines.length} lines to the takeoff
              </Button>
              {added === label ? <span className="text-[12px] text-ok">Added. Running it again replaces these lines.</span> : null}
            </div>
          </>
        ) : (
          <Notice tone="info">{result.error}</Notice>
        )}
      </div>
    </div>
  );
}
