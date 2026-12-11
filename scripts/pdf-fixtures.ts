// Runs the whole Engine on the Maine BGS 3843 sample in Node and writes src/fixtures/maine-3843.json, plus PNG
// renders (2400 px and 480 px thumbnails) and change crops into public/samples/maine-3843/renders/.
// Steps: text layer -> heuristic index -> AI index -> addendum parses 1/2/3 (heuristic and AI) -> renders ->
// diffs of every replaced sheet against its previous version -> AI change summaries -> AI takeoff suggestions ->
// accuracy against the known truth (sheet list from the cover sheet and the addendum letters).
// AI answers are cached in node_modules/.cache/sheetline-ai, so a re-run makes no new model calls. Delete it to ask again.
// Run: npx tsx --conditions=react-server scripts/pdf-fixtures.ts [--no-ai] [--no-render]
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
process.env.AI_CACHE_DIR ??= "node_modules/.cache/sheetline-ai"; // gitignored with node_modules
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import type { AddendumParse, PageText, SheetIndexEntry, TakeoffSuggestion } from "../src/lib/types";
import { analyzeSet, compactPageText, heuristicSheetIndex, parseDrawingIndex, sheetKey } from "../src/lib/pdf/titleblock";
import { parseAddendumHeuristic, plainParse } from "../src/lib/pdf/addendum";
import { composeChangeCrops, diffRgba, type Rgba } from "../src/lib/pdf/diff-core";
import { normalizeSpaces, pageLines } from "../src/lib/pdf/lines";
import { extractTakeoffFacts } from "../src/lib/takeoff/assist";
import { addendumParseDetailed, changeSummaryDetailed, heuristicChangeSummary, sheetIndexDetailed, takeoffAssistDetailed } from "../src/lib/ai";
import { extractPagesTextNode, loadPdfNode, renderPageRgbaNode, type NodePdf } from "./pdf-node";

const NO_AI = process.argv.includes("--no-ai");
const NO_RENDER = process.argv.includes("--no-render");
const DIR = "public/samples/maine-3843";
const OUT_DIR = path.join(DIR, "renders");
const FULL = 2400;
const THUMB = 480;

// ---------- known truth ----------
// Base set: the sheet list on the cover sheet (read by parseDrawingIndex, checked by eye). Addenda: the letters.
const TRUTH = {
  base: {
    sheets: ["GI001", "GI002", "GI003", "AD101", "AE101", "AE501"],
    relevant: ["AD101", "AE101", "AE501"],
    revision: "0",
    revisionDate: "2026-04-22",
  },
  add1: { replaced: ["AE101", "AE501"], specOnly: false, drawings: ["AE101", "AE501"], revision: "1", narrativePages: 3 },
  add2: { replaced: ["AD101", "AE101", "AE501"], specOnly: false, drawings: ["AD101", "AE101", "AE501"], revision: "2", narrativePages: 31 },
  add3: { replaced: [] as string[], specOnly: true, drawings: [] as string[], revision: null, narrativePages: 6, bidDate: { from: "August 6, 2026", to: "August 13, 2026" } },
};
const TITLE_TRUTH: Record<string, string> = {
  GI001: "COVER SHEET",
  GI002: "SYMBOLS AND ABBREVIATIONS",
  GI003: "CODE REVIEW NOTES",
  AD101: "FIRST FLOOR REMOVALS PLAN",
  AE101: "FIRST FLOOR PLAN & DETAILS",
  AE501: "REMOVAL AND CONSTRUCTION DETAILS",
};

type SetKey = "base" | "add1" | "add2" | "add3";
const FILES: Record<SetKey, string> = {
  base: "drawings.pdf",
  add1: "addendum-1.pdf",
  add2: "addendum-2.pdf",
  add3: "addendum-3.pdf",
};

type SetRun = {
  key: SetKey;
  file: string;
  doc: NodePdf;
  pages: PageText[];
  heuristic: SheetIndexEntry[];
  index: SheetIndexEntry[];
  indexSource: string;
  indexModel: string | null;
  indexError: string | null;
  indexMs: number;
  aiPages: number[];
};

const ms = (t0: number) => Date.now() - t0;
const pct = (a: number, b: number) => (b ? `${a}/${b} (${Math.round((100 * a) / b)}%)` : "n/a");

function writePng(file: string, img: { data: Uint8ClampedArray | Uint8Array; width: number; height: number }) {
  const png = new PNG({ width: img.width, height: img.height });
  png.data = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength);
  const buf = PNG.sync.write(png, { colorType: 2, deflateLevel: 9 });
  writeFileSync(file, buf);
  return buf;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync("src/fixtures", { recursive: true });
  const t0 = Date.now();
  const sets = {} as Record<SetKey, SetRun>;

  // 1-2. text layer, heuristic index, AI index
  for (const key of Object.keys(FILES) as SetKey[]) {
    const file = path.join(DIR, FILES[key]);
    const t1 = Date.now();
    const doc = await loadPdfNode(file);
    const pages = compactPageText(await extractPagesTextNode(doc));
    const textMs = ms(t1);
    const heuristic = heuristicSheetIndex(pages);
    let index = heuristic;
    let indexSource = "heuristic";
    let indexModel: string | null = null;
    let indexError: string | null = NO_AI ? "skipped (--no-ai)" : null;
    let indexMs = 0;
    let aiPages: number[] = [];
    if (!NO_AI) {
      const r = await sheetIndexDetailed(pages, { setKind: key === "base" ? "base" : "addendum" });
      index = r.value;
      indexSource = r.source;
      indexModel = r.model;
      indexError = r.error;
      indexMs = r.ms;
      aiPages = r.aiPages;
    }
    sets[key] = { key, file: FILES[key], doc, pages, heuristic, index, indexSource, indexModel, indexError, indexMs, aiPages };
    console.log(`${key}: ${pages.length} pages, text ${textMs} ms, index ${indexSource}${indexModel ? ` (${indexModel})` : ""} ${indexMs} ms, AI saw pages [${aiPages.join(",")}]${indexError ? ` error: ${indexError}` : ""}`);
  }

  // 3. addendum parses
  const addenda: Record<string, { heuristic: AddendumParse; ai: AddendumParse | null; source: string; model: string | null; error: string | null; ms: number; letter: string; warnings: string[] }> = {};
  for (const key of ["add1", "add2", "add3"] as const) {
    const s = sets[key];
    // Same input Data passes: the narrative pages only, and the set's index.
    const narrative = s.pages.filter((p) => s.index.find((e) => e.pageIndex === p.pageIndex)?.isNarrative);
    const h = parseAddendumHeuristic(narrative, s.index);
    const heuristic = plainParse(h);
    const warnings = h.warnings;
    const letter = h.letterPages.flatMap((i) => pageLines(narrative[i], { maxGap: 7 }).filter((l) => !l.vertical).map((l) => normalizeSpaces(l.text))).join("\n");
    let ai: AddendumParse | null = null;
    let source = "heuristic";
    let model: string | null = null;
    let error: string | null = NO_AI ? "skipped (--no-ai)" : null;
    let took = 0;
    if (!NO_AI) {
      const r = await addendumParseDetailed(narrative, s.index);
      ai = r.source === "ai" ? r.value : null;
      source = r.source;
      model = r.model;
      error = r.error;
      took = r.ms;
    }
    addenda[key] = { heuristic, ai, source, model, error, ms: took, letter, warnings };
    const use = ai ?? heuristic;
    console.log(`${key} addendum: ${source}${model ? ` (${model})` : ""} ${took} ms -> replaced [${use.replaced.map((r) => r.sheetNumber).join(", ")}] specOnly=${use.specOnly}${error ? ` error: ${error}` : ""}`);
  }

  // 4. renders
  type RenderInfo = { set: SetKey; pageIndex: number; sheetNumber: string; revision: string; image: string; thumb: string; width: number; height: number; thumbWidth: number; thumbHeight: number; bytes: number; ms: number };
  const renders: RenderInfo[] = [];
  const rgba = new Map<string, Rgba>();
  const drawingPages = (key: SetKey) => sets[key].index.filter((e) => !e.isNarrative && e.sheetNumber);
  for (const key of ["base", "add1", "add2"] as const) {
    for (const e of drawingPages(key)) {
      const name = `${key}-${sheetKey(e.sheetNumber)}-r${e.revision}`;
      const t1 = Date.now();
      const full = await renderPageRgbaNode(sets[key].doc, e.pageIndex, FULL);
      rgba.set(`${key}:${sheetKey(e.sheetNumber)}`, full);
      let bytes = 0;
      let thumbW = 0;
      let thumbH = 0;
      if (!NO_RENDER) {
        bytes = writePng(path.join(OUT_DIR, `${name}.png`), full).length;
        const th = await renderPageRgbaNode(sets[key].doc, e.pageIndex, THUMB);
        writePng(path.join(OUT_DIR, `${name}-thumb.png`), th);
        thumbW = th.width;
        thumbH = th.height;
      }
      renders.push({ set: key, pageIndex: e.pageIndex, sheetNumber: e.sheetNumber!, revision: e.revision, image: `/samples/maine-3843/renders/${name}.png`, thumb: `/samples/maine-3843/renders/${name}-thumb.png`, width: full.width, height: full.height, thumbWidth: thumbW, thumbHeight: thumbH, bytes, ms: ms(t1) });
      console.log(`render ${name}: ${full.width}x${full.height}, ${Math.round(bytes / 1024)} KB, ${ms(t1)} ms`);
    }
  }

  // 5-6. diffs of replaced sheets against the previous version, change crops, change summaries
  type DiffInfo = {
    set: SetKey;
    sheetNumber: string;
    against: SetKey;
    revision: string;
    ratio: number;
    drawingRatio: number;
    visiblyChanged: boolean;
    shift: { dx: number; dy: number };
    boxes: { x: number; y: number; w: number; h: number; region: string; kind: string; pixels: number }[];
    regionCounts: Record<string, number>;
    ms: number;
    crops: { old: string; new: string } | null;
    summary: string;
    summarySource: string;
    summaryModel: string | null;
    summaryError: string | null;
    affectsDrywallOrPaint: string | null;
    heuristicSummary: string;
  };
  const diffs: DiffInfo[] = [];
  const previous: Record<string, SetKey[]> = { add1: ["base"], add2: ["add1", "base"] };
  for (const key of ["add1", "add2"] as const) {
    for (const e of drawingPages(key)) {
      const k = sheetKey(e.sheetNumber);
      const against = previous[key].find((p) => rgba.has(`${p}:${k}`));
      if (!against) continue;
      const oldImg = rgba.get(`${against}:${k}`)!;
      const newImg = rgba.get(`${key}:${k}`)!;
      const page = sets[key].pages[e.pageIndex];
      const tb = analyzeSet([page])[0].titleBlock.region;
      const t1 = Date.now();
      const d = diffRgba(oldImg, newImg, { titleBlock: tb });
      const took = ms(t1);
      const regionCounts: Record<string, number> = {};
      for (const b of d.boxes) regionCounts[b.region] = (regionCounts[b.region] ?? 0) + 1;
      const name = `${key}-${k}-r${e.revision}`;
      let crops: DiffInfo["crops"] = null;
      let summary = heuristicChangeSummary(d);
      let summarySource = "heuristic";
      let summaryModel: string | null = null;
      let summaryError: string | null = NO_AI ? "skipped (--no-ai)" : null;
      let affects: string | null = null;
      const comp = composeChangeCrops(oldImg, newImg, d.boxes);
      if (comp) {
        const oldBuf = writePng(path.join(OUT_DIR, `${name}-change-old.png`), comp.old);
        const newBuf = writePng(path.join(OUT_DIR, `${name}-change-new.png`), comp.new);
        crops = { old: `/samples/maine-3843/renders/${name}-change-old.png`, new: `/samples/maine-3843/renders/${name}-change-new.png` };
        if (!NO_AI) {
          const r = await changeSummaryDetailed({ sheetNumber: e.sheetNumber!, title: e.title, oldPngBase64: oldBuf.toString("base64"), newPngBase64: newBuf.toString("base64"), boxes: d.boxes });
          if (r.source === "ai") summary = r.value;
          summarySource = r.source;
          summaryModel = r.model;
          summaryError = r.error;
          affects = r.affectsDrywallOrPaint;
        }
      }
      diffs.push({
        set: key,
        sheetNumber: e.sheetNumber!,
        against,
        revision: e.revision,
        ratio: d.ratio,
        drawingRatio: d.drawingRatio,
        visiblyChanged: d.visiblyChanged,
        shift: d.shift,
        boxes: d.boxes.map(({ x, y, w, h, region, kind, pixels }) => ({ x, y, w, h, region, kind, pixels })),
        regionCounts,
        ms: took,
        crops,
        summary,
        summarySource,
        summaryModel,
        summaryError,
        affectsDrywallOrPaint: affects,
        heuristicSummary: heuristicChangeSummary(d),
      });
      console.log(`diff ${name} vs ${against}: ${took} ms, ${d.boxes.length} boxes ${JSON.stringify(regionCounts)}, ratio ${d.ratio}, visible ${d.visiblyChanged}\n   summary (${summarySource}): ${summary}`);
    }
  }

  // 7. takeoff suggestions for the trade-relevant base sheets
  const takeoff: { sheetNumber: string; source: string; model: string | null; error: string | null; ms: number; counts: Record<string, number>; suggestions: TakeoffSuggestion[] }[] = [];
  for (const e of sets.base.index.filter((x) => x.tradeRelevant)) {
    const page = sets.base.pages[e.pageIndex];
    const facts = extractTakeoffFacts(page);
    if (NO_AI) {
      takeoff.push({ sheetNumber: e.sheetNumber!, source: "heuristic", model: null, error: "skipped (--no-ai)", ms: 0, counts: facts.counts, suggestions: [] });
      continue;
    }
    const r = await takeoffAssistDetailed({ page, sheet: e });
    takeoff.push({ sheetNumber: e.sheetNumber!, source: r.source, model: r.model, error: r.error, ms: r.ms, counts: facts.counts, suggestions: r.value });
    console.log(`takeoff ${e.sheetNumber}: ${r.source}${r.model ? ` (${r.model})` : ""} ${r.ms} ms, ${r.value.length} suggestions${r.error ? ` error: ${r.error}` : ""}`);
    for (const s of r.value) console.log(`   [${s.confidence}] ${s.item} | ${s.unit} ${s.qty ?? "-"}`);
  }

  // 8. accuracy against the truth
  const coverIndex = parseDrawingIndex(sets.base.pages);
  const acc = { sheetNumbers: [0, 0], titles: [0, 0], revisions: [0, 0], relevance: [0, 0], narrative: [0, 0], heuristicRelevance: [0, 0] };
  const misses: string[] = [];
  for (const key of ["base", "add1", "add2", "add3"] as const) {
    const s = sets[key];
    const expectDrawings = key === "base" ? TRUTH.base.sheets : TRUTH[key].drawings;
    const expectNarrative = key === "base" ? 0 : TRUTH[key].narrativePages;
    const narrativeFound = s.index.filter((e) => e.isNarrative).length;
    acc.narrative[0] += Math.min(narrativeFound, expectNarrative) - Math.max(0, narrativeFound - expectNarrative) + expectDrawings.filter((sn) => s.index.some((e) => !e.isNarrative && sheetKey(e.sheetNumber) === sn)).length;
    acc.narrative[1] += expectNarrative + expectDrawings.length;
    for (const sn of expectDrawings) {
      const e = s.index.find((x) => sheetKey(x.sheetNumber) === sn);
      const h = s.heuristic.find((x) => sheetKey(x.sheetNumber) === sn);
      acc.sheetNumbers[1]++;
      if (e) acc.sheetNumbers[0]++;
      else misses.push(`${key}: ${sn} not found`);
      acc.titles[1]++;
      if (e && normalizeSpaces(e.title ?? "").toUpperCase() === TITLE_TRUTH[sn]) acc.titles[0]++;
      else misses.push(`${key}: ${sn} title "${e?.title}" (expected "${TITLE_TRUTH[sn]}")`);
      const expRev = key === "base" ? TRUTH.base.revision : TRUTH[key as "add1" | "add2"].revision;
      acc.revisions[1]++;
      if (e?.revision === expRev) acc.revisions[0]++;
      else misses.push(`${key}: ${sn} revision ${e?.revision} (expected ${expRev})`);
      const expRel = TRUTH.base.relevant.includes(sn);
      acc.relevance[1]++;
      if (e && e.tradeRelevant === expRel) acc.relevance[0]++;
      else misses.push(`${key}: ${sn} relevant=${e?.tradeRelevant} (expected ${expRel})`);
      acc.heuristicRelevance[1]++;
      if (h && h.tradeRelevant === expRel) acc.heuristicRelevance[0]++;
    }
  }
  const addAcc: Record<string, { heuristic: boolean; ai: boolean | null; quotesVerbatim: string; note: string }> = {};
  const norm = (q: string) => q.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
  for (const key of ["add1", "add2", "add3"] as const) {
    const t = TRUTH[key];
    const ok = (p: AddendumParse | null) => {
      if (!p) return null;
      const got = p.replaced.map((r) => sheetKey(r.sheetNumber)).sort().join(",");
      return got === [...t.replaced].sort().join(",") && p.specOnly === t.specOnly && p.added.length === 0 && p.deleted.length === 0;
    };
    const use = addenda[key].ai ?? addenda[key].heuristic;
    const letterN = norm(addenda[key].letter);
    const verbatim = use.replaced.filter((r) => r.quote && letterN.includes(norm(r.quote))).length;
    let note = "";
    if (key === "add3") {
      const all = [...use.otherChanges, use.summary].join(" ");
      note = /August 13/i.test(all) && /August 6/i.test(all) ? "bid date move Aug 6 -> Aug 13 reported" : "bid date move NOT reported";
    }
    addAcc[key] = { heuristic: ok(addenda[key].heuristic)!, ai: ok(addenda[key].ai), quotesVerbatim: pct(verbatim, use.replaced.length), note };
  }

  const accuracy = {
    sheetNumbers: pct(acc.sheetNumbers[0], acc.sheetNumbers[1]),
    titles: pct(acc.titles[0], acc.titles[1]),
    revisions: pct(acc.revisions[0], acc.revisions[1]),
    relevance: pct(acc.relevance[0], acc.relevance[1]),
    relevanceHeuristicOnly: pct(acc.heuristicRelevance[0], acc.heuristicRelevance[1]),
    narrativeVsDrawing: pct(acc.narrative[0], acc.narrative[1]),
    addenda: addAcc,
    revisedSheetsVisiblyChanged: pct(diffs.filter((d) => d.visiblyChanged).length, diffs.length),
    misses,
    coverSheetIndex: Object.fromEntries(coverIndex),
  };
  console.log("\nACCURACY", JSON.stringify(accuracy, null, 2));

  const fixture = {
    project: "State of Maine BGS project 3843, Wellness Center re-use renovation (public bid documents)",
    source: "https://www.maine.gov/dafs/bgs/node/42",
    generatedAt: new Date().toISOString(),
    generator: "scripts/pdf-fixtures.ts",
    renderWidth: FULL,
    thumbWidth: THUMB,
    sets: Object.fromEntries(
      (Object.keys(sets) as SetKey[]).map((k) => {
        const s = sets[k];
        return [
          k,
          {
            file: `/samples/maine-3843/${s.file}`,
            pages: s.pages.length,
            pageSizesIn: [...new Set(s.pages.map((p) => `${Math.round(p.width / 72)}x${Math.round(p.height / 72)}`))],
            textItems: s.pages.reduce((n, p) => n + p.items.length, 0),
            indexSource: s.indexSource,
            indexModel: s.indexModel,
            indexError: s.indexError,
            indexMs: s.indexMs,
            aiPages: s.aiPages,
            index: s.index,
            heuristicIndex: s.heuristic,
          },
        ];
      }),
    ),
    addenda: Object.fromEntries(Object.entries(addenda).map(([k, v]) => [k, { source: v.source, model: v.model, error: v.error, ms: v.ms, parse: v.ai ?? v.heuristic, heuristic: v.heuristic, warnings: v.warnings }])),
    renders,
    diffs,
    takeoff,
    accuracy,
    totalMs: ms(t0),
  };
  writeFileSync("src/fixtures/maine-3843.json", JSON.stringify(fixture, null, 1));
  console.log(`\nwrote src/fixtures/maine-3843.json in ${Math.round(ms(t0) / 1000)} s`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
