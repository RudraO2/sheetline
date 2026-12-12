# Sheetline: 3-minute live demo and judge Q&A

Live: https://sheetline-app.vercel.app · Repo: https://github.com/RudraO2/sheetline

## Before you go on stage
1. Open the live site in a fresh browser profile. Click **Try it as Lone Star Drywall**, accept the rate card, save card `4242 4242 4242 4242`.
2. Create one job with the sample set (Maine BGS 3809, 8 sheets) and submit it, so sheets are already "Ready for review" (Claude runs all sheets at once; about 40 s until the last one is ready).
3. Buy the 50-sheet pack once (needed for Prepaid to turn Trusted at month close).
4. Keep three tabs ready: the job page, the Estimator desk, the Demo console. Keep the Stripe Dashboard (test mode) open on Billing → Usage-based → Meters.
5. "Close the month" can take 20 s to 4 minutes (Stripe's test clock). Start it while you talk about trust.

## The script (3 minutes)
**0:00 One line.** "Drywall takeoffs from India, billed only for sheets that changed."

**0:10 Who pays.** "Drywall and paint subcontractors bid 10 to 20 jobs a month and win few. Every bid needs a takeoff. When the architect issues an addendum, they pay again for the whole set. We bill per sheet, and an addendum only bills the sheets the architect replaced."

**0:30 Upload.** New job → **Use the sample set: Maine BGS 3809 health science center** (8 real sheets: floor plans, ceiling plan, stair details, finish plans). "The browser reads every sheet's title block. Only sheets that matter for drywall and paint are priced. Structural and MEP sheets are $0." Show the estimate.

**0:50 Claude does the takeoff.** Submit. Sheets go to "Claude working", then "Ready for review". "Claude Sonnet 5.5 looks at each drawing and takes off walls, doors, rooms, boards and paint." Open A1.0 (ground floor plan): about 340-400 LF of new partitions by wall type (S3A, furring on existing walls, stair enclosures), 11 doors, 11 rooms, and boards, studs, track and paint derived from those lengths.

**1:10 The human approves.** Desk → open a sheet. "Our estimator proofreads. They can edit any line; Claude's original stays on record." Click **Approve and deliver**. "This click is the billable moment: one Stripe meter event, idempotent on job, sheet and revision, so a retry can never bill twice." Show the meter event in Stripe.

**1:40 Addendum.** Job → Addenda. Addendum 3 first: "Specs only and a moved bid date: $0." Then Addendum 4: "We read the architect's addendum and diff each reissued drawing against the one we took off, and outline what moved. Four sheets replaced, $12." Submit: Claude takes off the four new revisions.

**2:10 Trust sets credit.** Billing. "New customers prepay sheet credits. The free trial is once per card fingerprint. After a month paid with real money they move to post-paid with a Stripe billing threshold as the cap. A late sheet is credited back automatically."

**2:30 Close the month.** Demo console → Close the month. "Test clock jumps a month: invoice finalizes with credits applied, the card is charged, the webhook flips the app to Paid, and the customer becomes Trusted."

**2:50 Close.** "Quote, three meters, tiered pricing, credit grants, Checkout, billing thresholds, usage alerts, invoice preview, credit notes, test clocks, webhooks. An Indian team charging the world per sheet."

## Judge Q&A (short answers)
- **Who else does this?** Beam AI (Attentive.ai, IIT Delhi founders) sells per-sheet takeoffs to 1,300+ contractors. It proves people pay per sheet. Our edge is the billing contract: addendum bill = the architect's replaced-sheet list, spec-only = $0, late = free, and credit terms that grow with trust.
- **Is the AI real?** Yes. Claude Sonnet 5.5 reads the drawing image and the PDF text layer. Every sheet is approved by a person before it is billed, so the customer only pays for checked work.
- **How does it make money?** $6 per sheet ($5 past 100 a month, $4 past 300), $3 per revised sheet, +$2 rush. 15 bids a month at ~10 relevant sheets = 150 sheets = $850. Claude does the measuring; review takes minutes, so the margin per sheet is high.
- **Why is the meter at approval, not at upload?** That is when the customer gets value: a checked takeoff they can bid with. Uploads, excluded sheets and spec-only addenda never bill.
- **What stops abuse?** Prepaid credits for new customers, one trial per card fingerprint, a billing-threshold cap for trusted customers, budget alerts.
- **Why India?** Takeoff work is already exported from India. Stripe lets an Indian business bill contractors abroad per unit from day one.
- **What if Claude is down?** Rules read the text layer as a fallback and the desk can take off by hand; nothing blocks billing.

## Judges
- Rituparna Das (Stripe, Risk/Identity; her test: "does the price make sense at the moment someone gets value"): stress the meter at approval and trust sets credit.
- Manik Pasricha (Titan Capital, IIT Delhi civil engineer): show the drawing, the scale, wall lengths, and the margin per sheet; name Beam first.
- Anurag Gaggar (MakeMyTrip, checkout funnels): show the quote with exact sheets and price before paying, one-step Checkout, charged = delivered.
