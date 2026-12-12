# Data + core API (owner: Data)

What the database layer and the core routes do, what they return, and the rules behind every billed line.
Code: `src/lib/db/**` (server only), `src/lib/domain/**` (pure, the UI may import it), routes under `src/app/api/{workspace,jobs,sheets,uploads,desk}` and `src/app/start`.

## Conventions
- Every route answers `{ ok: true, ...data }` or `{ ok: false, error, code?, ... }` with a real status code (`src/lib/domain/http.ts`). `error` is a plain sentence the UI can show as is. `code` is stable and machine-readable.
- Customer routes need the `sl_session` cookie (from `/start`). No session: 401 `no_session`.
- Bad or unknown ids are 404 `not_found` (another workspace's job or sheet is also 404, never 403).
- Bad bodies are 400 `invalid` with `issues`. Bodies over the limit are 413 `too_large`.
- Unexpected errors are 500 `server_error`; the detail goes to the server log only. Secrets never reach a response or a log line (`errorText` redacts Stripe keys).
- "Now" is the customer's Stripe test clock time (`clockNow` in `src/lib/db/deps.ts`), falling back to real time if Stripe cannot be reached. Due times, delivery times and the ledger all use it, so the demo console can move a whole month. Submit, expire and deliver read the clock from Stripe every time; `GET /api/workspace` (display only: the UI's countdown offset) uses the cached copy in `src/lib/stripe/reads.ts`, which Close the month and the reset drop.
- Stripe and AI calls go through `src/lib/db/deps.ts`. Every call has a timeout and a fallback: a Stripe or AI failure is stored next to the row and the flow keeps going. Nothing in the core API waits on a webhook.
- Routes that call Stripe or the AI export `maxDuration = 120`. They do not export `runtime`: Cache Components is on in `next.config.ts`, and Next 16 refuses any `runtime` export then, even `"nodejs"` (Node.js is already the default). See `node_modules/next/dist/docs/app/api-reference/file-conventions/route-segment-config/runtime.md`.

## Endpoints

| Route | Who | Body | Answer |
|---|---|---|---|
| `GET /start` | visitor | `?fresh=1` forces a new workspace | 303 to `/app/onboarding` (new) or `/app` (returning). Creates the fictional Lone Star Drywall workspace (Austin TX, `estimating+{id}@lonestar-drywall.example`), then the Stripe customer, test clock and rate card quote. Stripe failure: workspace still created, 303 to `/app/onboarding?setup_error=1`. Link prefetches get 204 and create nothing. |
| `GET /api/workspace` | customer | | `{ workspace: WorkspaceView, setupError, clockNow }` |
| `PATCH /api/workspace` | customer | `{ companyName?, contactName?, email?, address? }` | `{ workspace, stripeSynced, stripeError }`. India address: 400 `india_not_supported`. Stripe update failure does not fail the request. |
| `POST /api/workspace/stripe-retry` | customer | | `{ workspace, alreadySetUp }`, or 502 `stripe_setup_failed` |
| `GET /api/jobs` | customer | | `{ jobs: JobView[] }` (newest first, max 200) |
| `POST /api/jobs` | customer | `{ name, location?, bidDueAt?, rush? }` | 201 `{ job }` (a JobDetailView, status `draft`) |
| `GET /api/jobs/[id]` | customer | | `{ job: JobDetailView }` plus `bill`, `unsubmitted`, `usedThisPeriod`, per-set `indexSource`, `error`, `addendumNumber` |
| `PATCH /api/jobs/[id]` | customer | `{ name?, location?, bidDueAt?, rush? }` | `{ job }`. Rush only affects sheets not yet submitted. |
| `POST /api/uploads/sign` | customer | `{ jobId, fileName, kind: "plan" \| "pagetext" \| "render", sheetId? }` | `{ bucket, path, signedUrl, token }`. The browser PUTs the bytes to `signedUrl` (or `uploadToSignedUrl(path, token, file)`). Paths: `plans/{ws}/{job}/sets/...pdf`, `plans/{ws}/{job}/text/...json`, `renders/{ws}/{job}/{sheetId or misc}/...png`. |
| `POST /api/jobs/[id]/sets` | customer | `{ kind: "base" \| "addendum", path, fileName, pages, pagesText? , pagesTextPath? }` | 201 `{ set, sheets: SheetView[], job, indexSource, narrativeSource, warnings }`. See "Plan sets" below. |
| `PATCH /api/sheets/[id]` | customer | `{ tradeRelevant }` | `{ sheet }`. Only before submit, else 409 `already_submitted`. |
| `POST /api/sheets/[id]/render` | customer | `{ imagePath, thumbPath? }` (or `{ path }`) | `{ sheet }` with signed `imageUrl` and `thumbUrl` |
| `POST /api/sheets/[id]/change` | customer | `{ boxes, ratio, width, height, visiblyChanged, oldCropPath?, newCropPath? }` | `{ sheet, summarySource: "ai" \| "fallback" }`. Revised sheets only (409 `not_revised`). |
| `POST /api/jobs/[id]/submit` | customer | `{ rush? }` | `{ job, queuedSheets, estimateCents, dueAt, clockNow, credit }`. See "Submit" below. |
| `POST /api/jobs/[id]/expire` | demo console | | `{ job, expiredSheets, dueAt, clockNow }`. Moves the due time of this job's sheets still at the desk to clock now minus 1 minute. 409 `nothing_at_desk`. |
| `GET /api/desk/queue` | estimator desk | `?scope=mine\|all` | `{ sheets: DeskSheetView[], recent: DeskSheetView[], scope }`. `mine` (default with a session) shows only the visitor's workspace, so two visitors never see each other's sheets. |
| `GET /api/sheets/[id]` | estimator desk | | `{ sheet, assist, scaleText, page: { width, height } \| null, setFileUrl, pageIndex, previous }`. `previous` is the version a revised sheet replaced. |
| `POST /api/sheets/[id]/start` | estimator desk | | `{ sheet }`. queued -> in_progress, idempotent. |
| `POST /api/sheets/[id]/deliver` | estimator desk | `{ quantities: QuantityInput[] }` | `{ delivery, sheet, job: { id, status } }`. The billable moment, see below. |

Stripe-owned routes (`/api/quote/*`, `/api/checkout/*`, `/api/portal`, `/api/billing`, `/api/billing/budget`, `/api/billing/sync`, `/api/demo/*`, `/api/stripe/webhook`) are listed in `docs/stripe.md` section 4.

Views carry a few fields beyond `src/lib/types.ts` (typed in `src/lib/db/views.ts`): SheetView adds `rush`, `submittedAt`, `supersedesSheetId`, `revisionDate`, `addendumNumber`; bill lines add `status` (`billed` / `pending` / `credit` / `free`), `quote` and `addendum`.

## Plan sets (`src/lib/db/sets.ts`)
- The browser reads the PDF with pdf.js and sends the text layer. Small sets: `pagesText` inline. Large sets: upload the JSON with `/api/uploads/sign` kind `pagetext` and send `pagesTextPath` (Vercel caps request bodies at 4.5 MB; the UI switches above 3 MB). One of the two is required (400 `invalid`).
- `path` is the PDF's storage path in `plans`, which must sit under `{workspaceId}/{jobId}/` (else 403 `foreign_path`), or `sample:maine-3843/<file>.pdf` for the public sample (served from `/samples/...`).
- Page text is stored compactly on each sheet row (`sheets.page_text`, read later by AI assist): coordinates rounded to 0.1 pt, blank strings dropped, at most 40,000 items a page, one PageText per PDF page. The 59-sheet Maine 3809 set is about 1.1 MB in total. Sheet rows are inserted in batches of at most 100 rows or about 2 MB.
- Sheet index: AI (`aiSheetIndex`, 60 s timeout). If it fails: the Engine's title block heuristics, then a regex reader. `indexSource` (`ai`, `cache`, `fallback`) says which one ran; `warnings` tells the customer to check the index when the AI was not used.
- AI cache: AI answers (index entries, addendum reading) are kept in `ai_cache`, keyed by a SHA-256 of the compacted text layer, the set kind and `AI_CACHE_VERSION` (in `src/lib/db/sets.ts`). The table belongs to no workspace, so a demo reset or a deleted workspace does not lose it: every visitor who uploads the same PDF (the Maine sample) gets the same index at once, without waiting for the AI or getting a different relevance call. Fallback answers are never cached. After changing the AI prompts, bump `AI_CACHE_VERSION` (or `delete from ai_cache`).
- Addendum narrative: AI (`aiAddendumParse`, 40 s) else the Engine's heuristics merged with the regex reader. From a fallback reader only text that names the sheet counts as the architect's quote.
- Base set: one row per page. Trade-relevant drawing sheets are `queued` (not yet at the desk: `due_at` is null), the rest `excluded`. A base set can be replaced until something is submitted or an addendum exists (then 409 `base_locked`).
- Addendum: a sheet number seen before becomes `revised`: it supersedes the latest earlier version, keeps that version's relevance, gets a new revision (title block revision if new, else the addendum number) and the architect's quote. A new sheet number becomes `added` (billed as a first takeoff if relevant). Narrative, spec and duplicate pages become `narrative`/`excluded`. A specs-only addendum creates no billable rows.
- A failed registration marks the set `failed`, removes its sheets and returns the error.

## Status machines

Sheet (`sheets.status`, rules in `src/lib/domain/jobs.ts`):

```
excluded  <-- customer toggle before submit -->  queued (due_at null = not submitted yet)
queued --submit--> queued (due_at set = at the desk)
queued --desk opens it (start)--> in_progress
queued | in_progress --Claude takeoff saved--> review  (AI takeoff ready, waiting for a person)
queued | in_progress | review --deliver (approve)--> delivered   (billed, on time)
queued | in_progress --deliver after due_at--> credited (billed, then the whole charge credited back)
revised queued | in_progress --change with no visible difference--> unchanged ($0, nothing to re-measure)
unchanged --change with a visible difference--> queued
```

Job (`jobs.status`, derived from its sheets after every change by `deriveJobStatus`):
`draft` (no plan set) -> `estimating` (sheets to submit, or nothing relevant) -> `queued` (at the desk, none started) -> `in_takeoff` (at the desk, some started or done) -> `delivered` (nothing left at the desk or to submit). An addendum with unsubmitted sheets moves a delivered job back to `estimating`; work at the desk wins over unsubmitted work.

Due time at submit (`computeDueAt`): rush = 24 h after submit; standard = 24 h before the bid is due, or the bid due time if that is already past, or 24 h if the bid is already due; no bid date = 72 h. Rush is locked per sheet at submit (`sheets.rush`), so changing the job's rush flag later never re-prices work already sent.

## Automatic takeoff (`src/lib/db/auto-takeoff.ts`, `src/lib/takeoff/auto.ts`)
- Trigger: a submitted, trade-relevant sheet with a stored render and no live run. Submit, render registration, `GET /api/jobs/[id]`, `GET /api/desk/queue` and `GET /api/sheets/[id]` all look for such sheets, so a render that arrives late or a run that was cut off is picked up by the next poll. These routes export `maxDuration = 300`.
- Guard: `claimTakeoff` is one conditional update (`ai_status` null, or `running` older than 6 minutes, to `running`). One sheet row is one revision, so a revision runs once. The run itself is scheduled with Next `after()` and the request returns at once.
- Run: text-layer facts (`extractTakeoffFacts`) plus the stored PNG go to Claude Sonnet 5.5 (`claudeAutoTakeoff`, structured output: partitions with linear feet, counts and areas, wall height). `buildAutoLines` turns them into quantity lines and derives board SF, boards, studs, track and wall paint (primer, finish) with the drywall calculator. Wall height comes from the sheet, else a stated 10 ft default.
- Save: the sheet's quantities are replaced (`source` "ai", `meta.by` "claude", basis, confidence, partition inputs), the sheet moves to `review`, `ai_status` `done`, `ai_summary` holds the wall height, notes and timing. Nothing is billed.
- Failure: `ai_status` `failed` and `ai_error`; the sheet stays `queued` for a manual takeoff. `POST /api/sheets/[id]/takeoff` runs it again (also from `done`, replacing Claude's lines).
- Review: the desk loads Claude's lines into the working copy, the reviewer corrects them (derived lines follow corrected lengths and wall height) and clicks Approve and deliver, which is the unchanged delivery below. A changed Claude line is delivered with `source` "estimator", `meta.edited` true and `meta.original` holding Claude's value. The customer sees quantities only after delivery.

## Submit and the prepaid credit check (`submitJob` in `src/lib/db/jobs.ts`)
- Needs a Stripe customer (409 `billing_not_set_up`) and an accepted rate card (409 `quote_not_accepted`), a plan set (409 `no_plan_set`) and unsubmitted relevant sheets (409 `nothing_to_submit`).
- Estimate = for each sheet in job order: revised $3, else the graduated takeoff price given the takeoffs already used this period plus those already at the desk; plus $2 per sheet when rush.
- Prepaid tier: `have = stripeAvailableCreditCents - (price of sheets already at the desk)`. The Stripe function already subtracts this period's delivered usage from the credit balance, so the core API does not subtract it again. If the estimate is larger: 402 `insufficient_credits` with `needCents`, `haveCents`, `availableCents` (credit grants before this month's usage), `unbilledCents` (used this month, not invoiced) and `atDeskCents`. Stripe unreachable: 503 `credits_unavailable` (we never queue work we cannot check).
- Trusted tier: no check here; the Stripe billing threshold caps spend.
- On success every unsubmitted relevant sheet gets `due_at`, `submitted_at` and `rush`, and the job's `estimate_cents` is stored.

## Delivery: the billable moment (`src/lib/db/deliver.ts`)
Order of work, so a retry can never bill a sheet twice and a failure never loses a charge:
1. Ledger row in `usage_events` with identifier `job:{jobId}:sheet:{sheetNumber or P{set}-{page}}:rev:{revision}:{meter}` (max 100 chars). The identifier is unique in the table, so the insert is the lock. The unit price is fixed here (graduated tier from this period's ledger count). Rush sheets get a second row on `rush_sheets` at $2.
2. Quantities replace any earlier ones (first delivery only).
3. Stripe meter event with the same identifier (Stripe also dedupes on it). A failure is stored on the row (`stripe_status = failed`, `error`) and the sheet is still delivered; calling deliver again re-sends only what failed.
4. Sheet `delivered` with `delivered_at` (clock time), `late`, `billed_meter`, `price_cents`.
5. Late (clock time after `due_at`): one `credits` row per ledger row (meter price and rush), unique on (sheet, meter) for kind `late`, then `stripeGrantLateCredit` (promotional grant scoped to that meter's price while the month is open, or a credit note once it is invoiced). The sheet becomes `credited`. A Stripe failure stays on the credits row and is retried on the next deliver call.
6. Job status refreshed.

Idempotency: a second deliver of a delivered sheet returns the same result with `alreadyDelivered: true` and sends nothing new. Parallel delivers of one sheet: one wins; the others get 409 `delivery_in_progress` for 20 seconds, then the same result. Two pages with the same sheet number and revision in one job bill once (`billed: false`, `duplicateOf`). Errors: 400 `no_quantities`, 409 `not_billable`, `unchanged`, `not_submitted`.

## Bill lines (`buildBillLines` in `src/lib/domain/bill.ts`, pure)
Every line traces to job, sheets, revision and reason. `status` says what kind of line it is; `cents` sums to `bill.totalCents`.
1. `billed` first takeoffs, grouped by unit price: "Sheets taken off: 3 x $6.00".
2. `pending` first takeoffs not yet delivered, at the tier price they will land in, with the note "Estimate. Each sheet is billed only when we deliver it."
3. Revised sheets, one line each: "AE101 rev 1, replaced in Addendum 1: re-takeoff", $3, `billed` or `pending`, note `Architect: "..."` with the architect's words (or a note that the narrative does not list the sheet).
4. Rush: one `billed` line and one `pending` line, $2 per sheet.
5. Late credits, one line per sheet, negative: "Late credit: AE501 delivered 2 h 11 min late". The note says when Stripe has not confirmed the credit yet.
6. `free` $0 lines so the customer sees what was not billed and why: replaced sheets with no visible change, replaced or added sheets outside the trade, a second page of an already billed sheet, "Addendum 3: specifications only" (with the addendum's own summary), and one line for all base sheets with no drywall or paint work.

## Tests
- `npx tsx --conditions=react-server scripts/data-test-flow.ts`: the whole flow against the real database with fake Stripe and AI (success and failure paths, Stripe down then retried, AI down).
- `npx tsx --conditions=react-server scripts/data-test-http.ts [baseUrl] [--keep]`: the demo flow over HTTP against the dev server with real Stripe sandbox calls. Cleans up the workspace, uploads and the Stripe test clock unless `--keep`. After a killed run: `... scripts/data-test-http.ts --cleanup <workspaceId>`. It pins AD101, AE101 and AE501 as relevant through the customer override, because the AI's relevance call on AE501 varies.
- `npx tsx scripts/data-pagetext.ts <pdf> [out.json]`: page text the way the browser builds it, with sizes.

## Schema
Migrations in `supabase/migrations` (applied to project `aiaxhyqvmjmgxqjbjxrl`): `001_core` tables, `002_sheet_page_text` (page text, last seen, demo flag), `003_core_api` (sheet rush and submit time, unique (set, page), text hash cache, ledger job and price, late credit meter and Stripe status with a unique (sheet, meter) for late credits, workspace Stripe setup error). `004_ai_cache` (AI answers by text hash, outside any workspace; RLS on, no policies). `005_auto_takeoff` (status `review`, `ai_status`, `ai_started_at`, `ai_finished_at`, `ai_error`, `ai_model`, `ai_attempts`, `ai_summary`).
