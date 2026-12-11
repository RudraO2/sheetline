// Alignment check between two PNG renders: best integer shift by brute force on a downsampled ink mask.
// Run: npx tsx scripts/pdf-explore-align.ts a.png b.png
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
function gray(p: PNG) {
  const g = new Uint8Array(p.width * p.height);
  for (let i = 0; i < g.length; i++) g[i] = (p.data[i * 4] * 0.299 + p.data[i * 4 + 1] * 0.587 + p.data[i * 4 + 2] * 0.114) | 0;
  return g;
}
const a = PNG.sync.read(readFileSync(process.argv[2]));
const b = PNG.sync.read(readFileSync(process.argv[3]));
console.log("sizes", a.width, a.height, b.width, b.height);
const ga = gray(a), gb = gray(b);
const W = Math.min(a.width, b.width), H = Math.min(a.height, b.height);
let best = { dx: 0, dy: 0, score: Infinity };
for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
  let diff = 0, n = 0;
  for (let y = 20; y < H - 20; y += 3) for (let x = 20; x < W - 20; x += 3) {
    const va = ga[y * a.width + x] < 160 ? 1 : 0;
    const vb = gb[(y + dy) * b.width + (x + dx)] < 160 ? 1 : 0;
    if (va !== vb) diff++;
    n++;
  }
  if (diff < best.score) best = { dx, dy, score: diff };
  if (dx === 0 && dy === 0) console.log("zero-shift mismatched samples", diff, "of", n);
}
console.log("best shift", best);
