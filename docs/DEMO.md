# Sheetline: 3-minute live demo and judge Q&A

Live: https://sheetline-app.vercel.app · Repo: https://github.com/RudraO2/sheetline

## The point of the pitch, in one breath
The building is in Maine. The subcontractor bidding on it is in Texas (or Manchester). The takeoff is done in India by Claude and our estimators. The subcontractor pays an Indian business by card, in dollars or pounds, through Stripe, and the money settles in India in rupees. That is cross-border work: a contractor abroad outsourcing a skilled task to India, billed per unit.

Say this clearly, because the drawings alone look domestic (a Maine state tender to a Maine contractor). The tender is not our transaction. Our transaction is the outsourcing: contractor abroad → estimating desk in India.

## Before you go on stage (10 minutes)
Use two domains so you have two independent sessions (cookies are per domain):
1. **https://sheetline-app.vercel.app** (live run, US): "Try as Lone Star Drywall" → accept rate card → save card `4242 4242 4242 4242`. Create a job with the **Maine BGS 3809** sample and submit, so the 8 sheets are already "Ready for review" (about 45 s).
2. **https://sheetline-eight.vercel.app** (finished month, UK): "Try as a UK contractor" → accept the GBP rate card → buy the 50-sheet pack (£200) → run a job → approve two sheets → Demo console → **Close the month** (can take up to 4 minutes, which is why it is done before). This tab now shows a paid GBP invoice and the Trusted tier.
3. Keep open: the US job page, the Estimator desk, the UK billing page, and the Stripe Dashboard (test mode) on Billing → Usage-based → Meters.

## The script (3:00)
**0:00 The line.** "Sheetline: drywall takeoffs from India, billed only for sheets that changed."

**0:10 The problem.** "Before a drywall or paint subcontractor bids on a building, they need a takeoff: how much wall, board, doors and paint. They bid 10 to 20 jobs a month and win few, and many already outsource takeoffs, a lot of it to estimators in India. They pay per project. Then the architect sends an addendum and they pay again for the whole set, even if two sheets changed."

**0:30 Cross-border, said plainly.** Point at the landing page. "This building is a Maine state job. The subcontractor bidding on it is in Austin, Texas. The work is done in India. They pay us in dollars, by card, through Stripe, and Stripe settles it to our Indian account. A firm in Manchester pays in pounds; we bill in eight currencies."

**0:45 Upload and price.** US tab → the job. "Eight real sheets. We read every title block; only sheets that matter for drywall and paint are priced, $6 each. They see the exact price on a Stripe Quote before anything is charged."

**1:05 Claude does the takeoff, a person approves.** Desk → A1.0 ground floor plan. "Claude Sonnet 5.5 looked at the drawing: about 350 feet of new walls by type, 11 doors, 11 rooms, boards, studs and paint. Our estimator in India proofreads, edits one line, Claude's original stays on record." Click **Approve and deliver**. "That click is the billable moment: one Stripe meter event, keyed on job, sheet and revision, so it can never bill twice." Show it in the Stripe Dashboard.

**1:35 Addendum.** Job → Addenda. "Addendum 3 changed only specs: $0. Addendum 4 reissued four sheets: we quote the architect's own words, outline what moved, and bill 4 × $3 = $12. Claude takes off just those four."

**1:55 Trust and the month.** Switch to the UK tab (sheetline-eight). "This contractor in Manchester started prepaid: credits bought through Checkout, a free trial allowed once per card fingerprint. Their month closed: Stripe applied the credits, charged the card in pounds, the webhook marked it paid, and they became Trusted, billed after delivery with a Stripe billing threshold as their spending cap. A late sheet would have been credited back automatically."

**2:25 Stripe and the stack, one breath.** "On Stripe: Quotes for the rate card, three Billing Meters with tiered prices, credit grants for packs, trials and late credits, Checkout, billing thresholds, usage alerts, invoice preview, credit notes, test clocks and webhooks, in eight currencies. The app is Next.js on Vercel, Supabase for data, Claude Sonnet 5.5 for the takeoff, and pdf.js in the browser to read and compare drawings."

**2:45 Close.** "Contractors anywhere outsource takeoffs to India. We make that export bill like software: per sheet, only for what changed, only after a person approves it."

## If a judge interrupts with "isn't this domestic?"
"The tender is domestic; our sale isn't. The buyer is a subcontractor in the US or UK, the seller is a business in India, the payment crosses the border on Stripe and settles in INR. Same as any software or service export."

## Judge Q&A (short answers)
- **Do contractors really outsource takeoffs to India?** Yes. Indian estimators already sell takeoffs to US contractors on Upwork at about $12-20 an hour, and Beam AI (Attentive.ai), an Indian team in Noida, sells per-sheet takeoffs to 1,300+ US and Canadian contractors.
- **Who else does this?** Beam AI proves contractors pay per sheet. Our edge is the billing contract: the addendum bill equals the architect's replaced-sheet list, spec-only addenda are $0, late sheets are free, and credit terms grow with trust.
- **Is the AI real?** Claude Sonnet 5.5 reads each drawing image and its text layer and takes it off. A person approves every sheet before it is billed, so customers pay only for checked work.
- **How does it make money?** $6 per sheet ($5 past 100 a month, $4 past 300), $3 per replaced sheet, +$2 rush. 15 bids a month at ~10 relevant sheets = 150 sheets = $850 a month per contractor. Claude does the measuring; review takes minutes, so the margin per sheet is high.
- **Why is the meter at approval, not upload?** That is when the customer gets value: a checked takeoff they can bid with. Uploads, excluded sheets and spec-only addenda never bill.
- **What stops abuse?** Prepaid credits for new customers, one trial per card fingerprint, a billing-threshold cap once trusted, budget alerts.
- **How does money reach India?** The customer pays by card in their currency; Stripe settles to our Indian account in INR. Each export payment carries the customer's name and address, which we collect before any payment.
- **Why multi-currency prices, not one price with currency options?** Stripe Quotes cannot use currency options, so each currency has its own set of prices.
- **What if Claude is down?** Rules read the text layer as a fallback and the desk takes off by hand; billing is unaffected.

## Judges
- Rituparna Das (Stripe, Risk/Identity; "does the price make sense at the moment someone gets value"): meter at approval, trust sets credit, export compliance (name and address).
- Manik Pasricha (Titan Capital, IIT Delhi civil engineer): the drawing, the scale, wall lengths, margin per sheet; name Beam first.
- Anurag Gaggar (MakeMyTrip, checkout funnels): exact sheets and price on the Quote before paying, one-step Checkout, charged = delivered.
