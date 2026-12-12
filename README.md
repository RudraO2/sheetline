# Sheetline

**Drywall takeoffs from India, billed only for sheets that changed.**

Live demo: **https://sheetline-app.vercel.app** (Stripe sandbox, test cards only).

Built for the Stripe x The Product Folks "Make it Count" buildathon, Usage-Based track.

## The problem

Drywall and paint subcontractors in the US bid on many jobs and win few. Every bid needs a quantity takeoff: linear feet of wall by partition type, square feet of board, door counts, gallons of paint. Many subs buy takeoffs from outside estimators, including teams in India, and pay per project.

Then the architect issues an addendum, often days before bid day. The sub pays again to re-check the whole set, even when only two or three sheets were replaced. Spec-only addenda still get billed. A takeoff that arrives after the bid deadline is worthless, and the sub pays for it anyway.

## What Sheetline does

- **Reads the plan set.** The browser reads every sheet's number, title and revision from the title block. Rules and Gemini decide which sheets matter for drywall and paint. Structural, MEP, civil and cover sheets cost $0.
- **Estimators in India do the takeoff.** The estimator desk has length, area and count tools that use the sheet's own scale and a drywall and paint calculator. Claude Sonnet 5.5 looks at the drawing image and counts doors, rooms, wall types and openings, cross-checked against facts read from the PDF text layer (door schedule, tags, notes). It flags where the two disagree and never invents lengths. A person checks every quantity.
- **Delivery is the billable moment.** When the estimator delivers a checked sheet, one Stripe meter event is sent. Its identifier is built from job, sheet, revision and meter, so a retry can never bill a sheet twice.
- **Addenda bill only replaced sheets.** Sheetline reads the addendum letter, quotes the architect's own words ("Sheet AE101 ... DELETE and REPLACE"), diffs old and new drawings pixel by pixel, and outlines what moved. The bill is the replaced, trade-relevant sheets at $3 each. A spec-only addendum is $0.
- **Late is free.** A sheet delivered after its promised time is credited back automatically.

Tested on public bid documents from the State of Maine Bureau of General Services (project 3843): sheet numbers, titles, revisions and trade relevance 11/11 correct, all three addenda read correctly, and 5/5 architect quotes word for word.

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
3. **New job** → use the Maine 3843 sample set → see the sheet index and estimate → submit.
4. **Estimator desk** → open a sheet → measure, use suggestions → **Deliver sheet**. A meter event lands in Stripe.
5. On the job page, add **Addendum 1** ($6: AE101 and AE501 replaced) and **Addendum 3** ($0: specs only).
6. **Billing** shows usage, credits and the bill so far. **Demo console** → **Close the month**: the invoice finalizes with credits applied and is paid. To see Prepaid turn into Trusted, buy the 50-sheet pack before closing the month.

## How it is built

- Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, deployed on Vercel (Mumbai region).
- Supabase Postgres and Storage (server-only access, row level security on, no public policies).
- Stripe Node SDK, API version `2026-11-18.endive`, sandbox.
- PDF reading, rendering and diffing run in the browser with pdf.js. Claude Sonnet 5.5 (adaptive thinking, structured output) counts takeoff items on the drawing image; Gemini reads title blocks, addendum letters and drawing changes. Every AI step falls back to deterministic rules, so the product keeps working when the model is slow or out of quota.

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
