# Sheetline: build spec (source of truth for everyone working on this repo)

## The product in one line
Drywall and paint takeoffs for subcontractors outside India: Claude Sonnet 5.5 does the takeoff; an estimator in India proofreads every sheet before you are billed. Billed per drawing sheet. When the architect issues an addendum, the bill covers only the sheets the architect replaced, and the customer can check every billed line against their own PDFs.

Pitch line: "Drywall takeoffs by Claude, checked by people, billed only for sheets that changed."

## Who uses it
1. **Subcontractor (customer, outside India).** Demo persona: "Lone Star Drywall", Austin, Texas, bids 10-20 jobs a month. Uses `/app`.
2. **Estimator desk (our reviewers in India).** Uses `/desk`, a review queue: Ready for review first, then Claude working, then the rest. Opens a sheet with Claude's quantities already in the table, checks each line against the drawing, corrects it with the measure, area and count tools, and clicks **Approve and deliver**. Approval by a person is the billable moment. Sheets where Claude failed are taken off by hand or retried.
3. **Demo console.** `/demo`. Moves the Stripe test clock to month end, shows the webhook feed, resets the sandbox. Clearly labelled as a sandbox tool.
4. **Visitors and judges.** `/` explains the product and pricing, with one button: "Try it as Lone Star Drywall".

## Rules that never bend
- Customers are outside India. Collect name, email and a full non-India billing address before any payment (Indian export rule). Currency USD.
- Cards only, through Stripe-hosted Checkout (3DS must be able to run in the browser). No UPI, no wallets, no Link, no Radar rules, no Stripe Tax, no Billing v2.
- Prepaid credits are "prepaid sheet credits for our own takeoff service". Never call them a wallet, balance or stored value.
- Secrets only in env vars. Never log or render a secret. `.env*` is gitignored.
- Plain English in the UI. Concrete numbers. No buzzwords, no "AI-powered" fluff, no emoji.
- Every billed line must trace to: job, sheet number, revision, and the reason (taken off / revised / rush). The architect's own addendum text is quoted next to revised-sheet lines.

## Pricing (USD)
| What | Meter (event_name) | Price |
|---|---|---|
| First takeoff of a trade-relevant sheet | `sheets_taken_off` (sum) | graduated: sheets 1-100 in the month $6.00, 101-300 $5.00, 301+ $4.00 |
| Re-takeoff of a sheet the architect replaced in an addendum | `sheets_revised` (sum) | $3.00 |
| Rush (24-hour) surcharge, per sheet | `rush_sheets` (sum) | $2.00 |
| Sheets not relevant to drywall/paint (structural, MEP, civil, site, spec pages, cover) | not metered | $0 |
| Addendum that changes specs only (no replaced sheets) | not metered | $0 |
| Sheet delivered after the promised time | metered, then credited back automatically | net $0 |

Sheet pack (prepaid): 50 sheets for $250 (one-time price, bought through Checkout), becomes a **paid credit grant** of $250 that applies to the metered prices.
Trial: first 10 sheets free = **promotional credit grant** of $60, only once per card fingerprint (abuse control: one card cannot farm trials across many accounts).

## Trust sets credit (risk model, for the Stripe judge)
- New customer = **Prepaid tier**. They need sheet credits (trial or pack) to queue work. The app blocks a new job if its estimate is larger than credits remaining, and offers a pack.
- After the first paid invoice, the customer becomes **Trusted (post-paid)**: work is billed after delivery, with a **billing threshold** (`billing_thresholds.amount_gte`) as a spending cap. Cap starts at $1,000 and rises to $2,500 after 3 paid invoices. A threshold invoice is charged immediately when the cap is hit.
- Budget alert: the customer sets a monthly sheet budget. We create a Stripe usage alert (`billing.alert.triggered`) and also check it in-app (Stripe alerts do not fire for test-clock customers, see docs/stripe.md).
- Late delivery: if a sheet is delivered after its due time, its charge comes back automatically: promotional credit grant scoped to that price in the current month, or a line-level credit note if that month is already invoiced.
- Every meter event has an idempotency identifier `job:{jobId}:sheet:{sheetNumber}:rev:{revision}:{meter}`, and we also keep our own unique ledger, so a retry can never bill a sheet twice.

## The demo flow (what must work end to end on the deployed link)
1. Landing `/` → "Try it as Lone Star Drywall" → `/start` creates a workspace: Stripe customer (US address) on a fresh **test clock**, plus a **Quote** with the three metered prices (the rate card).
2. `/app/onboarding`: customer reviews the rate card (quote PDF link + table), clicks Accept → server accepts the quote → subscription exists → `quote.accepted` webhook flips the workspace to active.
3. Customer saves a card through Checkout (setup mode) or buys a 50-sheet pack (payment mode). Webhook `checkout.session.completed` → default payment method set; trial grant if the card fingerprint is new; pack grant if a pack was bought.
4. `/app/jobs/new`: upload a plan set PDF (or "Use the sample set: Maine BGS 3809 health science center", 8 sheets; the smaller Maine BGS 3843 wellness center sample is a second option). Browser renders pages and reads the text layer; AI builds the **sheet index** (sheet number, title, revision, date, discipline) and marks which sheets matter for drywall/paint. Instant estimate: billable sheets x price, rush option, bid due date. Submit.
5. Automatic takeoff: right after submit, Claude Sonnet 5.5 takes off every queued sheet in the background (see "Automatic takeoff" below). The customer's job page shows each sheet as Claude working, then Ready for review. `/desk`: the estimator opens a Ready for review sheet, sees Claude's quantities (each with its basis) next to the rendered drawing, edits a line or measures with the tools (scale read from the sheet), and clicks **Approve and deliver**. That sends the meter event. The customer sees the quantities marked "Taken off by Claude Sonnet 5.5, approved by our estimating desk", with edited lines flagged and the turnaround taken from timestamps.
6. Customer uploads **Addendum 1**. AI reads the addendum narrative and lists the sheets the architect replaced (quoting the architect's words). Browser diffs old vs new sheet images and draws the changed regions. Bill preview: only replaced, trade-relevant sheets x $3. Once submitted, the replaced sheets get their own automatic takeoff and go back to the desk for review. Addendum 3 (specs only) shows $0.
7. One sheet is delivered late (demo console can mark a job's due time as passed). Credit appears automatically with the reason.
8. `/app/billing`: usage this month by meter, credits remaining (credit balance summary), invoice preview (bill so far), invoices, budget alert, trust tier and cap.
9. `/demo`: "Close the month" advances the test clock past the period end → Stripe finalizes the invoice with credits applied → charges the saved card → `invoice.paid` webhook → app shows the month as Paid, with the hosted invoice link. Webhook feed shows each event arriving.

## Automatic takeoff
- **Trigger.** A sheet is taken off when it is submitted (has `due_at`), trade-relevant, still pending, and its PNG render exists. Submit triggers it for every such sheet; registering a render after submit triggers it for that sheet. Revised and added sheets from addenda follow the same path when their addendum is submitted.
- **Background.** The route answers right away and the takeoff runs after the response with Next.js `after()` (from `next/server`), within the route's `maxDuration`. Several sheets run in parallel.
- **Once per sheet revision.** Each revision is its own sheet row. The run claims the row first (`sheets.ai_status` goes from empty to `running` in one conditional update); a second trigger finds it claimed and does nothing. A run that never finished (process stopped) can be claimed again after a few minutes.
- **What Claude does.** Claude Sonnet 5.5 gets the sheet image plus facts from the PDF text layer (door schedule, door tags, wall type legend, rooms, notes). It returns counts (doors, frames, rooms), linear feet per partition type and square feet, each with a plain basis and a confidence. The drywall and paint calculator (`src/lib/takeoff/drywall.ts`) then derives boards, studs, track and paint gallons, using the wall height read from the sheet or a stated 10 ft default, written in the line's basis.
- **Saved as.** `quantities` rows with `source: "ai"` and `meta.by: "claude"` (plus basis, confidence, model). The sheet moves to status `review` (Claude's takeoff is ready, waiting for a person).
- **Review.** The desk edits lines in place. An edited line is saved as `source: "estimator"` with `meta.original` holding Claude's value; new lines are `estimator`; Claude lines left alone stay `ai`. **Approve and deliver** calls the unchanged deliver path (ledger row, meter event, idempotency, late credit).
- **Failure.** The error is stored in `sheets.ai_error` (`ai_status: "failed"`); the sheet stays at the desk and can be taken off by hand, or retried with `POST /api/sheets/[id]/takeoff`.

## Tech
- Next.js 16 (App Router, `src/`), React 19, TypeScript strict, Tailwind CSS 4. Read `node_modules/next/dist/docs/` before using a Next API you are unsure about (Next 16 has breaking changes).
- Supabase Postgres (project ref `aiaxhyqvmjmgxqjbjxrl`, region ap-south-1) accessed **only on the server** with the service role key via `src/lib/db/client.ts`. RLS enabled with no policies (deny by default for anon). Storage buckets `plans` (PDFs) and `renders` (PNG renders and crops), private, served via signed URLs.
- Stripe Node SDK (`stripe` v23). Account API version `2026-11-18.endive`. Sandbox only.
- AI: Google Gemini via `@google/genai`, server-side only, key `GEMINI_API_KEY`. Default model `gemini-3.5-flash`, fallback `gemini-3.5-flash-lite` on 429/503. Structured JSON output with schemas. Cache AI results in the DB so the demo never waits twice. Takeoff: Anthropic Claude Sonnet 5.5 (`claude-sonnet-5-5`) via `@anthropic-ai/sdk`, server-side only, key `ANTHROPIC_API_KEY` (`src/lib/ai/claude.ts`).
- PDF: `pdfjs-dist` in the **browser** for rendering and text extraction (large sheets, no serverless limits). Node scripts can use `pdfjs-dist/legacy` + `@napi-rs/canvas` for tests and fixtures.
- Session: signed cookie `sl_session` (jose, HS256, `SESSION_SECRET`) holding `workspaceId`. No passwords in the demo. One workspace per visitor.
- Deploy: Vercel, region `bom1` (Mumbai, next to the database). Webhook endpoint `/api/stripe/webhook` (raw body, signature verified with `STRIPE_WEBHOOK_SECRET`).

Env vars (in `.env.local`, never committed): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SESSION_SECRET`, `APP_URL`.

## Folder ownership (parallel work: only edit what you own; read anything)
| Owner | Paths |
|---|---|
| Stripe | `src/lib/stripe/**`, `src/app/api/stripe/**`, `src/app/api/checkout/**`, `src/app/api/quote/**`, `src/app/api/billing/**`, `src/app/api/demo/**`, `src/app/api/portal/**`, `scripts/stripe-*.ts`, `docs/stripe.md` |
| Engine (PDF + AI) | `src/lib/pdf/**`, `src/lib/ai/**`, `src/lib/takeoff/**`, `src/app/api/ai/**`, `scripts/pdf-*.ts`, `scripts/ai-*.ts`, `src/fixtures/**`, `docs/engine.md` |
| Data + core API | `supabase/**`, `src/lib/db/**`, `src/lib/session.ts`, `src/lib/domain/**`, `src/app/api/workspace/**`, `src/app/api/jobs/**`, `src/app/api/sheets/**`, `src/app/api/uploads/**`, `src/app/start/**`, `docs/data.md` |
| UI | `src/app/page.tsx`, `src/app/layout.tsx`, `src/app/globals.css`, `src/app/(marketing)/**`, `src/app/app/**`, `src/app/desk/**`, `src/app/demo/**` (pages only), `src/components/**`, `src/lib/client/**` (fetch helpers), `public/` images |
| Lead (integration) | `docs/SPEC.md`, `src/lib/contracts.ts`, `src/lib/types.ts`, `package.json`, configs |

Need a new npm package? Do not run `npm install` yourself (parallel installs corrupt node_modules). Append the package name and reason to `docs/deps-requested.md`; the lead installs it. Already installed: next, react, stripe, @supabase/supabase-js, @google/genai, pdfjs-dist, zod, jose, clsx, tailwind-merge, lucide-react, date-fns; dev: tsx, dotenv, pixelmatch, pngjs, @napi-rs/canvas.

Need to change something you do not own (a contract, a shared type)? Write the request in `docs/requests.md` and work around it meanwhile.

Git: do not commit. The lead commits. Never add co-author or AI trailers anywhere.

## Contracts
Shared types: `src/lib/types.ts`. Cross-owner function signatures: `src/lib/contracts.ts`. HTTP API shapes are listed below; route handlers return JSON `{ ok: true, ...data }` or `{ ok: false, error: string }` with a proper status code.

| Route | Method | Owner | Body → Response |
|---|---|---|---|
| `/start` | GET | Data | creates workspace (calls `stripeCreateCustomerWithClockAndQuote`), sets cookie, redirects to `/app/onboarding` |
| `/api/workspace` | GET | Data | → `{ workspace: WorkspaceView }` |
| `/api/workspace` | PATCH | Data | `{ companyName?, contactName?, email?, address? }` → `{ workspace }` (also updates Stripe customer) |
| `/api/quote/accept` | POST | Stripe | → `{ subscriptionId }` |
| `/api/checkout/setup` | POST | Stripe | → `{ url }` |
| `/api/checkout/pack` | POST | Stripe | `{ packs?: number }` → `{ url }` |
| `/api/portal` | POST | Stripe | → `{ url }` |
| `/api/stripe/webhook` | POST | Stripe | Stripe events; writes `stripe_events`, updates workspace/invoices/credits |
| `/api/billing` | GET | Stripe | → `BillingView` |
| `/api/billing/budget` | POST | Stripe | `{ sheets: number }` → `{ alertId }` |
| `/api/demo/clock` | GET/POST | Stripe | GET → clock status; POST `{ action: "close_month" }` → advances clock |
| `/api/demo/reset` | POST | Stripe | resets the visitor's workspace to a fresh customer + clock |
| `/api/jobs` | GET/POST | Data | POST `{ name, location?, bidDueAt, rush }` → `{ job }`; GET → `{ jobs: JobView[] }` |
| `/api/jobs/[id]` | GET | Data | → `{ job: JobDetailView }` |
| `/api/uploads/sign` | POST | Data | `{ jobId, fileName, kind }` → `{ path, signedUrl, token }` (Supabase signed upload) |
| `/api/jobs/[id]/sets` | POST | Data | `{ kind: "base"|"addendum", path, fileName, pages, pagesText: PageText[] }` → `{ set, sheets }` (runs AI index / addendum parse through Engine contracts) |
| `/api/sheets/[id]/render` | POST | Data | `{ path }` registers the uploaded PNG render of a sheet |
| `/api/sheets/[id]/change` | POST | Data | `{ boxes, ratio, cropPaths? }` → stores diff, asks Engine for change summary |
| `/api/ai/assist` | POST | Engine | `{ sheetId }` → `{ suggestions: TakeoffSuggestion[] }` (reads `sheets.page_text`, caches in `sheets.assist`) |
| `/api/jobs/[id]/submit` | POST | Data | → queues trade-relevant sheets; prepaid tier: 402 `{ error, needCents }` if estimate > credits available |
| `/api/jobs/[id]/expire` | POST | Data | demo only: moves this job's sheet due times into the past so the next delivery is late |
| `/api/sheets/[id]/takeoff` | POST | Data | runs (or retries after a failure) Claude's automatic takeoff for one submitted sheet, in the background; idempotent while a run is going or done |
| `/api/sheets/[id]/deliver` | POST | Data | `{ quantities: QuantityInput[] }` → Approve and deliver: records usage via `stripeRecordUsage`, late → `stripeGrantLateCredit` |
| `/api/desk/queue` | GET | Data | → `{ sheets: DeskSheetView[] }` |
| `/api/ai/*` | POST | Engine | internal helpers if needed by the UI |

## Database (applied migration `001_core`, see `supabase/migrations/001_core.sql`)
Tables: `workspaces`, `jobs`, `plan_sets`, `sheets`, `quantities`, `usage_events`, `credits`, `invoices`, `stripe_events`. Sheet statuses: `excluded`, `queued`, `in_progress`, `review` (Claude's takeoff ready, waiting for review), `delivered`, `unchanged`, `credited`. All ids are uuid except Stripe ids. Read the SQL for columns. Migration `002_sheet_page_text` adds `sheets.page_text jsonb` (the PageText of that page, stored at set registration so AI assist can run later), `workspaces.last_seen_at`, `workspaces.demo`.

Shared server helpers already written: `src/lib/db/client.ts` (`db()`, `signedUrl()`), `src/lib/session.ts` (`currentWorkspaceId()`, `createSessionToken()`, `SESSION_COOKIE`, `sessionCookieOptions`), `src/lib/domain/pricing.ts` (prices and `formatUsd`).

## Demo data
`public/samples/maine-3843/` (State of Maine Bureau of General Services, project 3843, public bid documents from https://www.maine.gov/dafs/bgs/node/42): `drawings.pdf` (base set), `addendum-1.pdf` (replaces AE101, AE501), `addendum-2.pdf` (replaces AD101, AE101, AE501), `addendum-3.pdf` (specs only, bid date moved). `public/samples/maine-3809/` is the primary sample (SMCC Health Science Center Renovations, same source): `drawings.pdf` (8 of the 59 sheets: A1.0, A1.1, A1.2, A4.2, A8.0, AI0.1, AI1.0, AI1.2; base 8 x $6 plus Addendum 4 4 x $3 = $60, the trial), `addendum-3.pdf` (specs only, bid date moved), `addendum-4.pdf` (excerpt: narrative page, reissued A4.2, AI0.1, AI1.0, AI1.2, RFI responses). The full 59-sheet set and addenda 2-4 stay in `demo-data/maine-3809/` (not served).

## Quality bar
- Every screen works on a laptop at 1280-1920 px and stays usable on a phone.
- Loading, empty and error states everywhere. No dead buttons. No lorem ipsum.
- Numbers in the UI come from the DB or Stripe, never hard-coded.
- `npm run build` passes with no type errors. `npm run lint` clean.
