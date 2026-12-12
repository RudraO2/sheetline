# Sheetline

**Drywall takeoffs by Claude, checked by people, billed only for sheets that changed.**

Claude Sonnet 5.5 does the takeoff; an estimator in India proofreads every sheet before you are billed.

Live demo: **https://sheetline-app.vercel.app** (Stripe sandbox, test cards only).

Built for the Stripe x The Product Folks "Make it Count" buildathon, Usage-Based track.

## The problem

Drywall and paint subcontractors bid on many jobs and win few. Every bid needs a quantity takeoff: linear feet of wall by partition type, square feet of board, door counts, gallons of paint. Many subs buy takeoffs from outside estimators, including teams in India, and pay per project.

Then the architect issues an addendum, often days before bid day. The sub pays again to re-check the whole set, even when only two or three sheets were replaced. Spec-only addenda still get billed. A takeoff that arrives after the bid deadline is worthless, and the sub pays for it anyway.

## What Sheetline does

- **Reads the plan set.** The browser reads every sheet's number, title and revision from the title block. Rules and Gemini decide which sheets matter for drywall and paint. Structural, MEP, civil and cover sheets cost $0.
- **Claude Sonnet 5.5 does the takeoff, automatically.** When a job is submitted (or a sheet's drawing arrives after submit, including replaced and added sheets from addenda), the server runs Claude Sonnet 5.5 on the sheet image plus facts read from the PDF text layer (door schedule, tags, wall types, notes). It counts doors, frames and rooms, measures linear feet of each partition type and square feet, and the drywall and paint calculator turns those into boards, studs, track and paint gallons, using the wall height on the sheet or a stated 10 ft default. Each line says how it was counted or measured. It runs in the background, once per sheet revision.
- **An estimator in India proofreads every sheet.** The sheet lands at the estimator desk as **Ready for review** with Claude's quantities already in the table, next to the drawing and the desk's length, area and count tools (using the sheet's own scale). The reviewer checks each line, fixes what is wrong and clicks **Approve and deliver**. Lines show whether Claude produced them or the reviewer edited them, and an edited line keeps Claude's original number. If Claude fails on a sheet, the error is shown, the desk can retry, and the sheet can still be taken off by hand.
- **Approval is the billable moment.** Only when a person approves and delivers a sheet is one Stripe meter event sent. Its identifier is built from job, sheet, revision and meter, so a retry can never bill a sheet twice.
- **The customer watches it happen.** The job page shows each sheet move from Claude working to Ready for review to Delivered, with turnaround from real timestamps, and delivered quantities marked "Taken off by Claude Sonnet 5.5, approved by our estimating desk".
- **Addenda bill only replaced sheets.** Sheetline reads the addendum letter, quotes the architect's own words ("Sheet AE101 ... DELETE and REPLACE"), diffs old and new drawings pixel by pixel, and outlines what moved. The bill is the replaced, trade-relevant sheets at $3 each. A spec-only addendum is $0.
- **Late is free.** A sheet delivered after its promised time is credited back automatically.

Tested on public bid documents from the State of Maine Bureau of General Services (project 3843): sheet numbers, titles, revisions and trade relevance 11/11 correct, all three addenda read correctly, and 5/5 architect quotes word for word. Claude's takeoff was tested on 10 sheets of Maine BGS project 3809 (a college health science center renovation): walls measured on 7 of 10, every sheet answered in 10-39 s, all 10 ready for review 37 s after submit on the live site.

## Pricing

| What | Stripe meter | Price |
|---|---|---|
| First takeoff of a relevant sheet | `sheets_taken_off` | $6 (sheets 1-100 a month), $5 (101-300), $4 (301+), graduated |
| Re-takeoff of a sheet the architect replaced | `sheets_revised` | $3 |
| Rush, 24-hour turnaround | `rush_sheets` | +$2 per sheet |
| Not your trade, spec-only addendum, late delivery | not metered or credited | $0 |

50-sheet pack: $250 of prepaid sheet credits. Trial: 10 sheets free, once per card.

## Trust sets credit

- New customers are **Prepaid**. A job only queues if its estimate fits their prepaid sheet credits.
- The free trial is granted once per **card fingerprint**, so one card cannot farm trials across accounts.
- After a month paid with real money, the customer becomes **Trusted**: billed after delivery, with a Stripe **billing threshold** as a spending cap ($1,000, then $2,500 after 3 paid invoices).
- Customers set a monthly sheet budget, which creates a Stripe **usage alert** (Stripe alerts do not fire for test-clock customers, so the sandbox demo also checks the budget in the app).

## Stripe products used

- **Quotes**: the rate card is a Stripe Quote with the three metered prices. Accepting it creates the subscription.
- **Billing Meters + metered prices**: three meters, one graduated tiered price.
- **Subscriptions** with **billing thresholds** as the trusted-tier cap.
- **Credit grants**: promotional (trial, late-delivery credits) and paid (sheet packs), scoped to the metered prices; credit balance summary shown in the app.
- **Checkout**: setup mode to save a card, payment mode for packs, billing address collected (non-India customers, export rules).
- **Invoices**: invoice preview ("bill so far"), monthly invoices with credits applied, hosted invoice pages.
- **Credit notes**: late credits after a month is already invoiced.
- **Usage alerts** (`billing.alert.triggered`), **customer portal**, **test clocks** (the demo console closes a month in seconds).
- **Webhooks**: quote, checkout, subscription, invoice, credit grant, credit note, alert and test clock events, verified with the signing secret and applied idempotently. The app also pulls state from Stripe after every user action, so it stays correct if a webhook is slow.

## Try it (about five minutes)

1. Open https://sheetline-app.vercel.app and click **Try it as Lone Star Drywall**. You get a fresh Stripe sandbox customer on its own test clock.
2. Accept the rate card, then save a card in Stripe Checkout: `4242 4242 4242 4242`, any future date, any CVC, a US address.
3. **New job** → **Use the sample set: Maine BGS 3809 health science center** (8 sheets: floor plans, ceiling plan, stair and shaft details, finish plans; $48, which the 10-sheet trial covers together with Addendum 4) → see the sheet index and estimate → submit.
4. Open the **Estimator desk**. The sheets show **Claude working**, then **Ready for review**. Open one, check or edit a line against the drawing, click **Approve and deliver**. A meter event lands in Stripe.
   On the ground floor plan A1.0, Claude measured about 400 LF of new partitions in three wall types, counted 11 doors and 11 rooms, and the desk software derived boards, studs, track and paint from those lengths (`docs/engine.md`).
5. On the job page, add **Addendum 3** ($0: specs only, bid date moved), then **Addendum 4** ($12: A4.2, AI0.1, AI1.0 and AI1.2 reissued, all visibly changed) and submit it: Claude takes off the replaced sheets automatically and they return to the desk for review. The smaller Maine BGS 3843 sample (6 sheets, 3 addenda) is still on the New job page.
6. **Billing** shows usage, credits and the bill so far. **Demo console** → **Close the month**: the invoice finalizes with credits applied and is paid. To see Prepaid turn into Trusted, buy the 50-sheet pack before closing the month.

## How it is built

- Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, deployed on Vercel (Mumbai region).
- Supabase Postgres and Storage (server-only access, row level security on, no public policies).
- Stripe Node SDK, API version `2026-11-18.endive`, sandbox.
- PDF reading, rendering and diffing run in the browser with pdf.js. Claude Sonnet 5.5 (adaptive thinking, structured output) does the takeoff on the drawing image on the server, in the background after the response (Next.js `after()`), guarded so each sheet revision runs once; Gemini reads title blocks, addendum letters and drawing changes. Every AI step falls back to something that still works: if the takeoff fails, the sheet stays reviewable and the desk takes it off by hand or retries.

Code map: `src/lib/stripe` (billing, sync, webhooks), `src/lib/db` and `src/lib/domain` (jobs, sheets, delivery, bill lines), `src/lib/pdf` and `src/lib/ai` (drawing engine), `src/lib/takeoff` (scales and drywall math), `src/app` (pages and API routes). Details: `docs/SPEC.md`, `docs/stripe.md`, `docs/engine.md`.

## Run locally

```bash
npm install
cp .env.example .env.local   # fill in your own keys
npx tsx scripts/stripe-setup.ts   # creates meters, prices and the portal config in your Stripe sandbox
npm run dev
```

Env vars: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SESSION_SECRET`, `APP_URL`. Database schema: `supabase/migrations/`.

Sample drawings: State of Maine Bureau of General Services public bid documents (https://www.maine.gov/dafs/bgs/node/42).
