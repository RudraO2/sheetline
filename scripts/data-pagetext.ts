// Data: builds PageText[] from a PDF the same way the browser does (displayed orientation, PDF points,
// origin bottom-left), so the core API can be tested without a browser.
// Run: npx tsx scripts/data-pagetext.ts <pdf> [out.json]   (prints page count and payload size)
import { readFileSync, writeFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PageText } from "../src/lib/types";

export async function pdfToPageText(file: string): Promise<PageText[]> {
  const data = new Uint8Array(readFileSync(file));
  const doc = await pdfjs.getDocument({ data, verbosity: 0 }).promise;
  const out: PageText[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items: PageText["items"] = [];
    for (const it of tc.items as Array<{ str?: string; transform?: number[]; width?: number; height?: number }>) {
      if (typeof it.str !== "string" || !it.str.trim() || !it.transform) continue;
      const m = pdfjs.Util.transform(vp.transform, it.transform) as number[];
      const fs = Math.hypot(m[2], m[3]) || it.height || 0;
      const vertical = Math.abs(m[1]) > Math.abs(m[0]);
      items.push({
        str: it.str,
        x: Math.round(m[4] * 10) / 10,
        y: Math.round((vp.height - m[5]) * 10) / 10,
        w: Math.round((vertical ? fs : it.width ?? 0) * 10) / 10,
        h: Math.round((vertical ? it.width ?? fs : fs) * 10) / 10,
      });
    }
    out.push({ pageIndex: i - 1, width: Math.round(vp.width), height: Math.round(vp.height), items });
    page.cleanup();
  }
  await (doc as unknown as { cleanup?: () => Promise<void> }).cleanup?.();
  return out;
}

async function main() {
  const file = process.argv[2];
  if (!file) {
    console.log("usage: npx tsx scripts/data-pagetext.ts <pdf> [out.json]");
    return;
  }
  const t0 = Date.now();
  const pages = await pdfToPageText(file);
  const json = JSON.stringify(pages);
  const items = pages.reduce((n, p) => n + p.items.length, 0);
  console.log(`${file}: ${pages.length} pages, ${items} text items, ${(json.length / 1024 / 1024).toFixed(2)} MB JSON, ${Date.now() - t0} ms`);
  const biggest = [...pages].sort((a, b) => b.items.length - a.items.length)[0];
  if (biggest) console.log(`largest page: #${biggest.pageIndex + 1} with ${biggest.items.length} items (${(JSON.stringify(biggest).length / 1024).toFixed(0)} KB)`);
  if (process.argv[3]) writeFileSync(process.argv[3], json);
}

if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("scripts/data-pagetext.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
