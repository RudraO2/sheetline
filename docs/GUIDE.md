# Sheetline: the guide to know everything

Read this once fully, then use it as a cheat sheet. Part 1 is the product, Part 2 is Stripe (every piece we use), Part 3 walks every screen, Part 4 is the flow of money, Part 5 is questions mentors and judges ask.

---

## Part 1. The product in plain words

**One line:** Drywall takeoffs from India, billed only for sheets that changed.

**What is a takeoff?** Before a subcontractor bids on a building job, they must know quantities: how many feet of wall, how many square feet of drywall board, how many doors to paint, how many gallons of paint. Measuring this off the architect's drawings is called a "takeoff". Every bid needs one.

**What is a drawing sheet?** A building's drawings come as a set of big pages ("sheets"), each with a sheet number like AE101 in the corner box (the "title block"), plus a title and a revision number.

**What is an addendum?** Before bid day the architect often changes the drawings. They send an "addendum": a letter that says "Sheet AE101: delete and replace with the attached revised sheet". Sometimes an addendum only changes written specifications and no drawing at all.

**The pain:** Takeoff services charge per project. When an addendum arrives the sub pays again for a whole re-check, even if only 2 sheets of 80 changed. They pay for spec-only addenda that changed no drawing. They pay for a takeoff that arrives after the bid deadline, which is useless.

**What Sheetline does:**
1. The sub uploads the drawing set. The browser reads every sheet's number, title and revision from the title block. Only sheets that matter for drywall and paint are priced; structural, mechanical, electrical, plumbing, civil and cover sheets cost $0. The sub sees the exact price before paying anything.
2. Claude Sonnet 5.5 (an AI model from Anthropic) looks at each relevant drawing and takes it off: wall lengths, doors, rooms, drywall boards, studs, track, paint gallons.
3. An estimator on our desk in India proofreads every sheet, edits anything wrong, and clicks **Approve and deliver**. That click is the moment we bill.
4. When an addendum comes, we read the architect's letter, quote their exact words, compare old and new drawings pixel by pixel, outline what moved, and bill only the replaced sheets at $3 each. Spec-only addenda cost $0.
5. A sheet delivered late is credited back automatically.

**Global:** the rate card exists in 8 currencies (USD, GBP, EUR, AUD, CAD, AED, SGD, NZD). At onboarding the customer picks their country (any country except India); that sets their currency, units (feet in the US, metres elsewhere) and trade word ("drywall" in the US and Canada, "plasterboard" in the UK, Australia, New Zealand, Ireland). Second demo persona: **Try it as a UK contractor** (Northgate Plasterboard, Manchester, billed in GBP, metric takeoffs). UK prices: £5 first takeoff (tiers to £4), £3 revised sheet, pack £200.

**Who pays:** subcontractors outside India (drywall and paint first; US, UK, Canada, Australia, UAE, Europe...). They bid 10 to 20 jobs a month.

**Prices:** $6 per sheet for the first takeoff (sheets 1-100 in a month), $5 (101-300), $4 (301+). $3 per revised sheet. +$2 per sheet for 24-hour rush. A 50-sheet pack costs $250. First 10 sheets free, once per card.

**Example bill:** 15 bids a month x 10 relevant sheets = 150 sheets = 100 x $6 + 50 x $5 = $850.

**Competitor:** Beam AI (Attentive.ai, IIT Delhi founders, Noida) already sells takeoffs per sheet to 1,300+ contractors. That proves people pay per sheet. Our difference is the billing contract: the addendum bill equals the architect's own replaced-sheet list, spec-only addenda are $0, late sheets are free, and credit terms grow with trust.

**Demo data:** real public bid documents from the State of Maine Bureau of General Services.
- **Main sample: project 3809** (college health science center renovation, new simulation-lab suite). 8 sheets, all relevant: $48. Claude takes off all 8 in about 45 seconds, e.g. ground floor plan A1.0: 22 lines, about 347 LF of wall, 11 doors, 11 rooms, plus boards, studs, track and paint. **Addendum 3** = specs only, bid date moved: $0. **Addendum 4** reissues 4 sheets: 4 x $3 = $12. Base + Addendum 4 = $60 = exactly the free trial.
- Second sample: project 3843 (wellness center), used on the landing page example. Our reader got all 11 sheets right and quoted all 5 replaced sheets word for word.
- Wall height is usually not on the plan, so Claude assumes 10 ft (reviewer can change it). Ceiling and finish plans repeat walls from floor plans; the reviewer removes duplicates.

---

## Part 2. Stripe, every piece we use

Think of Stripe Billing as: **you tell Stripe what happened (usage), Stripe works out the money (prices), puts it on a bill (invoice), and charges the card.**

### Customer
- **What:** Stripe's record of who pays. Name, email, billing address, saved card.
- **In Sheetline:** clicking "Try it as Lone Star Drywall" creates a Stripe Customer with a US address (Austin, Texas).
- **Say:** "Indian Stripe accounts can only charge customers outside India, and each export payment needs the customer's name and address, so we collect the address before any payment."

### Product and Price
- **What:** A Product is what you sell ("Sheetline takeoff"). A Price says how much and how often. Prices can be one-time or recurring, flat or per unit.
- **In Sheetline:** one product, four prices: takeoff sheet (tiered), revised sheet ($3), rush sheet ($2), and the one-time 50-sheet pack ($250). Each has a lookup key (`sl_takeoff_sheet`, `sl_revised_sheet`, `sl_rush_sheet`, `sl_pack_50`).
- **Say:** "The takeoff price is graduated: the first 100 sheets in a month are $6, the next 200 are $5, after that $4. So loyal heavy users pay less per sheet."

### Multi-currency prices
- **What:** a Price has one currency. Stripe also has "currency options" on one price, but Quotes cannot use them, so we create one set of prices per currency (lookup keys per currency).
- **In Sheetline:** the workspace's country picks the currency; the Quote, subscription, credit grants, pack and invoices all use it. Verified in the sandbox: a GBP month ended with an invoice of £19.00, £15.00 paid by credits, £4.00 charged to the card.
- **Say:** "A UK plasterer sees pounds on the rate card, in Checkout and on the invoice. Same meters, same rules."

### Graduated vs volume tiers
- **Graduated (ours):** each tier's sheets are charged at that tier's rate. 150 sheets = 100 x $6 + 50 x $5.
- **Volume:** all sheets at the rate of the tier reached. 150 sheets = 150 x $5.
- **Say:** "Graduated never makes the 101st sheet make the whole month cheaper, so the bill only ever goes up as they use more, which is easy to trust."

### Billing Meter
- **What:** A meter counts usage events for each customer. You send events; the meter adds them up for the billing period. The price attached to the meter turns the count into money.
- **In Sheetline:** three meters: `sheets_taken_off`, `sheets_revised`, `rush_sheets`. Each adds up (sum).
- **Say:** "We meter the value event, not tokens or minutes."

### Meter event
- **What:** One message to Stripe: "customer X used 1 unit on meter Y at time T". It has an `identifier`; Stripe drops a second event with the same identifier (dedupe, at least 24 hours).
- **In Sheetline:** when the estimator clicks Approve and deliver, we send one meter event. Identifier: `job:<job>:sheet:<sheet number>:rev:<revision>:<meter>`. We also keep our own ledger table with that identifier unique.
- **Say:** "Two locks against double billing: Stripe's identifier dedupe and our own unique ledger. A retry or a double click can never bill a sheet twice."

### Subscription
- **What:** Ties a customer to recurring prices. For metered prices it bills each month for what the meters counted.
- **In Sheetline:** created when the customer accepts the rate card (the Quote). It holds the three metered prices.

### Quote
- **What:** A formal price offer (with a PDF) the customer accepts. Accepting a quote with recurring prices creates the subscription.
- **In Sheetline:** the onboarding "rate card" step. The customer sees the prices, can open the Stripe quote PDF, and clicks Accept rate card.
- **Say:** "The rate card is signed once. Every later charge follows it, nothing hidden."

### Checkout
- **What:** Stripe's hosted payment page. Handles cards, 3D Secure, addresses. Modes: `payment` (pay once), `setup` (save a card without charging), `subscription`.
- **In Sheetline:** "Start with 10 free sheets: save a card" uses setup mode. "Buy a 50-sheet pack for $250" uses payment mode and saves the card for later monthly charges (`setup_future_usage: off_session`).
- **Say:** "Card entry is on Stripe's page, so 3D Secure works and card numbers never touch our server."

### Card fingerprint
- **What:** Stripe gives every card a fingerprint that is the same across accounts.
- **In Sheetline:** the free trial ($60 = 10 sheets) is given only if no other workspace already got a trial with the same card fingerprint.
- **Say:** "One card cannot farm free trials by opening many accounts."

### Credit grant (billing credits)
- **What:** Prepaid or free money the customer can spend on metered usage. Category `paid` (they bought it) or `promotional` (we gave it). Applied automatically when the invoice is finalized. Has a priority: lower number is used first.
- **In Sheetline:** trial credit (promotional $60), sheet pack (paid $250), late-delivery credit (promotional, scoped to that price). Pack credits are used before trial credits (priority 10 vs 50), so a month paid by a pack counts as real money.
- **Say:** "These are prepaid sheet credits for our own service, not a wallet or stored value."

### Credit balance summary
- **What:** Stripe API that says how much credit a customer has left.
- **In Sheetline:** the "prepaid sheet credits" number in the top bar and on Billing. Submitting a job checks it: a prepaid customer cannot queue a job bigger than their credits.

### Billing threshold
- **What:** A spending cap on a subscription: when the amount due reaches it, Stripe invoices and charges right away instead of waiting for month end.
- **In Sheetline:** for Trusted customers: $1,000 cap, raised to $2,500 after 3 paid invoices.
- **Say:** "Trust sets credit. New customers prepay. After they pay a month with real money, we bill after delivery, but with a cap that limits our risk."

### Usage alert
- **What:** Stripe watches a meter for a customer and sends `billing.alert.triggered` when usage passes a number.
- **In Sheetline:** the monthly sheet budget on the Billing page. Note: Stripe does not fire alerts for test-clock customers, so in the sandbox demo the app also checks the budget itself.

### Invoice
- **What:** The bill. For a subscription: created at period end as a draft, finalized about an hour later (credits applied at finalization), then the saved card is charged.
- **In Sheetline:** every month one invoice with lines per meter, credits applied, hosted invoice page and PDF on the Billing page.

### Invoice preview
- **What:** Ask Stripe "what would the invoice be right now?" without creating it.
- **In Sheetline:** "Bill so far" on Billing.

### Credit note
- **What:** A correction to an invoice that is already finalized or paid (refund to card or credit to the customer balance).
- **In Sheetline:** if a sheet was late and its month is already invoiced, the credit comes as a credit note instead of a credit grant.

### Test clock
- **What:** Sandbox-only. A customer on a test clock lives in fake time; you can move the clock forward a month in seconds to see renewals and invoices.
- **In Sheetline:** every demo workspace gets its own test clock. The Demo console's "Close the month" moves it past the period end so Stripe creates, finalizes and charges the invoice. It can take 20 seconds to a few minutes because Stripe processes the clock.

### Webhooks
- **What:** Stripe calls our server when something happens (event). We verify the signature with the webhook secret, so nobody can fake one.
- **In Sheetline:** endpoint `/api/stripe/webhook`, 21 event types, including `checkout.session.completed`, `quote.accepted`, `customer.subscription.*`, `invoice.created/finalized/paid/payment_failed`, `billing.credit_grant.created`, `credit_note.created`, `billing.alert.triggered`, `test_helpers.test_clock.ready`. Every event is applied once (idempotent) and shown in the app's Stripe events feed.
- **Say:** "We also pull state from Stripe after every user action, so the app stays right even if a webhook is slow."

### Customer portal
- **What:** Stripe-hosted page where a customer updates their card and sees invoices.
- **In Sheetline:** "Manage card" on Billing.

### Sandbox
- **What:** Stripe's test environment. Test card 4242 4242 4242 4242 always works. No real money.
- **Our account:** Indian Stripe account. Cards only. Stripe Tax is not available for India, and Billing v2 is not enabled, so we use classic Billing (meters, credit grants, thresholds).

### Why not Metronome?
Stripe bought Metronome (usage billing company). Our needs (three meters, credits, caps) fit Stripe's built-in meters, which work with Checkout, Quotes and test clocks on an Indian account today.

---

## Part 3. Every screen

### Landing page `/`
The one line, how the bill works with the real Maine example (Addendum 1: 2 sheets = $6; Addendum 2: 3 sheets = $9; Addendum 3: specs only = $0), the price table, when you pay (trust tiers), who it is for, and the "Try it" button.

### `/start` (behind "Try it as Lone Star Drywall")
Creates a workspace in our database, a Stripe Customer on a new test clock, and a Quote with the three metered prices. Sets a cookie so the browser remembers the workspace.

### Onboarding `/app/onboarding`
1. Company and billing address (cannot be India).
2. Rate card: the prices, a link to the Stripe quote PDF, **Accept rate card** (accepts the Quote, creates the Subscription).
3. Payment: save a card (Checkout setup mode, trial credits if the card is new) or buy a 50-sheet pack (Checkout payment mode, paid credit grant).

### Dashboard `/app`
Jobs list, bill so far this month, prepaid sheet credits, tier (Prepaid or Trusted).

### New job `/app/jobs/new`
Job name, location, bid due date, rush. Upload a PDF or use the sample set. Steps shown: upload, reading title blocks, building the sheet index, rendering sheets. Then the **sheet index**: each sheet's number, title, revision, discipline, relevant yes/no with the reason, and its price. The estimate. **Submit for takeoff** (blocked for prepaid customers whose credits are too low, with a buy-pack button).

### Job page `/app/jobs/[id]`
- **Sheets:** each sheet with its status: Claude working, Ready for review, Delivered. Delivered sheets show quantities ("Taken off by Claude Sonnet 5.5, approved by our estimating desk") and a CSV download.
- **Addenda:** upload an addendum (or a sample). We read the letter, list the replaced sheets with the architect's words, show old vs new with the changes outlined (swipe, side by side), and the bill line for each: $3 re-takeoff, $0 not your trade, or $0 specs only.
- **Bill:** every line of this job: what was billed, what is still at the desk, credits.

### Estimator desk `/desk`
The review queue: Ready for review first, then Claude working, then by hand. Due-time countdowns, rush flags, company, job, sheet.

### Review page `/desk/sheets/[id]`
- The drawing with zoom and pan, and tools: Length (click along a wall, gives feet using the sheet's scale), Area, Count, Calibrate (if the scale is unclear, click two points and type the real length).
- Claude's quantities already in the table, each with its basis ("Seen on the drawing by Claude: ..."). Edit any line; the original Claude value is kept on record. "Run Claude again". Wall height box for boards, studs, track and paint.
- **Approve and deliver:** shows exactly what happened: meter, identifier, price, and whether it was late and credited.

### Billing `/app/billing`
Tier and spending cap explained, usage this month per meter (our ledger next to Stripe's meter count), prepaid sheet credits and the list of grants, bill so far (invoice preview), invoices with status, hosted page, PDF and credit notes, monthly sheet budget (usage alert), buy a pack, manage card (portal), live Stripe events feed.

### Demo console `/demo`
Sandbox tools: test clock time and billing period, **Close the month** (moves the clock, invoice gets paid), **Make a job late** (to show the automatic late credit), **Reset sandbox**, the live Stripe events feed, links into the Stripe Dashboard for this customer.

---

## Part 4. The money, step by step

1. Accept rate card → Quote accepted → Subscription with 3 metered prices.
2. Save card → trial credit $60 (if the card is new) / Buy pack → paid credit $250.
3. Submit a job → our app checks prepaid credits cover the estimate.
4. Claude takes off each sheet; estimator approves → meter event `sheets_taken_off` (+ `rush_sheets` if rush).
5. Addendum → replaced sheets re-taken off and approved → meter event `sheets_revised`.
6. Late sheet → promotional credit grant for that sheet's price (or credit note if already invoiced).
7. Month end (Close the month) → invoice: meter totals x prices, minus credits → card charged → `invoice.paid` webhook → app shows Paid.
8. First month paid with real money → Trusted: billed after delivery, billing threshold cap $1,000.

---

## Part 5. Questions you may get

**"Why bill at approval and not at upload?"** That is when the customer gets value: a checked takeoff they can bid with. Uploads, excluded sheets and spec-only addenda never bill. (Rituparna's test: does the price make sense at the moment someone gets value.)

**"What happens if Stripe gets the same event twice?"** The identifier makes Stripe ignore the repeat, and our ledger's unique key blocks it too.

**"Why credits instead of just charging the card?"** New customers are a risk: we do the work first and bill later. Prepaid credits remove that risk until they prove they pay.

**"How do you stop people abusing the free trial?"** One trial per card fingerprint.

**"What if a customer's card fails at month end?"** `invoice.payment_failed` webhook; Stripe retries; the app can pause new work for that customer.

**"Why a test clock?"** So we can show a full month of billing in a minute. Real customers run on real time.

**"Is Claude accurate enough?"** Claude does the takeoff; a person approves every sheet before billing, so the customer pays only for checked work.

**"How do you make money vs cost?"** Claude does the measuring in seconds, review takes minutes, so per-sheet price minus Claude cost minus a few minutes of an estimator's time leaves a strong margin. Indian estimators cost about $12-20 an hour.

**"Why are you an Indian team?"** Takeoff work is already exported from India; Stripe lets an Indian business bill contractors abroad per unit from day one.

**"What would you build next?"** More trades (flooring, electrical), multi-currency billing for UK/EU/AU contractors, sending the takeoff straight into their estimating software.

**"What is the tech?"** Next.js on Vercel, Supabase (Postgres + file storage), Stripe Billing, Claude Sonnet 5.5 for takeoffs, Gemini for reading addendum letters, pdf.js in the browser for reading and comparing drawings.

**Mentors to talk to:** Karthik (Meta) on pricing, Zafar (OTTplay) on product/UX, Abhishek (IndiGo) on payments and checkout.
