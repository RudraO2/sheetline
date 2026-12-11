// Cross-checks heuristic sheet numbers and titles against the set's own drawing list (cover sheet index).
// Run: npx tsx scripts/pdf-heuristics-check.ts demo-data/maine-3809/3809_Drawings_MCCS.pdf
import { analyzeSet, parseDrawingIndex, sheetKey } from "../src/lib/pdf/titleblock";
import { extractPagesTextNode, loadPdfNode } from "./pdf-node";

const norm = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

async function main() {
  const doc = await loadPdfNode(process.argv[2]);
  const pages = await extractPagesTextNode(doc);
  const index = parseDrawingIndex(pages);
  const an = analyzeSet(pages);
  let numOk = 0, titleOk = 0, inIndex = 0, drawings = 0;
  const found = new Set<string>();
  for (const a of an) {
    if (a.isNarrative) { console.log(`p${a.pageIndex} NARRATIVE (${a.narrativeKind})`); continue; }
    drawings++;
    const sn = a.sheetNumber?.value ?? null;
    if (sn) found.add(sheetKey(sn));
    const idxTitle = sn ? index.get(sheetKey(sn)) : undefined;
    if (idxTitle !== undefined) { inIndex++; numOk++; }
    const tOk = idxTitle !== undefined && (norm(a.title).includes(norm(idxTitle)) || norm(idxTitle).includes(norm(a.title)));
    if (tOk) titleOk++;
    if (!tOk) console.log(`p${a.pageIndex} ${sn ?? "??"} title="${a.title}" index="${idxTitle ?? "(not in index)"}" rev=${a.revision.revision} ${a.revision.date ?? ""} scale=${a.scales.mainScale ?? a.scales.titleBlockScale} disc=${a.discipline} rel=${a.relevant} tb=${a.titleBlock.layout} conf=${a.sheetNumber?.confidence}`);
  }
  const missing = [...index.keys()].filter((k) => !found.has(k));
  console.log(`\nindex entries: ${index.size}; drawing pages: ${drawings}; sheet numbers in index: ${numOk}/${drawings}; titles matching index: ${titleOk}/${drawings}`);
  console.log(`index entries with no page: ${missing.join(", ") || "none"}`);
  const disc = new Map<string, number>();
  for (const a of an) disc.set(`${a.discipline}${a.relevant ? "+" : ""}`, (disc.get(`${a.discipline}${a.relevant ? "+" : ""}`) ?? 0) + 1);
  console.log("discipline (+ = relevant):", JSON.stringify(Object.fromEntries(disc)));
}
main();
