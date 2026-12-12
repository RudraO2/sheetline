# Sheetline: one-page write-up

**Drywall takeoffs by Claude, checked by people, billed only for sheets that changed.**
Live: https://sheetline-app.vercel.app · Code: https://github.com/RudraO2/sheetline · Track: Usage-Based

## Who pays and why
Drywall and paint subcontractors in the US, the firms that bid 10 to 20 jobs a month and buy quantity takeoffs from outside estimators, many of them in India. They lose most bids (estimators put the usual hit rate at 1 in 5 to 1 in 10), and every bid needs a takeoff.

Their pain is the addendum. Drawings change late, often in the last days before bid day, and today a re-check is priced per addendum or per project. A sub pays again for a whole set when the architect replaced two sheets, pays for spec-only addenda that changed no drawing, and pays for a takeoff that arrived after the bid closed.

## What we built
1. **Upload a plan set.** The browser reads each sheet's number, title and revision from the title block. Rules plus Gemini mark which sheets matter for drywall and paint; the rest cost $0. The customer sees an exact estimate before anything is charged.
2. **Claude Sonnet 5.5 does the takeoff; an estimator in India proofreads every sheet before you are billed.** On submit (and for every replaced or added sheet from an addendum), the server runs Claude Sonnet 5.5 on the sheet image plus the sheet's text (door schedule, tags, wall types, notes). It counts doors, frames and rooms and measures linear feet per partition type and square feet; our drywall and paint calculator turns that into boards, studs, track and gallons, using the wall height on the sheet or a stated 10 ft default. The sheet then waits at our desk as Ready for review. An estimator checks each line against the drawing, fixes it with length, area and count tools that use the drawing's own scale, and clicks Approve and deliver. Every line shows whether Claude produced it or the reviewer changed it, and the original Claude number is kept. The customer watches each sheet go from Claude working to Ready for review to Delivered. **Approval by a person is the billable moment**: one Stripe meter event, with an idempotency key from job, sheet, revision and meter.
3. **Addenda bill only what the architect replaced.** We read the addendum letter, quote the architect's words next to each billed line, diff old and new drawings and outline what moved. Re-takeoff is $3 per replaced, relevant sheet. Spec-only addenda are $0. A late sheet is credited back automatically.

Tested on real public bid documents (State of Maine BGS project 3843): sheet index 11/11 correct, all three addenda read correctly (2 sheets, 3 sheets, specs only), architect quotes 5/5 word for word.

## How it makes money
$6 per first-takeoff sheet ($5 past 100 a month, $4 past 300), $3 per revised sheet, +$2 rush. A sub with 15 bids a month at ~10 relevant sheets each (150 sheets) pays $850, and an addendum that replaces 2 sheets costs $6 instead of a new quote. Indian estimators work at roughly $12-20 an hour on Upwork. With Claude doing the counting and measuring, the person proofreads instead of measuring, so a sheet takes minutes of review rather than the time to measure it, and Claude's cost per sheet is one model call. That leaves real margin at $6 a sheet.

## Stripe, used deeply
Quote (the rate card, accepted in-app, creates the subscription) → three **Billing Meters** with a **graduated tiered** price → **credit grants** (paid sheet packs bought through **Checkout**, a promotional trial once per **card fingerprint**, promotional late credits scoped to the price) → **billing thresholds** as the spending cap once a customer is trusted → **usage alerts** for a monthly sheet budget → **invoice preview** as a live "bill so far" → monthly **invoices** with credits applied, **credit notes** for late sheets after invoicing → **webhooks** applied idempotently, plus pull-sync after every action → **customer portal** → **test clocks** so a full month closes on stage in seconds.

**Trust sets credit:** new customers prepay; after a month paid with real money they are billed after delivery with a cap that rises ($1,000, then $2,500). Every line on the invoice names a job, a sheet and a revision the customer can open in their own PDF.

## Competition, honestly
Beam AI (Attentive.ai, founded by IIT Delhi engineers) already sells takeoffs per sheet to 1,300+ contractors. That proves the market pays per sheet. Our difference is the billing contract: an addendum bill that equals the architect's replaced-sheet list, $0 for spec-only addenda, automatic late credits, and credit terms that grow with trust, starting with drywall and paint.

## Why an Indian team, why now
Takeoff work is already exported from India. Claude Sonnet 5.5 can now read a drawing well enough to do the first pass on its own, so the Indian team's job becomes the part a customer actually trusts: a trained person checking every number before it is billed. That makes per-sheet pricing possible, and Stripe Billing lets an Indian business charge US customers per unit from day one.
