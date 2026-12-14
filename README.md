<p align="center">
  <img src="docs/assets/banner.png" alt="Sheetline: drywall takeoffs, billed only for sheets that changed" width="100%">
</p>

<p align="center">
  <a href="https://sheetline-app.vercel.app"><b>Live demo</b></a> ·
  <a href="https://sheetline-app.vercel.app/start">Try it as Lone Star Drywall</a> ·
  <a href="https://sheetline-app.vercel.app/start?persona=uk">Try it as a UK contractor</a> ·
  <a href="https://sheetline-app.vercel.app/desk">Estimator desk</a>
</p>

<p align="center">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-16181d?logo=nextdotjs">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-16181d?logo=react">
  <img alt="Stripe Billing" src="https://img.shields.io/badge/Stripe-Meters%20%C2%B7%20Quotes%20%C2%B7%20Credit%20grants-2f55e4?logo=stripe&logoColor=white">
  <img alt="Claude Sonnet 5.5" src="https://img.shields.io/badge/Claude-Sonnet%205.5-16181d">
  <img alt="three.js" src="https://img.shields.io/badge/three.js-r187-16181d?logo=threedotjs">
</p>

# Sheetline

**Drywall and paint takeoffs by Claude, checked by people, billed per drawing sheet on Stripe.**

Claude Sonnet 5.5 takes off every sheet. An estimator in India proofreads it and clicks **Approve and deliver**, which is the moment the customer is billed. When the architect issues an addendum, you pay only for the sheets they replaced. A spec-only addendum is $0, and so is a sheet we deliver late.

Built for the Stripe x The Product Folks "Make it Count" buildathon, Usage-Based track. Everything runs on a Stripe sandbox: use test cards only.

---

## One sheet, from upload to invoice

The landing page follows one real drawing, sheet **A1.0** of Maine BGS project 3809 (a college health science center renovation), through the whole product. Scroll drives a low-poly 3D scene: the walls Claude measured rise out of the drawing, the reviewer's edit lights up, the approval sends one meter event, and the addendum restacks the set. Every number in it comes from the takeoff that was actually delivered on the live site on 12 Dec 2026.

| | |
|---|---|
| <img src="docs/assets/hero.jpeg" alt="The opening: the sheet on a dark table with the new partitions standing in paper white"> | <img src="docs/assets/step-read.jpeg" alt="Step 1: the camera moves to the title block, which is framed in blue"> |
| **Start.** The plan set on the table. | **01 Read.** Number, title and revision come from the title block. |
| <img src="docs/assets/step-takeoff.jpeg" alt="Step 2: blue walls rise out of the plan while the quantities count up"> | <img src="docs/assets/step-review.jpeg" alt="Step 3: walls turn green after approval, a ring marks the edited stair wall"> |
| **02 Take off.** 347 LF of walls in three types, 11 doors, 11 rooms, in 41 s. | **03 Check.** One line edited (380 to 381 SF), then approved. |
| <img src="docs/assets/step-bill.jpeg" alt="Step 4: the sheet seen from above with the Stripe meter event card"> | <img src="docs/assets/step-addendum.jpeg" alt="Step 5: eight sheets in a grid, four replaced ones lifted and priced at 3 dollars"> |
| **04 Bill.** One `sheets_taken_off` event, $6.00. | **05 Addenda.** Four sheets reissued, $12. A1.0 unchanged, $0. |

The scene is plain three.js through React Three Fiber: about 40 meshes, the drawing as a texture (2048 px on phones, 3600 px on desktop), one shadowed light. It renders on demand, only while something moves, caps the pixel ratio on phones, snaps between steps for people who ask for reduced motion, and falls back to a still image where WebGL is not available. Code: `src/components/landing/`.

## The problem

Drywall and paint subcontractors bid on many jobs and win few. Every bid needs a quantity takeoff: linear feet of wall by partition type, square feet of board, door counts, gallons of paint. Many subs buy takeoffs from outside estimators, including teams in India, and pay per project.

Then the architect issues an addendum, often days before bid day. The sub pays again to re-check the whole set, even when only two or three sheets were replaced. Spec-only addenda still get billed. A takeoff that arrives after the bid deadline is worthless, and the sub pays for it anyway.

## What Sheetline does

- **Reads the plan set.** The browser reads every sheet's number, title and revision from the title block. Rules and Gemini decide which sheets matter for drywall and paint. Structural, MEP, civil and cover sheets cost $0.
- **Claude Sonnet 5.5 does the takeoff, automatically.** When a job is submitted (or a replaced sheet arrives in an addendum), the server runs Claude on the sheet image plus facts read from the PDF text layer: door schedule, tags, wall types, notes. It counts doors, frames and rooms and measures linear feet of each partition type. The drywall and paint calculator turns those into boards, studs, track and paint gallons, using the wall height on the sheet or a stated 10 ft default. Each line says how it was counted or measured. It runs once per sheet revision, in the background.
- **An estimator in India proofreads every sheet.** The sheet lands at the estimator desk as **Ready for review** with Claude's quantities next to the drawing and the desk's length, area and count tools (using the sheet's own scale). The reviewer fixes what is wrong and clicks **Approve and deliver**. Edited lines keep Claude's original number. If Claude fails on a sheet, the error is shown, the desk can retry, and the sheet can still be taken off by hand.
- **Approval is the billable moment.** One Stripe meter event per approved sheet. Its identifier is built from job, sheet, revision and meter (`job:…:sheet:A1.0:rev:0:sheets_taken_off`), so a retry can never bill a sheet twice.
- **The customer watches it happen.** The job page shows each sheet move from Claude working to Ready for review to Delivered, with turnaround from real timestamps.
- **Addenda bill only replaced sheets.** Sheetline reads the addendum letter, quotes the architect's own words ("Sheet AE101 … DELETE and REPLACE"), diffs old and new drawings pixel by pixel, and outlines what moved.
- **Late is free.** A sheet delivered after its promised time is credited back automatically.

## Tested on real bid documents

Public bid documents from the State of Maine Bureau of General Services:

| Test | Result |
|---|---|
| Sheet numbers, titles, revisions and trade relevance, project 3843 | 11/11 |
| Addenda read correctly, project 3843 | 3/3 |
| Architect quotes taken word for word | 5/5 |
| Claude takeoff on 10 sheets of project 3809 | walls measured on 7 of 10, each sheet answered in 10-39 s |
| Submit to all 10 sheets ready for review, live site | 37 s |

Details: `docs/engine.md`.

## Pricing

| What | Stripe meter | Price |
|---|---|---|
| First takeoff of a relevant sheet | `sheets_taken_off` | $6 (sheets 1-100 a month), $5 (101-300), $4 (301+), graduated |
| Re-takeoff of a sheet the architect replaced | `sheets_revised` | $3 |
| Rush, 24-hour turnaround | `rush_sheets` | +$2 per sheet |
| Not your trade, spec-only addendum, late delivery | not metered or credited | $0 |

50-sheet pack: $250 of prepaid sheet credits. Trial: 10 sheets free, once per card. Billed in USD, GBP, EUR, AUD, CAD, NZD, SGD or AED, set from the billing address.

## Credit follows trust

- New customers are **Prepaid**. A job only queues if its estimate fits their prepaid sheet credits.
- The free trial is granted once per **card fingerprint**, so one card cannot farm trials across accounts.
- After a month paid with real money, the customer becomes **Trusted**: billed after delivery, with a Stripe **billing threshold** as a spending cap ($1,000, then $2,500 after 3 paid invoices).
- Customers set a monthly sheet budget, which creates a Stripe **usage alert** (alerts do not fire for test-clock customers, so the sandbox demo also checks the budget in the app).

## Stripe products used

| Product | What it does here |
|---|---|
| **Quotes** | The rate card is a Stripe Quote with the three metered prices. Accepting it creates the subscription. |
| **Billing Meters + metered prices** | Three meters, one graduated tiered price. |
| **Subscriptions + billing thresholds** | The Trusted-tier spending cap. |
| **Credit grants** | Promotional (trial, late-delivery credits) and paid (sheet packs), scoped to the metered prices. |
| **Checkout** | Setup mode to save a card, payment mode for packs, billing address collected (non-India customers). |
| **Invoices + credit notes** | Invoice preview ("bill so far"), monthly invoices with credits applied, credit notes for late sheets after a month is invoiced. |
| **Usage alerts, customer portal, test clocks** | The demo console closes a month in seconds. |
| **Webhooks** | Quote, checkout, subscription, invoice, credit grant, credit note, alert and test clock events, verified and applied idempotently. The app also pulls state from Stripe after every user action. |

## How it fits together

```mermaid
flowchart LR
  A[Plan set PDF] -->|pdf.js in the browser| B[Sheet index<br/>number, title, revision]
  B -->|rules + Gemini| C{Drywall or paint?}
  C -- no --> Z[$0]
  C -- yes --> D[Claude Sonnet 5.5<br/>takeoff, server, after()]
  D --> E[Estimator desk<br/>check, edit, approve]
  E -->|Approve and deliver| F[Stripe meter event<br/>one identifier per sheet revision]
  F --> G[Invoice<br/>credits applied]
  H[Addendum letter] -->|quote + pixel diff| I[Replaced sheets only] --> D
```

- Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, deployed on Vercel (Mumbai region).
- Supabase Postgres and Storage (server-only access, row level security on, no public policies).
- Stripe Node SDK, API version `2026-11-18.endive`, sandbox.
- PDF reading, rendering and diffing run in the browser with pdf.js. Claude Sonnet 5.5 (adaptive thinking, structured output) does the takeoff on the server, in the background after the response (Next.js `after()`), guarded so each sheet revision runs once. Gemini reads title blocks, addendum letters and drawing changes. Every AI step falls back to something that still works.
- The landing scene: three.js r187 with React Three Fiber 9.

## Try it (about five minutes)

1. Open https://sheetline-app.vercel.app and click **Try it as Lone Star Drywall**. You get a fresh Stripe sandbox customer on its own test clock.
2. Accept the rate card, then save a card in Stripe Checkout: `4242 4242 4242 4242`, any future date, any CVC, a US address.
3. **New job** → **Use the sample set: Maine BGS 3809 health science center** (8 sheets, $48, covered by the 10-sheet trial together with Addendum 4) → see the sheet index and estimate → submit.
4. Open the **Estimator desk**. Sheets show **Claude working**, then **Ready for review**. Open one, check or edit a line against the drawing, click **Approve and deliver**. A meter event lands in Stripe.
5. On the job page, add **Addendum 3** ($0: specs only, bid date moved), then **Addendum 4** ($12: A4.2, AI0.1, AI1.0 and AI1.2 reissued) and submit it. Claude takes off the replaced sheets and they return to the desk.
6. **Billing** shows usage, credits and the bill so far. **Demo console** → **Close the month**: the invoice finalizes with credits applied and is paid. Buy the 50-sheet pack first to see Prepaid turn into Trusted.

## Run locally

```bash
npm install
cp .env.example .env.local        # fill in your own keys
npx tsx scripts/stripe-setup.ts   # creates meters, prices and the portal config in your Stripe sandbox
npm run dev
```

Env vars: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SESSION_SECRET`, `APP_URL`. Database schema: `supabase/migrations/`.

## Code map

| Path | What is there |
|---|---|
| `src/app` | Pages and API routes (customer app, estimator desk, demo console, Stripe webhook) |
| `src/lib/stripe` | Billing, sync, webhooks, catalog |
| `src/lib/db`, `src/lib/domain` | Jobs, sheets, delivery, bill lines, pricing |
| `src/lib/pdf`, `src/lib/ai` | Drawing engine: title blocks, addenda, diffs, Claude and Gemini |
| `src/lib/takeoff` | Scales and drywall math |
| `src/components/landing` | The scroll story and the 3D scene |
| `docs/` | `SPEC.md`, `stripe.md`, `engine.md`, `GUIDE.md` |

## Brand

<img src="public/brand/logo-mark.svg" width="64" alt="Sheetline mark"> &nbsp; <img src="public/brand/logo-icon.svg" width="64" alt="Sheetline app icon">

One drawing sheet, its title-block strip, and one measured line in blue. Sources in `public/brand/` (`logo-mark.svg`, `logo-icon.svg`, PNGs from 16 to 1024 px); `node scripts/brand-assets.mjs` rebuilds the PNGs, favicon, Open Graph image and this README's banner. Illustrations were generated for this project and live in `public/landing/illus/`.

## Credits

Sample drawings and addenda: State of Maine Bureau of General Services public bid documents (https://www.maine.gov/dafs/bgs/node/42), projects 3843 and 3809.
