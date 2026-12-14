"use client";
// Landing page hero: one real drawing sheet (A1.0, Maine BGS 3809) followed from upload to invoice, driven by scroll.
// A tall section holds a sticky stage. The 3D scene (plan-scene.tsx) reads scroll progress from a ref; the copy on the
// left switches per step. All numbers come from story-data.ts (the delivered takeoff of A1.0 on the live site).
import dynamic from "next/dynamic";
import Image from "next/image";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowDown, ArrowRight, Check, Pencil } from "lucide-react";
import { cn } from "@/lib/client/cn";
import { COUNTS, EDIT, METER_EVENT, SHEET, TOTAL_LF, WALLS } from "./story-data";
import { clamp, seg, storyOverlaysAt } from "./story-overlays";

const PlanScene = memo(dynamic(() => import("./plan-scene"), { ssr: false }));

const fmt = (n: number, d = 0) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

type StepId = "intro" | "read" | "takeoff" | "review" | "bill" | "addendum";
const STEPS: { id: StepId; from: number; label: string }[] = [
  { id: "intro", from: 0, label: "Start" },
  { id: "read", from: 0.12, label: "Read" },
  { id: "takeoff", from: 0.3, label: "Take off" },
  { id: "review", from: 0.5, label: "Check" },
  { id: "bill", from: 0.66, label: "Bill" },
  { id: "addendum", from: 0.82, label: "Addenda" },
];
const stepAt = (p: number) => {
  let cur = STEPS[0];
  for (const s of STEPS) if (p >= s.from) cur = s;
  return cur.id;
};

function useViewport() {
  const [v, setV] = useState({ w: 1440, h: 900, reduced: false, webgl: true });
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    let webgl = true;
    try {
      const c = document.createElement("canvas");
      webgl = !!(c.getContext("webgl2") || c.getContext("webgl"));
    } catch {
      webgl = false;
    }
    const read = () => setV({ w: window.innerWidth, h: window.innerHeight, reduced: mq.matches, webgl });
    read();
    window.addEventListener("resize", read);
    mq.addEventListener("change", read);
    return () => {
      window.removeEventListener("resize", read);
      mq.removeEventListener("change", read);
    };
  }, []);
  return v;
}

export function SheetStory({ actions }: { actions: ReactNode }) {
  const outer = useRef<HTMLElement>(null);
  const copy = useRef<HTMLDivElement>(null);
  const chips = useRef<HTMLDivElement>(null);
  const stamp = useRef<HTMLDivElement>(null);
  const bill = useRef<HTMLDivElement>(null);
  const addendum = useRef<HTMLDivElement>(null);
  const progress = useRef(0);
  const pointer = useRef({ x: 0, y: 0 });
  const listeners = useRef(new Set<() => void>());
  const [p, setP] = useState(0);
  const [ready, setReady] = useState(false);
  const [copyRight, setCopyRight] = useState<number>();
  const [overlaySpace, setOverlaySpace] = useState({ chips: 0, stamp: 0, bill: 0, addendum: 0 });
  const vp = useViewport();
  const desktop = vp.w >= 1024;
  const portrait = vp.w < vp.h;
  const step = stepAt(p);

  useLayoutEffect(() => {
    const column = copy.current!;
    const stage = column.parentElement!;
    const chipSlot = chips.current!;
    const stampSlot = stamp.current!;
    const billSlot = bill.current!;
    const addendumSlot = addendum.current!;
    const measure = () => {
      setCopyRight(column.getBoundingClientRect().right - stage.getBoundingClientRect().left);
      setOverlaySpace({
        chips: chipSlot.offsetHeight,
        stamp: stampSlot.offsetHeight,
        bill: billSlot.offsetHeight,
        addendum: addendumSlot.offsetHeight,
      });
    };
    const observer = new ResizeObserver(measure);
    [column, chipSlot, stampSlot, billSlot, addendumSlot].forEach((el) => observer.observe(el));
    measure();
    return () => observer.disconnect();
  }, []);

  const subscribe = useCallback((fn: () => void) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);
  const notify = () => listeners.current.forEach((fn) => fn());

  useEffect(() => {
    let raf = 0;
    const read = () => {
      raf = 0;
      const el = outer.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const span = r.height - window.innerHeight;
      const next = span > 0 ? clamp(-r.top / span) : 0;
      progress.current = next;
      setP(next);
      listeners.current.forEach((fn) => fn());
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  const onPointer = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse" || vp.reduced) return;
    pointer.current = { x: (e.clientX / window.innerWidth) * 2 - 1, y: (e.clientY / window.innerHeight) * 2 - 1 };
    notify();
  };

  const scrollToStep = useCallback((id: StepId) => {
    const el = outer.current;
    if (!el) return;
    const s = STEPS.find((x) => x.id === id)!;
    const span = el.offsetHeight - window.innerHeight;
    const target = id === "intro" ? 0 : s.from + 0.07;
    window.scrollTo({ top: el.offsetTop + span * target, behavior: "smooth" });
  }, []);

  const reviewT = seg(p, 0.52, 0.57);
  const approved = p >= 0.605;
  const overlays = storyOverlaysAt(p);

  return (
    <section
      ref={outer}
      aria-label="Follow one sheet from upload to invoice"
      className="relative h-[720vh] bg-[#0f1218] text-white"
      onPointerMove={onPointer}
    >
      <div
        className="sticky top-0 h-dvh overflow-hidden [--story-copy-right:min(540px,40vw)]"
        style={copyRight === undefined ? undefined : ({ "--story-copy-right": `${copyRight}px` } as CSSProperties)}
      >
        {/* backdrop */}
        <div
          className="absolute inset-0"
          style={{ background: "radial-gradient(120% 90% at 66% 42%, #1c2230 0%, #12151c 48%, #0d1015 100%)" }}
        />

        {/* 3D stage */}
        <div className="absolute inset-x-0 top-14 bottom-[44%] isolate overflow-hidden [container-type:size] lg:bottom-0 lg:left-[var(--story-copy-right)]">
          {/* poster until WebGL draws its first frame, and the fallback without WebGL */}
          <div
            className={cn(
              "absolute inset-0 flex items-center justify-center transition-opacity duration-700",
              ready && vp.webgl ? "opacity-0" : "opacity-100",
            )}
            style={{ perspective: "1400px" }}
          >
            <div
              className="relative w-[min(82cqw,120cqh,900px)] bg-[#f2eee6] shadow-[0_40px_80px_-20px_rgb(0_0_0/0.6)]"
              style={{ aspectRatio: "2400 / 1714", transform: vp.webgl ? "rotateX(52deg) rotateZ(-6deg) scale(0.92)" : "rotateX(28deg) rotateZ(-4deg)" }}
            >
              <Image src="/landing/tex/a10-2048.jpg" alt="" fill sizes="900px" className="object-contain" preload fetchPriority="high" />
            </div>
          </div>
          {vp.webgl ? (
            <div
              className={cn("absolute inset-0 transition-opacity duration-700", ready ? "opacity-100" : "opacity-0")}
              style={{
                maskImage: "linear-gradient(90deg, transparent, #000 4%, #000 96%, transparent), linear-gradient(transparent, #000 4%, #000 96%, transparent)",
                maskComposite: "intersect",
              }}
            >
              <PlanScene
                progress={progress}
                pointer={pointer}
                subscribe={subscribe}
                portrait={portrait}
                small={!desktop}
                snap={vp.reduced}
                overlaySpace={overlaySpace}
                onReady={() => setReady(true)}
                className="!absolute inset-0"
              />
            </div>
          ) : null}

          {/* overlays tied to steps */}
          <div className="pointer-events-none absolute inset-0">
            <div ref={chips} className="absolute inset-x-0 bottom-0 grid justify-items-center px-3 pb-[clamp(8px,2dvh,24px)]">
              <Chip show={overlays.readChip}>
                <span className="font-mono text-white">{SHEET.number}</span> read from the title block, not typed in
              </Chip>
              <Chip show={overlays.takeoffChip}>
                <span className="size-2 shrink-0 animate-pulse rounded-full bg-[#5b7cff]" />
                Claude Sonnet 5.5 working · {SHEET.lines} lines · scale {SHEET.scale}
              </Chip>
              <Chip show={overlays.reviewChip} tone="amber">
                <Pencil className="size-3 shrink-0" aria-hidden /> Reviewer changed one line: {EDIT.claude} to {EDIT.reviewer} {EDIT.unit}
              </Chip>
            </div>

            <div ref={stamp} className="absolute inset-x-0 top-0 flex justify-center px-3 pt-[clamp(26px,4dvh,44px)] pb-3">
              <div
                className="rounded-xl border-[3px] border-[#3ecf8e] bg-[#0f1218]/80 px-4 py-2 text-[#3ecf8e]"
                style={{ opacity: overlays.stamp, transform: `rotate(-7deg) scale(${1.4 - 0.4 * overlays.stamp})` }}
              >
                <p className="text-[18px] leading-none font-bold tracking-[0.1em] sm:text-[22px]">DELIVERED</p>
                <p className="mt-1 text-[10px] font-medium sm:text-[11px]">Approved by our estimating desk</p>
              </div>
            </div>

            <div
              ref={bill}
              className="absolute inset-x-0 bottom-0 flex justify-center px-3 pb-[clamp(8px,3dvh,32px)]"
            >
              <div
                className="w-full max-w-[470px] overflow-hidden rounded-2xl border border-white/12 bg-[#151922]/95 shadow-[0_30px_60px_-20px_rgb(0_0_0/0.7)]"
                style={{ opacity: overlays.bill, transform: `translateY(${(1 - overlays.bill) * 24}px)` }}
              >
                <div className="flex items-center justify-between border-b border-white/10 px-4 py-2.5">
                  <span className="text-[12px] font-medium text-white/60">Stripe meter event</span>
                  <span className="rounded-full bg-[#3ecf8e]/15 px-2 py-0.5 text-[11px] font-medium text-[#3ecf8e]">sent once</span>
                </div>
                <pre className="px-4 py-3 font-mono text-[10.5px] leading-[1.7] whitespace-pre-wrap [overflow-wrap:anywhere] text-white/80 sm:text-[12.5px]">
                  {"{\n  "}
                  <span className="text-white/45">event_name</span>: <span className="text-[#8ea4ff]">&quot;{METER_EVENT.event_name}&quot;</span>
                  {",\n  "}
                  <span className="text-white/45">identifier</span>: <span>&quot;{METER_EVENT.identifier}&quot;</span>
                  {",\n  "}
                  <span className="text-white/45">value</span>: {METER_EVENT.value}
                  {"\n}"}
                </pre>
                <div className="flex items-center justify-between border-t border-white/10 bg-white/[0.03] px-4 py-2.5">
                  <span className="flex items-center gap-1.5 text-[13px] text-white/85">
                    <ArrowRight className="size-3.5 text-white/40" aria-hidden />
                    Invoice line, {SHEET.number} first takeoff
                  </span>
                  <span className="font-mono text-[14px] font-semibold tabular">$6.00</span>
                </div>
              </div>
            </div>

            <div ref={addendum} className="absolute inset-x-0 top-0 flex justify-center px-3 pt-[clamp(12px,3dvh,32px)]">
              <div
                className="flex items-center gap-3 rounded-full border border-white/12 bg-[#151922]/90 py-1.5 pr-2 pl-4 text-[12px] sm:text-[13px]"
                style={{ opacity: overlays.addendum, transform: `translateY(${(1 - overlays.addendum) * -8}px)` }}
              >
                <span className="text-white/70">Addendum 4 · Maine BGS 3809</span>
                <span className="rounded-full bg-[#5b7cff] px-2.5 py-0.5 font-mono font-semibold whitespace-nowrap text-white">4 × $3 = $12.00</span>
              </div>
            </div>
          </div>
        </div>

        <div
          className="pointer-events-none absolute inset-y-0 left-0 hidden w-[var(--story-copy-right)] lg:block"
          style={{ background: "linear-gradient(90deg, rgb(15 18 24 / 0.94) 0%, rgb(15 18 24 / 0.8) 60%, rgb(15 18 24 / 0) 100%)" }}
        />

        {/* Copy */}
        <div
          ref={copy}
          className="absolute inset-x-0 bottom-0 z-10 h-[44%] border-t border-white/10 bg-[#0f1218]/95 px-4 pt-3 pb-4 lg:inset-y-0 lg:right-auto lg:flex lg:h-auto lg:w-[min(540px,40vw)] lg:flex-col lg:justify-center lg:border-0 lg:bg-transparent lg:pt-[68px] lg:pr-4 lg:pb-0 lg:pl-8 xl:pl-12"
        >
          <Rail step={step} p={p} onPick={scrollToStep} />
          <div className="relative mt-4 h-full lg:mt-[clamp(12px,3.5dvh,32px)] lg:h-[560px]">
            <Panel on={step === "intro"}>
              <p className="text-[12px] font-medium text-[#8ea4ff] lg:text-[14px]">For drywall and paint subcontractors outside India</p>
              <h1 className="mt-2 text-[27px] leading-[1.05] font-semibold tracking-[-0.03em] sm:text-[38px] lg:mt-3 lg:text-[clamp(36px,7dvh,50px)]">
                Drywall takeoffs, billed only for sheets that changed.
              </h1>
              <p className="mt-3 max-w-[34rem] text-[14px] leading-relaxed text-white/65 lg:mt-5 lg:text-[17px]">
                Claude takes off every sheet. An estimator checks it. You pay per sheet, and an addendum costs only the sheets the architect
                replaced.
              </p>
              <div className="mt-4 flex flex-wrap gap-2 lg:mt-7 lg:gap-2.5">{actions}</div>
              <button
                type="button"
                onClick={() => scrollToStep("read")}
                className="mt-[clamp(12px,3dvh,24px)] hidden items-center gap-2.5 text-[13px] font-medium text-white/55 transition-colors hover:text-white lg:inline-flex"
              >
                <span className="grid size-7 place-items-center rounded-full border border-white/20">
                  <ArrowDown className="size-3.5 animate-[nudge_1.8s_ease-in-out_infinite]" aria-hidden />
                </span>
                Scroll to follow one real sheet, from upload to invoice
              </button>
            </Panel>

            <Panel on={step === "read"}>
              <StepHead n="01" title="It starts with the title block.">
                Sheetline reads each sheet&apos;s number, title and revision from the drawing itself. Only sheets that matter for drywall
                and paint get a price. Structural, MEP, civil and cover sheets cost $0.
              </StepHead>
              <MobileStat>Sheet <b className="font-mono">{SHEET.number}</b> · rev {SHEET.revision} · drywall and paint · <b>$6.00</b></MobileStat>
              <Card>
                {[
                  ["Sheet", SHEET.number],
                  ["Title", SHEET.title],
                  ["Revision", SHEET.revision],
                  ["Project", `${SHEET.project}, ${SHEET.owner}`],
                  ["Drywall and paint", "Yes · $6.00 first takeoff"],
                ].map(([k, v], i) => (
                  <Row key={k} show={seg(p, 0.16 + i * 0.016, 0.18 + i * 0.016)} k={k}>
                    <span className={cn(i === 4 ? "font-medium text-[#8ea4ff]" : "text-white", i === 0 && "font-mono")}>{v}</span>
                  </Row>
                ))}
              </Card>
            </Panel>

            <Panel on={step === "takeoff"}>
              <StepHead n="02" title={`Claude Sonnet 5.5 takes it off in ${SHEET.aiSeconds} seconds.`}>
                It measures each partition type, counts doors and rooms, and writes down how it got every number. Boards, studs, track
                and paint follow from the wall lengths.
              </StepHead>
              <MobileStat><b>{fmt(TOTAL_LF * seg(p, 0.33, 0.5))} LF</b> of walls · <b>{fmt(11 * seg(p, 0.41, 0.46))}</b> doors · <b>{fmt(11 * seg(p, 0.42, 0.47))}</b> rooms</MobileStat>
              <Card>
                {WALLS.map((w, i) => {
                  const t = seg(p, 0.33 + i * 0.06, 0.4 + i * 0.05);
                  return (
                    <Row key={w.type} show={1} k={w.label} dot={["#7690ff", "#a9b9ff", "#d4dcff"][i]}>
                      <span className="font-mono tabular">{fmt(w.lf * t)} LF</span>
                    </Row>
                  );
                })}
                <div className="flex items-center justify-between border-t border-white/10 px-4 py-2.5">
                  <span className="text-[13px] font-medium">Walls on this sheet</span>
                  <span className="font-mono text-[15px] font-semibold text-[#8ea4ff] tabular">{fmt(TOTAL_LF * seg(p, 0.33, 0.5))} LF</span>
                </div>
                <div className="grid grid-cols-4 border-t border-white/10">
                  {COUNTS.map((q, i) => {
                    const t = seg(p, 0.41 + i * 0.012, 0.46 + i * 0.012);
                    return (
                      <div key={q.label} className={cn("px-3 py-2.5", i > 0 && "border-l border-white/10")}>
                        <p className="font-mono text-[15px] font-semibold tabular">{fmt(q.qty * t, q.unit === "gal" ? 1 : 0)}</p>
                        <p className="text-[11px] leading-tight text-white/50">{q.label}</p>
                      </div>
                    );
                  })}
                </div>
              </Card>
            </Panel>

            <Panel on={step === "review"}>
              <StepHead n="03" title="A person approves every sheet.">
                An estimator in India checks each line against the drawing and fixes what is wrong. A changed line is marked, and
                Claude&apos;s first number is kept next to it.
              </StepHead>
              <MobileStat>{EDIT.label}: <s className="font-mono text-white/45">{EDIT.claude}</s> <b className="font-mono">{EDIT.reviewer} {EDIT.unit}</b> · <b className={approved ? "text-[#3ecf8e]" : "text-[#f2b84b]"}>{approved ? "Delivered" : "Ready for review"}</b></MobileStat>
              <Card>
                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-[13px]">{EDIT.label}</p>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[12px] text-white/50">
                      <Pencil className="size-3 text-[#f2b84b]" aria-hidden /> Edited by reviewer · Claude said{" "}
                      <span className="font-mono line-through">{EDIT.claude}</span>
                    </p>
                  </div>
                  <span className="font-mono text-[15px] font-semibold tabular">
                    {reviewT > 0.5 ? EDIT.reviewer : EDIT.claude} {EDIT.unit}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 border-t border-white/10 px-4 py-3">
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[12px] font-medium transition-colors duration-300",
                      approved ? "bg-[#3ecf8e]/15 text-[#3ecf8e]" : "bg-[#f2b84b]/15 text-[#f2b84b]",
                    )}
                  >
                    {approved ? "Delivered" : "Ready for review"}
                  </span>
                  <span
                    className={cn(
                      "inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium transition-all duration-200",
                      approved ? "scale-[0.97] bg-[#3ecf8e] text-[#0f1218]" : "bg-[#5b7cff] text-white",
                    )}
                  >
                    {approved ? <Check className="size-4" aria-hidden /> : null}
                    {approved ? "Approved" : "Approve and deliver"}
                  </span>
                </div>
              </Card>
            </Panel>

            <Panel on={step === "bill"}>
              <StepHead n="04" title="Approval is the moment you are billed.">
                One Stripe meter event per sheet. Its identifier is built from the job, sheet, revision and meter, so a retry can never
                bill the same sheet twice. Delivered late? The charge comes back as a credit on its own.
              </StepHead>
              <MobileStat>One meter event · <b className="font-mono">sheets_taken_off</b> · <b>$6.00</b></MobileStat>
            </Panel>

            <Panel on={step === "addendum"}>
              <StepHead n="05" title="Addendum 4 replaced four sheets. You pay for four.">
                The architect reissued A4.2, AI0.1, AI1.0 and AI1.2. A re-takeoff is $3 a sheet, so the addendum costs $12. A1.0 did not
                change, so it costs nothing. Addendum 3 only changed the specs: $0.
              </StepHead>
              <MobileStat>Base set <b>$48.00</b> · Addendum 3 <b>$0.00</b> · Addendum 4 <b className="text-[#8ea4ff]">$12.00</b></MobileStat>
              <Card>
                {[
                  ["Base set, 8 sheets", "$48.00", false],
                  ["Addendum 3, specs only", "$0.00", false],
                  ["Addendum 4, 4 sheets replaced", "$12.00", true],
                ].map(([k, v, hi], i) => (
                  <Row key={k as string} show={seg(p, 0.86 + i * 0.02, 0.89 + i * 0.02)} k={k as string}>
                    <span className={cn("font-mono font-semibold tabular", hi ? "text-[#8ea4ff]" : "text-white")}>{v}</span>
                  </Row>
                ))}
              </Card>
              <div className="mt-4 flex flex-wrap gap-2 lg:mt-[clamp(12px,2.5dvh,24px)]">{actions}</div>
            </Panel>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------- pieces ----------
function Chip({ show, children, tone = "blue" }: { show: number; children: ReactNode; tone?: "blue" | "amber" }) {
  return (
    <div
      className="col-start-1 row-start-1 flex w-fit items-center gap-2 self-end rounded-full border bg-[#151922]/90 px-3.5 py-1.5 text-[11px] text-white/80 sm:text-[12px]"
      style={{
        opacity: show,
        transform: `translateY(${(1 - show) * 10}px)`,
        borderColor: tone === "amber" ? "rgb(242 184 75 / 0.4)" : "rgb(255 255 255 / 0.12)",
      }}
    >
      {children}
    </div>
  );
}

function Rail({ step, p, onPick }: { step: StepId; p: number; onPick: (id: StepId) => void }) {
  const steps = STEPS.slice(1);
  return (
    <nav aria-label="Story steps" className={cn("transition-opacity duration-300", step === "intro" ? "opacity-55" : "opacity-100")}>
      <ol className="flex gap-1.5">
        {steps.map((s, i) => {
          const next = steps[i + 1]?.from ?? 1;
          const fill = clamp((p - s.from) / (next - s.from));
          const on = step === s.id;
          return (
            <li key={s.id} className="flex-1">
              <button type="button" onClick={() => onPick(s.id)} className="group block w-full py-1 text-left" aria-current={on ? "step" : undefined}>
                <span className="block h-[3px] overflow-hidden rounded-full bg-white/12">
                  <span className="block h-full rounded-full bg-[#5b7cff]" style={{ width: `${fill * 100}%` }} />
                </span>
                <span
                  className={cn(
                    "mt-2 block truncate text-[10.5px] font-medium transition-colors sm:text-[12px]",
                    on ? "text-white" : "text-white/40 group-hover:text-white/70",
                  )}
                >
                  <span className="font-mono">0{i + 1}</span> {s.label}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Panel({ on, children }: { on: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(
        "absolute inset-x-0 top-0 transition-[opacity,transform] duration-500 ease-out lg:top-1/2",
        on ? "pointer-events-auto translate-y-0 opacity-100 lg:-translate-y-1/2" : "pointer-events-none translate-y-3 opacity-0 lg:-translate-y-[46%]",
      )}
      aria-hidden={!on}
      inert={!on}
    >
      {children}
    </div>
  );
}

function StepHead({ n, title, children }: { n: string; title: string; children: ReactNode }) {
  return (
    <div>
      <p className="font-mono text-[12px] text-[#8ea4ff]">{n}</p>
      <h2 className="mt-1 text-[22px] leading-[1.1] font-semibold tracking-[-0.025em] sm:text-[28px] lg:mt-1.5 lg:text-[clamp(30px,5.25dvh,38px)]">{title}</h2>
      <p className="mt-2 max-w-[34rem] text-[13.5px] leading-relaxed text-white/65 lg:mt-[clamp(8px,1.75dvh,16px)] lg:text-[16px]">{children}</p>
    </div>
  );
}

function MobileStat({ children }: { children: ReactNode }) {
  return (
    <p className="mt-3 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-[12.5px] text-white/70 sm:hidden [&_b]:font-semibold [&_b]:text-white">
      {children}
    </p>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="mt-4 hidden overflow-hidden rounded-2xl border border-white/10 bg-white/[0.035] sm:block lg:mt-[clamp(12px,3dvh,28px)]">{children}</div>
  );
}

function Row({ k, show, children, dot }: { k: string; show: number; children: ReactNode; dot?: string }) {
  return (
    <div
      className="flex items-center justify-between gap-4 border-t border-white/10 px-4 py-2.5 text-[13px] first:border-t-0"
      style={{ opacity: 0.25 + 0.75 * show }}
    >
      <span className="flex items-center gap-2 text-white/55">
        {dot ? <span className="size-2 rounded-[2px]" style={{ background: dot }} /> : null}
        {k}
      </span>
      <span style={{ transform: `translateX(${(1 - show) * 6}px)` }} className="text-right">
        {children}
      </span>
    </div>
  );
}
