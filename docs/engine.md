# Engine: reading drawings, finding what changed, takeoff help

Owner: Engine. Last updated 11 Dec 2026, night IST. Numbers below come from `src/fixtures/maine-3843.json`
(written by `scripts/pdf-fixtures.ts`) unless a section says otherwise.

## What the Engine does

1. Reads every page of a plan set or addendum PDF in the browser (pdf.js): positioned text for each page, and PNG
   renders at 2400 px (plus 480 px thumbnails).
2. Builds the sheet index on the server: sheet number, title, revision and date, scale, discipline, text page or
   drawing, and whether the sheet matters for drywall and paint (this decides billing). Rules first, then the model.
3. Reads an addendum letter: which sheets the architect replaced, added or deleted, in the architect's exact words,
   whether it is specs only, and other changes (moved bid date, spec sections).
4. Compares the old and new render of each replaced sheet in the browser and boxes the changed areas; the model
   describes the change in one or two sentences.
5. Gives the estimator takeoff suggestions for a sheet (door schedule counts, rooms, wall types, ceiling, gypsum board,
   paint and patch notes), and the math for measuring (scale, lengths, areas, boards, studs, tape, mud, paint).

## Files

| File | What it holds | Runs in |
|---|---|---|
| `src/lib/pdf/client.ts` | `loadPdf`, `extractPagesText`, `renderPagePng`, `diffSheets`, `makeChangeCrops`, `blobToBase64`, re-exports `titleBlockRegion`, `compactPageText` | browser only |
| `src/lib/pdf/text.ts` | pdf.js text items to `PageText` (viewport transform, ligature fixes) | browser + Node |
| `src/lib/pdf/lines.ts` | text lines, page fractions, dates | browser + Node |
| `src/lib/pdf/titleblock.ts` | title block heuristics: sheet number, title, revision, scale, discipline, text pages, relevance; `heuristicSheetIndex` | browser + Node |
| `src/lib/pdf/addendum.ts` | addendum letter heuristics: numbered items, replaced/added/deleted, moved dates, spec sections; `parseAddendumHeuristic` | browser + Node |
| `src/lib/pdf/diff-core.ts` | pixel diff on RGBA buffers, box labels (drawing / title block / margin), change crops | browser + Node |
| `src/lib/takeoff/assist.ts` | takeoff facts from the text layer, suggestions without AI | browser + Node |
| `src/lib/takeoff/scale.ts`, `geometry.ts`, `drywall.ts` | scale parsing, measuring on a render, drywall and paint quantities | browser + Node |
| `src/lib/ai/gemini.ts` | one structured-JSON Gemini call: time box, model fallback, hedging, pauses after quota errors | server |
| `src/lib/ai/prompts.ts` | prompts, answer schemas, answer parsers, page digests | server (pure) |
| `src/lib/ai/index.ts` | `aiSheetIndex`, `aiAddendumParse`, `aiChangeSummary`, `aiTakeoffAssist` (the contract) and `*Detailed` versions | server |
| `src/app/api/ai/assist/route.ts` | `POST /api/ai/assist` | server |
| `scripts/pdf-fixtures.ts` | runs everything on Maine 3843, writes the fixture and renders | Node |
| `src/fixtures/maine-3843.json` | index, addendum parses, renders, diffs, change summaries, takeoff suggestions, accuracy | data |
| `public/samples/maine-3843/renders/` | 11 sheet renders (2400 x 1714) + thumbnails (480 x 343) + 5 pairs of change crops | static |

## Pipeline and who calls what

| Step | Where | Function | Caller |
|---|---|---|---|
| Open PDF | browser | `loadPdf(url \| File \| ArrayBuffer)` | UI `src/lib/client/pipeline.ts` |
| Text of every page | browser | `extractPagesText(pdf, onProgress?)` then compact with `compactPageText` | UI |
| Sheet index | server | `aiSheetIndex(pages, { setKind })` | Data `src/lib/db/sets.ts` (`POST /api/jobs/[id]/sets`) |
| No-AI index | anywhere | `heuristicSheetIndex(pages)` | Data fallback |
| Addendum reading | server | `aiAddendumParse(narrativePages, index)` | Data `sets.ts` |
| No-AI addendum | anywhere | `parseAddendumHeuristic(pages, index)` (+ `plainParse`) | Data fallback |
| Renders | browser | `renderPagePng(pdf, pageIndex, 2400)` and `480` for thumbnails | UI |
| Diff | browser | `diffSheets(oldPng, newPng, { titleBlock? })` | UI `compareOne` |
| Crops for the model | browser | `makeChangeCrops(oldPng, newPng, boxes)` then `blobToBase64` | UI (see request in `docs/requests.md`) |
| Change summary | server | `aiChangeSummary({ sheetNumber, title, oldPngBase64, newPngBase64, boxes })` | Data `src/lib/db/sheets.ts` (`POST /api/sheets/[id]/change`) |
| Takeoff suggestions | server | `POST /api/ai/assist { sheetId, refresh? }` | UI desk (`src/lib/client/api.ts`) |
| Measuring | browser | `parseScale`, `feetPerPixel`, `polylineLengthFt`, `polygonAreaSf`, `calibrateFeetPerPoint`, `parseFeetInches`, `formatFeetInches` | UI desk |
| Quantities | browser | `calculateDrywall`, `calculatePaint`, `wallPaintArea` | UI desk |

### `POST /api/ai/assist`

Body `{ sheetId: uuid, refresh?: boolean }`. Reads `sheets.page_text`, number, title, scale; runs the takeoff assist;
stores `{ suggestions, source, model, error, at }` in `sheets.assist`; answers
`{ ok: true, suggestions, source: "ai" | "heuristic", model, cached, error }`. A cached answer comes back at once
(0.5 s on the dev server); the first call took 12.6 s on AE101. `refresh: true` asks again (use it when `source` is
`"heuristic"`). Errors: 400 bad id, 404 unknown sheet, 409 `narrative` (text page) or `no_page_text`. No customer
session needed (estimator desk). Two requests for the same sheet on one server share one model call.
No `runtime` export: `cacheComponents: true` makes Next 16 reject it (Node.js is the default); `maxDuration = 120`.

### Suggestion rules

`qty` is a number only when it is a count read from the sheet text for the same kind of thing (doors, frames, rooms);
everything else has `qty: null` and must be measured. `basis` says where the line came from, quoting the sheet.
On AE101 the door and frame schedule gives: 4 hollow metal doors with a paint finish (202-205), 4 hollow metal frames,
2 aluminum frames (200, 201), all checked against the schedule rows.

## Accuracy on Maine BGS 3843 (truth: cover sheet drawing list and the three addendum letters)

| What | Result |
|---|---|
| Text page or drawing, all 51 pages of the 4 PDFs | 51/51 |
| Sheet numbers, 11 drawing pages (6 base, 2 in Addendum 1, 3 in Addendum 2) | 11/11 |
| Titles | 11/11 |
| Revision number and date (base 0 on 2026-04-22, A1 rev 1 on 2026-07-27, A2 rev 2 on 2026-08-03) | 11/11 |
| Drywall/paint relevance (AD101, AE101, AE501 yes; GI001-GI003 no) | 11/11 (rules alone also 11/11) |
| Addendum 1 replaces AE101, AE501 | correct (rules and AI) |
| Addendum 2 replaces AD101, AE101, AE501; adds spec 087100, replaces 014000 | correct (rules and AI) |
| Addendum 3 specs only; bid date Aug 6 to Aug 13, 2026, 2:00 pm, and 5 other moved dates | correct (rules and AI) |
| Quotes are the architect's exact words | 5/5 |
| Replaced sheets with a visible drawing change | 5/5 (title block stamp and plot date boxes are labelled and do not count) |
| Change summaries that name an item the architect's letter lists for that sheet | 5/5 (for example AD101 rev 2: "removing an existing card reader and door bell"; letter: "Clarified doorbell and card reader") |

The relevance call for AE501 changed between two early runs (Data saw it too). It is now stable: when the sheet
number and title settle relevance (plans, details, sections, schedules, removal plans, covers, structural, MEP,
civil), the rule decision is kept and the model only words the reason; the model decides only unsure sheets
(code notes, unknown titles). Calls also send a fixed `seed`.

## PDF findings that shaped the code

- Drawing sheets are 42 x 30 in (3024 x 2160 pt). The MediaBox starts at (-1512, -1080), so raw text matrices are wrong;
  text always goes through the page viewport transform (`text.ts`).
- Every drawing page has a full text layer (Revit export, about 700 items on AE101). Addendum letters are 8.5 x 11 with a
  broken Calibri "ti" ligature (U+019F), fixed in `cleanText`. Addendum 1 page 1 is a scanned sign-in sheet (no text).
- Title block is a right-hand column: sheet number is the largest sheet-number text near "SHEET No."; the revision
  table rows read "1 ADDENDUM 01 07/27/2026"; the title block scale says "As indicated", so the main view scale is used.
- Revised sheets line up with the old ones exactly (0 px shift), so a pixel diff is reliable. The title block
  revision stamp and the plot date in the margin change on every reissue; they are boxed but labelled `titleblock` /
  `margin` and do not make a sheet "visibly changed".
- Door schedule rows share a baseline with an unrelated hardware list on AE101; rows are read from the door number to
  the right only.
- Timing in Node: text of a 34-page addendum 0.5-1 s; heuristic index under 50 ms; render 1-18 s per sheet at 2400 px
  (GI003 is the slowest); PNG 0.4-1.6 MB; diff 170-270 ms per sheet. In the browser (Opera, background tab) AE101 rev 1
  rendered at 2400 px in 23 s, so show progress while rendering.

## AI: models, time boxes and fallbacks

- Models: `gemini-3.5-flash`, fallback `gemini-3.5-flash-lite` (override with `GEMINI_MODEL`,
  `GEMINI_MODEL_FALLBACK`). Key `GEMINI_API_KEY`, server only, never logged (errors are redacted).
- Every call: JSON answer with a schema, parsed with zod; at most 3 attempts (first model, other model, first model
  again only after a 503 or timeout); per-attempt time box; a deadline under Data's own timeout (index 50 s of 60,
  addendum 34 of 40, change summary 40 of 45; assist 75 of 120). After a 429 the model is paused (retry delay from
  Google, or 15 min for a daily quota) so a burst does not burn quota.
- Hedging: if the first model has not answered after 12-22 s, the other model is asked too and the first good answer
  wins. Change summaries start on lite (about 10 s with two crops; flash took 18-44 s).
- Grounding: sheet numbers and titles must be printed on the page; addendum sheets must be in the letter or attached;
  quotes must match the letter word for word (else the rule reader's quote is used); counts must be counts read from
  the sheet. Structural, MEP, civil and text pages are never relevant (pricing rule).
- When the model gives nothing usable, `aiSheetIndex`, `aiAddendumParse`, `aiChangeSummary` and `aiTakeoffAssist`
  throw `AiError`. Data catches it and uses the Engine heuristics, labelled as fallback, so a heuristic answer is never
  cached as AI. `sheetIndexDetailed`, `addendumParseDetailed`, `changeSummaryDetailed`, `takeoffAssistDetailed` never
  throw for AI reasons; they return `{ value, source: "ai" | "heuristic", model, error, ms }`. A set with no drawing
  pages (Addendum 3) needs no model call and returns the rule answer.
- Measured latency (11 Dec): index 3-10 s per set on flash; addendum 3-9 s; takeoff assist 14-23 s on flash, 1.4 s on
  lite; change summary 10-13.5 s on lite.
- Free tier: `gemini-3.5-flash` hit its daily free-tier quota at about 21:30 IST on 11 Dec (shared by all four
  engineers' tests). Google resets daily quotas at midnight Pacific, which is 13:30 IST, so calls made tonight count
  against the event morning. Lite still answered. Data keeps AI answers by text hash (`ai_cache`), so the sample only
  needs the model once; warm it before the demo and avoid extra test calls.

## pdf.js in the browser (Next 16, Turbopack, Vercel)

- pdf.js is imported lazily inside the functions (`import("pdfjs-dist")`), so `client.ts` is safe to import from
  client components during server rendering. Call it only from effects and event handlers.
- Worker: `GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url)`.
  Turbopack emits it as `/_next/static/media/pdf.worker.min.<hash>.mjs`. Checked on the dev server: served as
  `application/javascript`, byte-identical to the package worker, and a real browser (Opera, Chromium 158) loaded it
  as a module worker and read and rendered Addendum 1 page 4 (AE101 rev 1: 731 text items, 2400 x 1714 PNG).
  On Vercel the same file is a static asset on the CDN; no `next.config` change is needed.
- If the worker fails to start, `loadPdf` retries once with the same pdf.js version's worker from jsDelivr.
- Standard fonts, CMaps and the JPX/JBIG2 wasm decoders load from jsDelivr only for PDFs that need them. If a Content
  Security Policy is added, allow `https://cdn.jsdelivr.net` in `script-src`, `worker-src` and `connect-src`.
- `disableWorkerRendering: true`: pages render on a normal canvas on the main thread. Renders are capped at 16 million
  pixels and 16,000 px a side (phone Safari limits); 2400 px wide is well inside.
- Node scripts use `pdfjs-dist/legacy/build/pdf.mjs` with `@napi-rs/canvas` (`scripts/pdf-node.ts`); text extraction
  shares `text.ts`, so Node and browser give the same `PageText`.

## Claude automatic takeoff on Maine BGS 3809 (12 Dec)

`src/lib/ai/claude.ts` `claudeAutoTakeoff` sends Claude Sonnet 5.5 (adaptive thinking, effort high, structured
output) the whole 2400 px render plus its four overlapping quarters at full resolution (`sheetQuarters`, pngjs). The
API scales a whole 42 x 30 in sheet down to about 1568 px, where wall type tags (S3A, SF2A) and dimension strings are
unreadable; with the quarters Claude reads them. Before the change, at effort medium and one image, A1.0 gave one
"typical partition" of 300 LF marked "tags not legible", and A1.1, A1.2, A8.0, AI1.0 gave no walls at all.

The sample `public/samples/maine-3809/` is cut from the public bid set (https://www.maine.gov/dafs/bgs/node/42,
SMCC Health Science Center Renovations): `drawings.pdf` is 8 of the 59 sheets (A1.0, A1.1, A1.2, A4.2, A8.0, AI0.1,
AI1.0, AI1.2), pages copied unchanged with pdf-lib. Eight, not more, so that the base set (8 x $6) and Addendum 4
(4 x $3) together use exactly the $60 trial and the whole demo runs without buying a pack (the door schedule A0.3A and
finish plan AI1.1 were tried and dropped; they gave 2 and 9 lines). `addendum-3.pdf` is the whole Addendum 3
(specs only, bid date moved to 31 Jul). `addendum-4.pdf` is an excerpt of Addendum 4: the narrative page, the four
reissued architectural sheets (A4.2, AI0.1, AI1.0, AI1.2, all revision 4, all in the base excerpt) and the 17 pages of
RFI responses; the civil sheets, cover and spec sections are left out. The rules read Addendum 4 as replacing exactly
those 4 sheets and Addendum 3 as spec-only. All 4 reissued sheets differ visibly from the base (pixel diff), so
Addendum 4 bills $12.

Live run on https://sheetline-app.vercel.app (`scripts/data-test-sample-3809.ts`, 10-sheet version, 12 Dec): all 10
sheets went from submit to Ready for review in 37 s (runs in parallel, 9.5-39 s each); A1.0 had 32 lines and 339 LF of
walls; approving it sent one `sheets_taken_off` meter event; Addendum 4 created exactly the 4 revised sheets.

Offline run (`scripts/ai-auto-takeoff-pdf.ts`, 10 sheets in parallel, 10-34 s each, longest 34 s):

| Sheet | Walls (types, LF) | Lines | Notes |
|---|---|---|---|
| A1.0 ground floor plan | 3 types, 407 LF (S3A, furring on existing walls, stair enclosures) | 22 | doors, rooms, boards, studs, track, paint |
| A1.1 first floor plan | 2 types, 28 LF | 16 | only the IT 125 area is new work |
| A1.2 second floor plan | 4 types, 87 LF | 26 | |
| A8.0 ground floor RCP | 1, 300 LF | 9 | reads 8'-8" ceiling as wall height; GWB soffits |
| AI1.0 finish plan ground | 1, 180 LF | 12 | doors, frames, window frames, rooms |
| AI1.2 finish plan second | 1, 59 LF | 9 | mostly existing, out of scope |
| A4.2 stair/shaft details | 1, 35 LF shaft wall | 9 | height 34.8 ft from the shaft sections |
| (dropped) AI1.1 / A0.3A | 21 LF / none | 9 / 2 | |
| AI0.1 notes and finish schedule | none | 1 | |

Numbers vary a little run to run (A1.0 gave 440 LF and 21 lines on an earlier run). The RCP and the finish plans show
the same walls as the floor plan, so a reviewer has to keep walls from double counting across sheets; Claude notes
this in its reviewer notes. Wall height is the desk default (10 ft) on most sheets because the plans give none.

## Known gaps

- Only Maine 3843 and 3809 have been tested. Sheets with no text layer (scans) get
  no sheet number or title from the rules; the model sees only the text digest, not the image, so they need a person.
- The rules-based takeoff suggestions read text only and leave lengths as `qty: null`. Claude's automatic takeoff
  (above) measures walls and counts doors and rooms from the image; the rules remain its fallback hints.
  Room detection needs a room name with its number right under it.
- The change summary sees crops, not the whole sheet; the UI currently crops the union of all boxes (see
  `docs/requests.md`), which works but is slower and less specific than `makeChangeCrops`.
- Free-tier quota is the main risk on demo day (see above).

## Scripts

All AI scripts need the react-server condition (the AI module imports `server-only`):

- `npx tsx --conditions=react-server scripts/pdf-fixtures.ts [--no-ai] [--no-render]`: full run on Maine 3843,
  writes the fixture and renders. AI answers are cached in `node_modules/.cache/sheetline-ai` (a re-run makes no model
  calls; delete the folder to ask again).
- `npx tsx --conditions=react-server scripts/ai-smoke.ts`: one tiny call to check the key and models.
- `npx tsx --conditions=react-server scripts/ai-auto-takeoff-pdf.ts <pdf> <page,...> [--width=2400] [--save]`: Claude's
  automatic takeoff on pages of a local PDF, as the server runs it (prints lines, saves nothing).
- `npx tsx --conditions=react-server scripts/ai-change-test.ts <old.png> <new.png> [minimal|low] [timeoutMs]`: times one change summary.
- `npx tsx scripts/ai-models.ts`: lists the Gemini models the key can use.
- `npx tsx scripts/pdf-heuristics.ts <pdf>`, `scripts/pdf-addendum-test.ts <pdf>`, `scripts/pdf-assist-test.ts <pdf> <page...>`,
  `scripts/pdf-diff-test.ts <old.pdf> <i> <new.pdf> <j> <out.png>`: rules only, no AI.
