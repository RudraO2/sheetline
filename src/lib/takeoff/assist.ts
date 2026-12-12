// Takeoff facts from one sheet's text layer, and takeoff suggestions built from them without AI.
// Pure (browser + Node): no pdf.js, no AI, no I/O. The AI assist (src/lib/ai) sends these facts to the model and
// falls back to heuristicSuggestions() when the model is not available.
//
// What it reads:
// - door and frame schedule rows ("202 STORAGE 3' - 0" x 7' - 0" x 1 3/4" A HM PT 2 HM PT WHITE HL - A"):
//   door number, room, size, door and frame material, and whether door and frame are painted (PT / PAINT)
// - door tags on the plan (schedule numbers seen outside the schedule; else tags like 101A)
// - rooms (a capitalised room name with a room number right under it)
// - wall / partition type legend entries ("TYPE A: 3 5/8" MTL STUDS ... 5/8" GWB EA SIDE")
// - notes about gypsum board, ceilings and soffits, paint and finishes, patching and infill (numbered notes are
//   joined across lines so a quote is the whole note)
import type { PageText, SheetIndexEntry, TakeoffSuggestion } from "../types";
import { fracCenter, inFrac, isVertical, normalizeSpaces, pageLines, type FracBox, type Line, type TextItem } from "../pdf/lines";
import { detectTitleBlock } from "../pdf/titleblock";

export type DoorRow = {
  number: string;
  room: string | null;
  size: string | null;
  doorMaterial: string | null;
  frameMaterial: string | null;
  doorPainted: boolean | null;
  framePainted: boolean | null;
  /** The whole row as printed, for the basis text. */
  text: string;
};

export type TakeoffFacts = {
  doorSchedule: DoorRow[];
  /** Unique door numbers seen on the drawing outside the schedule. */
  doorTags: string[];
  doorTagSource: "schedule-match" | "tag-shape" | null;
  rooms: { number: string | null; name: string }[];
  wallTypes: { tag: string; text: string }[];
  ceilingNotes: string[];
  ceilingHeights: string[];
  drywallNotes: string[];
  paintNotes: string[];
  patchNotes: string[];
  viewTitles: string[];
  /** Counts the model may use as quantities (anything else must be measured). */
  counts: Record<string, number>;
};

// ---------- paragraphs (numbered notes joined across lines) ----------

export type Paragraph = { text: string; x: number; y: number; size: number };

/** Joins stacked lines in the same column into paragraphs; a numbered line ("9. ...") starts a new one. */
export function paragraphs(page: PageText, exclude?: FracBox, excludeItems?: Set<TextItem>): Paragraph[] {
  const lines = pageLines(page, { maxGap: 3 }).filter(
    (l) => !l.vertical && (!exclude || !inFrac(l, page, exclude)) && (!excludeItems || !l.items.every((it) => excludeItems.has(it))),
  );
  // Column order: left edge, then top to bottom.
  const sorted = [...lines].sort((a, b) => a.x - b.x || b.y - a.y);
  const used = new Set<Line>();
  const out: Paragraph[] = [];
  const byTop = [...lines].sort((a, b) => b.y + b.h - (a.y + a.h));
  for (const start of sorted) {
    if (used.has(start)) continue;
    used.add(start);
    const parts = [start];
    let cur = start;
    for (;;) {
      const size = Math.max(4, cur.size);
      // Next line under `cur`, starting at about the same x (hanging indent allowed).
      const next = byTop.find(
        (l) =>
          !used.has(l) &&
          l.y + l.h <= cur.y + 0.5 &&
          cur.y - (l.y + l.h) <= 1.1 * size &&
          l.x >= cur.x - 2 &&
          l.x <= start.x + 2.2 * size &&
          Math.abs(l.size - cur.size) <= 0.25 * cur.size,
      );
      if (!next || /^\d{1,2}[.)]\s/.test(next.text) || /^[A-Z][.)]\s/.test(next.text)) break;
      used.add(next);
      parts.push(next);
      cur = next;
    }
    out.push({ text: normalizeSpaces(parts.map((p) => p.text).join(" ")), x: start.x, y: start.y + start.h, size: start.size });
  }
  // Reading order for output: top to bottom, left to right.
  return out.sort((a, b) => b.y - a.y || a.x - b.x);
}

// ---------- door schedule ----------

const SIZE_RE = String.raw`(\d{1,2}\s*'\s*-?\s*\d{1,2}(?:\s+\d\/\d)?\s*"?\s*[xX×]\s*\d{1,2}\s*'\s*-?\s*\d{1,2}(?:\s+\d\/\d)?\s*"?|\d{2,3}\s*"\s*[xX×]\s*\d{2,3}\s*")`;
const DOOR_ROW_RE = new RegExp(String.raw`^(\d{1,4}[A-Z]?|[A-Z]\d{1,3}[A-Z]?)\s+(?:([A-Z][A-Z0-9 .&/'#-]{1,40}?)\s+)?${SIZE_RE}(?:\s*[xX×]\s*\d+(?:\s+\d\/\d)?\s*"?)?\s*(.*)$`);
const MATERIAL_RE = /^(HM|H\.M\.|HMF|ALUM|AL|ALUMINUM|WD|WOOD|SCW|STL|STEEL|FRP|FG|GL|GLASS|EXIST(?:ING)?|EXIST\.)$/i;
const PAINT_RE = /^(PT|PNT|PTD|PAINT(?:ED)?|P-?\d{1,2})$/i;
const NOT_PAINT_RE = /^(FF|PF|PREFIN(?:ISHED)?|FACTORY|ANOD(?:IZED)?|STAIN(?:ED)?|CLEAR|WD-?\d|ST-?\d|CL)$/i;

function parseDoorRow(text: string): DoorRow | null {
  const m = text.match(DOOR_ROW_RE);
  if (!m) return null;
  const [, number, room, size, rest] = m;
  const tokens = rest.split(/\s+/).filter(Boolean);
  let doorMaterial: string | null = null;
  let frameMaterial: string | null = null;
  let doorPainted: boolean | null = null;
  let framePainted: boolean | null = null;
  for (const t of tokens) {
    if (MATERIAL_RE.test(t)) {
      if (!doorMaterial) doorMaterial = t.toUpperCase();
      else if (!frameMaterial) frameMaterial = t.toUpperCase();
      continue;
    }
    const painted = PAINT_RE.test(t) ? true : NOT_PAINT_RE.test(t) ? false : null;
    if (painted === null) continue;
    if (frameMaterial) {
      if (framePainted === null) framePainted = painted;
    } else if (doorMaterial) {
      if (doorPainted === null) doorPainted = painted;
    }
  }
  // A door finish column that shows "-" right after the door material means "no finish": not painted.
  if (doorMaterial && doorPainted === null) {
    const i = tokens.findIndex((t) => MATERIAL_RE.test(t));
    if (i >= 0 && tokens[i + 1] === "-") doorPainted = false;
  }
  return {
    number,
    room: room ? normalizeSpaces(room) : null,
    size: normalizeSpaces(size),
    doorMaterial,
    frameMaterial,
    doorPainted,
    framePainted,
    text: normalizeSpaces(text),
  };
}

// ---------- main ----------

const ROOM_STOP_RE =
  /^(EXISTING|NEW|TYP\.?|TYPICAL|SIM\.?|NOTE|NOTES|SEE|REMOVE|DN|UP|EQ|CLR|MIN\.?|MAX\.?|NORTH|PLAN|DETAIL|SECTION|ELEVATION|SCHEDULE|TYPE|DOOR|FRAME|WALL|GRADE|SIDEWALK|NOT IN SCOPE|SCALE|SHEET|PROJECT|DATE|REV\.?|DESCRIPTION|GLAZING|ALTERNATE|MULLION|SEED|LOAM.*|DRAWN BY.*|CHECKED BY.*)$/i;

const CEILING_RE = /\b(CEILINGS?|CLG\.?|SOFFITS?|BULKHEADS?|A\.?C\.?T\.?|ACOUSTICAL|REFLECTED CEILING)\b/i;
const HEIGHT_RE = /\b(\d{1,2}\s*'\s*-\s*\d{1,2}(?:\s+\d\/\d)?\s*"?)\s*(?:A\.?F\.?F\.?|AFF)\b/i;
const DRYWALL_RE = /\b(GWB|G\.W\.B\.|GYP(?:SUM)?\.?\s*(?:BD\.?|BOARD)|GYPSUM|DRYWALL|MTL\.?\s+STUDS?|METAL\s+STUDS?|STUDS?|FURRING|SHAFT\s*WALL|CEMENT\s+BOARD|PARTITIONS?|BLOCKING)\b/i;
/** Notes that describe no new work for drywall or paint. */
const NO_WORK_RE = /\bTO\s+REMAIN\b|\bDIMENSIONS?\s+(?:ARE|SHOWN)\b|\bDO\s+NOT\s+SCALE\b|^\d{1,2}[.)]\s*REFER\s+TO\b|\bBY\s+MANUFACTURER\b/i;
const STRONG_DRYWALL_RE = /\b(GWB|G\.W\.B\.|GYP|GYPSUM|DRYWALL|FURRING|SHAFT\s*WALL|CEMENT\s+BOARD|LEVEL\s+[45])\b/i;
const PAINT_NOTE_RE = /\b(PAINT(?:ED|ING)?|PRIMER|LEVEL\s+[45]\s+FINISH|FINISH\s+SCHEDULE|WALL\s+FINISH)\b|\bPT\b(?=\s+(?:TO\s+MATCH|WHITE|[A-Z]+\s+COLOR))/i;
const PATCH_RE = /\b(PATCH(?:ING)?|INFILL|IN-FILL|REPAIR|MATCH\s+EXISTING)\b/i;
const WALL_TYPE_HEAD_RE = /\b(PARTITION|WALL)\s+TYPES?\b/i;
const WALL_TYPE_ENTRY_RE = /^(?:(?:PARTITION|WALL)\s+)?(?:TYPE\s+)?([A-Z]{1,2}\d{0,2}[A-Za-z]?|\d{1,2}[A-Z]?)\s*(?:[-:–=]|\s{2,})\s*(.{6,})$/;
const ASSEMBLY_RE = /\b(GWB|GYP|GYPSUM|STUDS?|CMU|BOARD|FURR|LAYER|MTL|METAL|WOOD|INSUL|BRICK|HR\b|HOUR|RATED|STC)\b/i;

function pushUnique(list: string[], s: string, max: number, maxLen = 260) {
  const t = s.length > maxLen ? s.slice(0, maxLen - 3).trimEnd() + "..." : s;
  const key = t.slice(0, 60);
  if (list.length < max && !list.some((x) => x.slice(0, 60) === key)) list.push(t);
}

/** Facts for takeoff, read from one page's text layer. */
export function extractTakeoffFacts(page: PageText): TakeoffFacts {
  const tb = detectTitleBlock(page);
  const tbBox: FracBox = tb.layout === "unknown" ? { x0: 0.82, y0: 0.8, x1: 1, y1: 1 } : tb.region;
  const outsideTb = (it: { x: number; y: number; w: number; h: number }) => !inFrac(it, page, tbBox);

  // Door schedule rows: start at an item that begins with a door number and read to the right on the same
  // baseline (other text on that baseline further left, such as a hardware list, is not part of the row).
  const horiz = page.items.filter((it) => !isVertical(it) && outsideTb(it));
  const doorSchedule: DoorRow[] = [];
  const scheduleItems = new Set<TextItem>();
  const seenDoor = new Set<string>();
  const starts = horiz.filter((it) => /^(\d{1,4}[A-Z]?|[A-Z]\d{1,3}[A-Z]?)(\s|$)/.test(it.str.trim())).sort((a, b) => b.y - a.y || a.x - b.x);
  for (const it of starts) {
    if (scheduleItems.has(it)) continue;
    const cy = it.y + it.h / 2;
    const row = horiz
      .filter((o) => o.x >= it.x - 0.5 && Math.abs(o.y + o.h / 2 - cy) <= 0.45 * Math.min(o.h, it.h) && Math.max(o.h, it.h) / Math.min(o.h, it.h) < 1.9)
      .sort((a, b) => a.x - b.x);
    const members: TextItem[] = [];
    let right = -Infinity;
    for (const o of row) {
      if (members.length && o.x - right > 18 * Math.max(4, it.h)) break;
      members.push(o);
      right = Math.max(right, o.x + o.w);
    }
    const parsed = parseDoorRow(normalizeSpaces(members.map((m) => m.str).join(" ")));
    if (!parsed || seenDoor.has(parsed.number)) continue;
    seenDoor.add(parsed.number);
    doorSchedule.push(parsed);
    for (const m of members) scheduleItems.add(m);
  }
  doorSchedule.sort((a, b) => a.number.localeCompare(b.number, "en", { numeric: true }));

  // Door tags: schedule numbers that also appear elsewhere on the sheet; without a schedule, tags like 101A.
  const loose = page.items.filter((it) => !scheduleItems.has(it) && !isVertical(it) && outsideTb(it));
  const tokens = new Map<string, number>();
  for (const it of loose) {
    for (const tok of it.str.trim().split(/\s+/)) tokens.set(tok, (tokens.get(tok) ?? 0) + 1);
  }
  let doorTags: string[] = [];
  let doorTagSource: TakeoffFacts["doorTagSource"] = null;
  if (doorSchedule.length) {
    doorTags = doorSchedule.map((d) => d.number).filter((n) => tokens.has(n));
    if (doorTags.length) doorTagSource = "schedule-match";
  } else {
    doorTags = [...tokens.keys()].filter((t) => /^\d{3}[A-Z]$/.test(t)).sort();
    if (doorTags.length) doorTagSource = "tag-shape";
  }

  // Rooms: a capitalised name with a 2-4 digit number right under it.
  const rooms: TakeoffFacts["rooms"] = [];
  const numberItems = loose.filter((it) => /^\d{2,4}[A-Z]?$/.test(it.str.trim()));
  for (const it of loose) {
    const name = normalizeSpaces(it.str);
    if (name.length < 3 || name.length > 32 || !/^[A-Z][A-Z .&/'-]*[A-Z.]$/.test(name) || ROOM_STOP_RE.test(name)) continue;
    const cx = it.x + it.w / 2;
    const num = numberItems.find((n) => {
      const ncx = n.x + n.w / 2;
      const gap = it.y - (n.y + n.h);
      return gap >= -0.3 * it.h && gap <= 1.6 * it.h && Math.abs(ncx - cx) <= Math.max(it.w * 0.6, 3 * n.h) && n.h <= it.h * 1.05;
    });
    if (!num) continue;
    const number = num.str.trim();
    if (!rooms.some((r) => r.number === number && r.name === name)) rooms.push({ number, name });
  }

  // Notes and legend entries from joined paragraphs.
  const paras = paragraphs(page, tbBox, scheduleItems);
  const wallTypes: TakeoffFacts["wallTypes"] = [];
  const ceilingNotes: string[] = [];
  const ceilingHeights: string[] = [];
  const drywallNotes: string[] = [];
  const paintNotes: string[] = [];
  const patchNotes: string[] = [];
  const viewTitles: string[] = [];
  const legendHeads = paras.filter((p) => WALL_TYPE_HEAD_RE.test(p.text) && p.text.length < 60);
  // Body text size: the size that carries the most note text (paragraphs of 15+ characters, weighted by length).
  const weight = new Map<number, number>();
  for (const p of paras) if (p.text.length >= 15) weight.set(Math.round(p.size * 2) / 2, (weight.get(Math.round(p.size * 2) / 2) ?? 0) + p.text.length);
  const medianSize = [...weight.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 8;
  for (const p of paras) {
    const t = p.text;
    if (t.length < 4) continue;
    if (p.size >= medianSize * 1.4 && t.length <= 60 && /[A-Z]{3}/.test(t) && !/^\d/.test(t)) {
      pushUnique(viewTitles, t.replace(/^[A-Z]{0,2}\d{1,2}[A-Z]?\s+/, ""), 14, 80);
    }
    const wt = t.match(WALL_TYPE_ENTRY_RE);
    if (wt && ASSEMBLY_RE.test(wt[2]) && (legendHeads.length || /\bTYPE\b/i.test(t))) {
      const tag = wt[1].toUpperCase();
      if (!wallTypes.some((w) => w.tag === tag)) wallTypes.push({ tag, text: normalizeSpaces(wt[2]).slice(0, 220) });
    }
    const h = t.match(HEIGHT_RE);
    if (h && CEILING_RE.test(t)) pushUnique(ceilingHeights, normalizeSpaces(h[1]), 8, 20);
    if (t.length < 8 || p.size >= medianSize * 1.4) continue; // view titles are not notes
    if (CEILING_RE.test(t) && !/\bIN-?\s*CEILING\b/i.test(t)) pushUnique(ceilingNotes, t, 8);
    if (DRYWALL_RE.test(t)) pushUnique(drywallNotes, t, 16);
    if (PAINT_NOTE_RE.test(t)) pushUnique(paintNotes, t, 8);
    if (PATCH_RE.test(t)) pushUnique(patchNotes, t, 8);
  }
  // Strong drywall words first (GWB, gypsum, furring), weak ones (stud, partition, blocking) after.
  const strength = (n: string) => (STRONG_DRYWALL_RE.test(n) ? 2 : 0) + (/\b(NEW|PROVIDE|INSTALL|PATCH|INFILL)\b/i.test(n) ? 1 : 0);
  drywallNotes.sort((a, b) => strength(b) - strength(a));
  drywallNotes.splice(10);
  // "E1 - EXISTING WALL TYPE" style view titles also name wall types.
  for (const v of viewTitles) {
    const m = v.match(/^([A-Z]{1,2}\d{1,2})\s*-\s*(.*WALL TYPE.*)$/i);
    if (m && !wallTypes.some((w) => w.tag === m[1])) wallTypes.push({ tag: m[1].toUpperCase(), text: m[2] });
  }

  const doorsPainted = doorSchedule.filter((d) => d.doorPainted).length;
  const framesPainted = doorSchedule.filter((d) => d.framePainted).length;
  const counts: Record<string, number> = {};
  if (doorSchedule.length) counts.doorScheduleRows = doorSchedule.length;
  if (doorsPainted) counts.doorsPainted = doorsPainted;
  if (framesPainted) counts.framesPainted = framesPainted;
  // Per material, so a split such as "4 hollow metal frames + 2 aluminum frames" can be checked too.
  for (const d of doorSchedule) {
    if (d.doorPainted && d.doorMaterial) counts[`doorsPainted_${d.doorMaterial}`] = (counts[`doorsPainted_${d.doorMaterial}`] ?? 0) + 1;
    if (d.framePainted && d.frameMaterial) counts[`framesPainted_${d.frameMaterial}`] = (counts[`framesPainted_${d.frameMaterial}`] ?? 0) + 1;
  }
  if (doorTags.length) counts.doorTags = doorTags.length;
  if (rooms.length) counts.rooms = rooms.length;
  if (wallTypes.length) counts.wallTypes = wallTypes.length;
  return { doorSchedule, doorTags, doorTagSource, rooms, wallTypes, ceilingNotes, ceilingHeights, drywallNotes, paintNotes, patchNotes, viewTitles, counts };
}

// ---------- suggestions without AI ----------

const listOf = (xs: string[], max = 12) => (xs.length > max ? `${xs.slice(0, max).join(", ")} and ${xs.length - max} more` : xs.join(", "));

function quote(s: string, max = 180) {
  const t = s.length > max ? s.slice(0, max - 3).trimEnd() + "..." : s;
  return `"${t}"`;
}

/** Takeoff suggestions from the facts alone. Quantities only where they are counts read from the sheet. */
export function heuristicSuggestions(facts: TakeoffFacts, sheet: Pick<SheetIndexEntry, "sheetNumber" | "title" | "discipline">): TakeoffSuggestion[] {
  const out: TakeoffSuggestion[] = [];
  const ds = facts.doorSchedule;
  if (ds.length) {
    const painted = ds.filter((d) => d.doorPainted);
    const frames = ds.filter((d) => d.framePainted);
    if (painted.length) {
      const mats = [...new Set(painted.map((d) => d.doorMaterial).filter(Boolean))].join("/") || "scheduled";
      out.push({
        item: `Paint ${mats} doors, both faces (door finish PT on the schedule)`,
        unit: "EA",
        qty: painted.length,
        basis: `Door and frame schedule: ${painted.length} of ${ds.length} doors have a paint finish (${listOf(painted.map((d) => d.number))}).`,
        confidence: "high",
      });
    }
    if (frames.length) {
      const mats = [...new Set(frames.map((d) => d.frameMaterial).filter(Boolean))].join("/") || "scheduled";
      out.push({
        item: `Paint ${mats} door frames (frame finish PT on the schedule)`,
        unit: "EA",
        qty: frames.length,
        basis: `Door and frame schedule: ${frames.length} frames have a paint finish (${listOf(frames.map((d) => d.number))}).`,
        confidence: "high",
      });
    }
    if (!painted.length && !frames.length) {
      out.push({
        item: "Doors and frames on the schedule (check the finish column before pricing paint)",
        unit: "EA",
        qty: ds.length,
        basis: `Door and frame schedule rows: ${listOf(ds.map((d) => d.number))}. No paint finish could be read.`,
        confidence: "medium",
      });
    }
  } else if (facts.doorTags.length) {
    out.push({
      item: "Doors and frames to paint (confirm against the door schedule)",
      unit: "EA",
      qty: facts.doorTags.length,
      basis: `${facts.doorTags.length} door tags found on the sheet: ${listOf(facts.doorTags)}.`,
      confidence: "medium",
    });
  }
  for (const w of facts.wallTypes.slice(0, 6)) {
    out.push({
      item: `Partition type ${w.tag}: ${w.text}`.slice(0, 200),
      unit: "LF",
      qty: null,
      basis: `Wall type legend on the sheet: ${quote(`${w.tag} ${w.text}`)}. Measure the length on the plan.`,
      confidence: "high",
    });
  }
  if (facts.rooms.length) {
    out.push({
      item: `Wall paint by room (${facts.rooms.length} room${facts.rooms.length > 1 ? "s" : ""})`,
      unit: "SF",
      qty: null,
      basis: `Rooms named on the sheet: ${listOf(facts.rooms.map((r) => `${r.number ?? ""} ${r.name}`.trim()))}. Measure wall length x height per room.`,
      confidence: "medium",
    });
  }
  // Notes: skip ones that describe no work ("existing ceiling to remain", dimension rules), and use each note once.
  const used = new Set<string>();
  const take = (notes: string[], max: number) => {
    const picked: string[] = [];
    for (const n of notes) {
      if (picked.length >= max) break;
      if (used.has(n) || NO_WORK_RE.test(n)) continue;
      used.add(n);
      picked.push(n);
    }
    return picked;
  };
  // Picks in priority order (paint shorthand such as "PT TO MATCH EXISTING" is paint, not patching), shown in
  // trade order. Patch notes about walls and ceilings come before general ones; notes that give work to the G.C. last.
  const patchScore = (n: string) =>
    (/\b(WALLS?|CEILINGS?|GYP|GWB|PARTITIONS?|DRYWALL)\b/i.test(n) ? 2 : 0) + (/^\d{1,2}[.)]\s/.test(n) ? 1 : 0) - (/\b(GC|G\.C\.)\b/i.test(n) ? 1 : 0);
  const paintPicked = take(facts.paintNotes.filter((n) => /\b(PAINT(?:ED|ING)?|PT|PRIMER)\b/i.test(n)), 2);
  const patchPicked = take([...facts.patchNotes].sort((a, b) => patchScore(b) - patchScore(a)), 2);
  const drywallPicked = take(facts.drywallNotes, 2);
  const ceilingPicked = take(facts.ceilingNotes, 2);
  for (const n of patchPicked) {
    out.push({ item: "Patch, repair or infill where work is removed", unit: "SF", qty: null, basis: `Note on the sheet: ${quote(n)}`, confidence: "medium" });
  }
  for (const n of drywallPicked) {
    const strong = STRONG_DRYWALL_RE.test(n);
    out.push({
      item: /\b(PATCH|INFILL)/i.test(n) ? "Patch or infill gypsum board (from a note)" : strong ? "Gypsum board work called out in a note" : "Framing or blocking called out in a note (check who provides it)",
      unit: "SF",
      qty: null,
      basis: `Note on the sheet: ${quote(n)}`,
      confidence: strong || /\b(PATCH|INFILL)/i.test(n) ? "medium" : "low",
    });
  }
  for (const n of ceilingPicked) {
    out.push({
      item: `Ceiling or soffit work${facts.ceilingHeights.length ? ` (heights noted: ${facts.ceilingHeights.join(", ")})` : ""}`,
      unit: "SF",
      qty: null,
      basis: `Note on the sheet: ${quote(n)}`,
      confidence: "medium",
    });
  }
  for (const n of paintPicked) {
    out.push({ item: "Paint called out in a note", unit: "SF", qty: null, basis: `Note on the sheet: ${quote(n)}`, confidence: "medium" });
  }
  if (!out.length) {
    out.push({
      item: `Check ${sheet.sheetNumber ?? "this sheet"} for drywall and paint scope`,
      unit: "SF",
      qty: null,
      basis: "No door schedule, wall type legend, rooms or drywall, ceiling or paint notes were found in the sheet text. Measure from the drawing.",
      confidence: "low",
    });
  }
  return out.slice(0, 14);
}

/** Compact text of the facts for the model prompt. */
export function factsDigest(facts: TakeoffFacts, maxChars = 6000): string {
  const parts: string[] = [];
  if (facts.doorSchedule.length) {
    parts.push(
      `Door and frame schedule rows (${facts.doorSchedule.length}):\n` +
        facts.doorSchedule
          .map((d) => `- ${d.text} [door material ${d.doorMaterial ?? "?"}, door painted ${d.doorPainted ?? "?"}, frame material ${d.frameMaterial ?? "?"}, frame painted ${d.framePainted ?? "?"}]`)
          .join("\n"),
    );
  }
  if (facts.doorTags.length) parts.push(`Door tags seen on the drawing (${facts.doorTags.length}): ${facts.doorTags.join(", ")}`);
  if (facts.rooms.length) parts.push(`Rooms (${facts.rooms.length}): ${facts.rooms.map((r) => `${r.number ?? "?"} ${r.name}`).join("; ")}`);
  if (facts.wallTypes.length) parts.push(`Wall / partition types:\n${facts.wallTypes.map((w) => `- ${w.tag}: ${w.text}`).join("\n")}`);
  if (facts.ceilingHeights.length) parts.push(`Ceiling heights noted: ${facts.ceilingHeights.join(", ")}`);
  const notes = (label: string, xs: string[]) => xs.length && parts.push(`${label}:\n${xs.map((x) => `- ${x}`).join("\n")}`);
  notes("Ceiling and soffit notes", facts.ceilingNotes);
  notes("Gypsum board, framing and partition notes", facts.drywallNotes);
  notes("Paint and finish notes", facts.paintNotes);
  notes("Patch, repair and infill notes", facts.patchNotes);
  if (facts.viewTitles.length) parts.push(`View titles on the sheet: ${facts.viewTitles.join("; ")}`);
  const counts = Object.entries(facts.counts);
  if (counts.length) parts.push(`Counts read from the text: ${counts.map(([k, v]) => `${k}=${v}`).join(", ")}`);
  let out = parts.join("\n\n");
  if (out.length > maxChars) out = out.slice(0, maxChars - 20) + "\n[cut for length]";
  return out || "Nothing about doors, rooms, wall types, ceilings, gypsum board, paint or patching was found in the sheet text.";
}

/** Where a fact sits on the sheet, in plain words (for debugging output). */
export function where(it: TextItem, page: PageText): string {
  const c = fracCenter(it, page);
  return `${c.fy < 0.33 ? "upper" : c.fy > 0.66 ? "lower" : "middle"} ${c.fx < 0.33 ? "left" : c.fx > 0.66 ? "right" : "center"}`;
}

// ---------- merging suggestions from Claude and from the text rules ----------

const STOP = new Set(["the", "and", "of", "a", "an", "to", "on", "in", "at", "for", "with", "each", "both", "all", "per", "sheet", "existing", "new"]);
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w))
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );

/** Share of the smaller line's words that the other line also has. */
function overlap(a: string, b: string) {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
}

export const NOTES_ITEM = "Notes for the estimator";

/**
 * One list from Claude's lines and the text-rule lines: when both describe the same item in the same unit (e.g. both
 * say "Patch existing walls"), the first one (Claude's) stays and says the sheet text agrees. Notes lines are moved to
 * the end and never count as quantities.
 */
export function mergeSuggestions(list: TakeoffSuggestion[]): TakeoffSuggestion[] {
  const out: TakeoffSuggestion[] = [];
  const notes: TakeoffSuggestion[] = [];
  for (const s of list) {
    if (s.item === NOTES_ITEM) {
      notes.push(s);
      continue;
    }
    const twin = out.find((o) => o.unit === s.unit && overlap(o.item, s.item) >= 0.6);
    if (!twin) {
      out.push(s);
      continue;
    }
    if (twin.qty == null && s.qty != null) twin.qty = s.qty;
    const agree = twin.qty != null && s.qty != null && Math.abs(twin.qty - s.qty) < 0.01;
    const extra = s.basis.replace(/^Seen on the drawing by Claude:\s*/, "");
    if (!twin.basis.includes(extra)) twin.basis = `${twin.basis} Also from the sheet text${agree ? " (same number)" : s.qty != null ? ` (${s.qty} ${s.unit})` : ""}: ${extra}`;
  }
  return [...out, ...notes];
}

const SUGGESTION_METRIC: Partial<Record<TakeoffSuggestion["unit"], TakeoffSuggestion["unit"]>> = { LF: "M", SF: "M2", GAL: "L" };
const SUGGESTION_IMPERIAL: Partial<Record<TakeoffSuggestion["unit"], TakeoffSuggestion["unit"]>> = { M: "LF", M2: "SF", L: "GAL" };
const SUGGESTION_FACTOR: Partial<Record<TakeoffSuggestion["unit"], number>> = { LF: 0.3048, SF: 0.09290304, GAL: 3.785411784 };

/**
 * Suggestions in the workspace's units: LF -> M, SF -> M2, GAL -> L for metric (and back for imperial). Quantities are
 * converted; counts (EA, BOARDS) stay as they are. Imperial lists are returned unchanged.
 */
export function suggestionsInUnits(list: TakeoffSuggestion[], units: "imperial" | "metric"): TakeoffSuggestion[] {
  return list.map((s) => {
    if (units === "metric") {
      const to = SUGGESTION_METRIC[s.unit];
      if (!to) return s;
      const f = SUGGESTION_FACTOR[s.unit]!;
      return { ...s, unit: to, qty: s.qty == null ? null : Math.round(s.qty * f * 100) / 100 };
    }
    const to = SUGGESTION_IMPERIAL[s.unit];
    if (!to) return s;
    const f = SUGGESTION_FACTOR[to]!;
    return { ...s, unit: to, qty: s.qty == null ? null : Math.round((s.qty / f) * 10) / 10 };
  });
}
