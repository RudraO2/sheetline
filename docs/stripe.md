# Stripe layer: what works in our sandbox, how the app uses it, and the demo runbook

Owner: Stripe engineer. Last verified: 11 Dec 2026 (runs at 12:33, 15:35 and 15:41 UTC, plus the end-to-end HTTP test at 15:48 UTC).
Everything below was observed in our sandbox (`acct_1Ukm2JSIOeH9eix5`, country IN, API version `2026-11-18.endive`, `stripe` npm 23.3.0) unless it says "docs".

How it was verified:
- `npx tsx scripts/stripe-verify.ts <out.json>` (main lifecycle, about 5 min), `--followup` (about 4 min) and `--more` (about 6 min). Each run creates its own test clocks and deletes them at the end.
- `npx tsx --conditions=react-server scripts/stripe-test-http.ts <phase> <state.json>`: the app's own routes on the dev server with a real session cookie, hosted Checkout paid in a browser with 4242 4242 4242 4242, two month closes, late credits, reset and cleanup.

## 1. Object IDs (sandbox, not secret)

Written by `scripts/stripe-setup.ts` to `src/lib/stripe/catalog.json` (re-run it to refresh; it is idempotent).

| What | ID |
|---|---|
| Meter `sheets_taken_off` (sum, `stripe_customer_id`, `value`) | `mtr_test_61VuqukzMX4Q62kap41SIOeH9eix5JI8` |
| Meter `sheets_revised` | `mtr_test_61VuqulC9LPWp9wJj41SIOeH9eix56Yy` |
| Meter `rush_sheets` | `mtr_test_61VuqumftFArjCFfz41SIOeH9eix59CK` |
| Price `sl_takeoff_sheet`: monthly, metered, graduated 1-100 $6.00, 101-300 $5.00, 301+ $4.00 | `price_1UlSxQSIOeH9eix5RGJexvEq` (product `sheetline_takeoff`) |
| Price `sl_revised_sheet`: monthly, metered, $3.00 | `price_1UlSxRSIOeH9eix5dLFneOt3` (product `sheetline_revised_sheet`) |
| Price `sl_rush_sheet`: monthly, metered, $2.00 | `price_1UlSxSSIOeH9eix5Zbe4x7kU` (product `sheetline_rush`) |
| Price `sl_pack_50`: one-time $250.00 | `price_1UlSxTSIOeH9eix5PFRJynzz` (product `sheetline_pack_50`) |
| Payment method configuration "Sheetline cards only" (card on; Apple Pay, Google Pay off; Link is not available to this account) | `pmc_1UlSxUSIOeH9eix5JfuQI3qG` |
| Customer portal configuration (invoice history + card update, no plan changes, no cancel) | `bpc_1UlSxUSIOeH9eix5Bdjm06hK` |

One product per metered price, so every invoice line names its reason ("12 sheet x Sheetline takeoff", "2 sheet x Sheetline revised sheet (addendum)", "1 sheet x Sheetline rush surcharge (24-hour)").

## 2. What actually works here (verified)

### Quotes with metered prices
- A quote with the three meter-backed metered prices (no quantity) is accepted by the API. `amount_total` is $0.00. `finalizeQuote` gives `open` and a number like `QT-PJKHEKWY-0001-1`. Quotes and the subscriptions they create use `billing_mode: flexible`.
- `quotes.pdf` works: 23-28 KB. Stripe renders it on every download and takes 10.8-14.9 s each time, so the app caches the bytes in Supabase storage (`plans/quotes/<workspace>/<quote>.pdf`) and warms the cache right after the quote is created. From cache: about 1.5 s through the dev server.
- `quotes.accept` creates the subscription at once: `active`, three items, period starting at the test clock's frozen time, no first invoice (`latest_invoice: null`).
- Docs said "unverified". It works.

### Meter events and test clocks
- Leave `timestamp` out. Stripe stamps the event with the customer's test clock time: verified with the clock at +0, +31 and +62 days ahead of real time, and the events landed in the current period each time. `stripeRecordUsage` therefore never sends a timestamp.
- An explicit real-time timestamp after the clock moved ahead is also accepted, but it falls into a period that is already invoiced, so it is never billed. Do not send real time for clock customers.
- A repeated `identifier` is rejected with HTTP 400 "An event already exists with identifier ..." and no error code. The app treats that message as success (the event is already there).
- New events take 30-65 s to show up, in the invoice preview and in meter event summaries alike (preview 48 s and summaries 50 s for the same 12 events; 31 s and 64 s on other runs). Sending 12 events one by one took 5.8 s.

### Credit grants
- Paid ($250 pack) and promotional ($60 trial, late-delivery credits) grants are effective at once (at the clock's time).
- They are applied only when the month's invoice finalizes; the invoice preview already shows them (`total_pretax_credit_amounts`). Order seen: promotional before paid, so the trial is used before the pack.
- Credit balance summary: filtering by the three-price applicability scope counts only grants that cover all three prices; `price_type=metered` returns nothing for price-scoped grants; a grant scoped to one price (late credit) is read with `filter.type=credit_grant`. `core.creditBalanceCents` sums both.
- Stripe's available balance does not move during the month. "Credits available now" in the app = Stripe available balance minus this month's usage from our ledger.
- Credit balance transactions (`debit.credits_applied.invoice`) tell which grant paid how much of which invoice line. The trust rule uses this.
- Granting credit after a Checkout payment (`checkout.session.completed`, or the return page) works. Docs only describe granting on `invoice.paid`.

### Closing a month with the test clock
- One advance of the clock to period end + 1 h 2 min does everything: Stripe creates the `subscription_cycle` invoice at period end as a draft (`automatically_finalizes_at` = +1 h), applies the credit grants, finalizes it and charges the saved card off-session. The clock is `ready` again after 76-87 s of real time, and the invoice is already `paid` then.
- Two smaller steps also work (period end + 60 s: 62-84 s, then +1 h: about 9 s), but one step is simpler.
- An invoice fully covered by credits ends `paid` with `amount_paid` 0 and `attempt_count` 0.
- Limits (docs): 3 customers and 3 subscriptions per customer per clock; one advance can move at most two billing intervals; a clock deletes itself 30 days after creation (with its customers).
- The playbook's warning that flexible-mode subscriptions leave metered lines off the first invoice did not show up: the first monthly invoice had all three metered lines.

### Billing thresholds (spending cap)
- `subscriptions.update(..., { billing_thresholds: { amount_gte, reset_billing_cycle_anchor: false } })` works on these flexible-mode subscriptions (set 1,000, then 100,000, then back).
- The threshold invoice (`billing_reason: subscription_threshold`, $18 for 3 sheets with a $10 cap) appeared only after the clock had moved about 4 hours, not after the first 2-hour move; it was charged off-session at once. On a frozen clock, expect the cap invoice when the clock next moves.

### Usage alerts
- They fire for test-clock customers, before and after the clock moves (docs say test clocks are not supported). Clock customer, `gte` 5: `billing.alert.triggered` with value 60 about 66 s after the events. Clock 31 days ahead: fired 52-70 s after usage. Customer without a clock: about 2-3 min.
- `recurrence` can only be `one_time`, so the app replaces the alert when a new month starts (lock: one feed row per monthly invoice id).
- The app also checks the budget itself (ledger sheets vs budget), so the page is right even before Stripe's event arrives.

### Credit notes on paid invoices
- A line-level credit note on a paid invoice is prorated to the part of the line the card paid. If credits paid most of the line, a $6.00 request becomes $0.50 or $0.73.
- `refund_amount` (plus `credit_amount` and `out_of_band_amount`) must equal the preview's `post_payment_amount`, else HTTP 400 "The sum of refunds, credit amount, and out of band amount ($6.00) must equal the credit note `post_payment_amount` ($0.73)".
- Credit notes do not give back grants that were used. So `stripeGrantLateCredit` on an invoiced month previews the note, refunds exactly `post_payment_amount` to the card, and returns the rest as a promotional credit grant on the same price. A line paid entirely by credits gets only the grant.

### Checkout and portal
- Setup mode: `currency: "usd"` plus the cards-only payment method configuration works (`payment_method_types: ["card"]`); so does `allowed_payment_method_types: ["card"]` without the configuration.
- Payment mode for packs: `line_items` with quantity 1-10, `invoice_creation` (Stripe emails a paid invoice as the receipt), `custom_text.submit`, `adaptive_pricing: { enabled: false }` (keeps USD), `payment_intent_data.setup_future_usage: off_session`. All accepted.
- The hosted page shows "Supported cards include Visa and Mastercard" (no Amex on this account), the customer's email and billing address prefilled from the Stripe customer, and our submit text. In payment mode it offers the card saved earlier.
- 4242 4242 4242 4242: setup succeeded with no 3D Secure step; the pack payment succeeded with the saved card.
- Opera's built-in ad blocker blocks some Checkout requests (`ERR_BLOCKED_BY_ADBLOCKER`). The page rendered after one reload and payments went through. For the live demo use Chrome, or turn the blocker off for checkout.stripe.com.
- Test card fingerprints: `pm_card_us` and `pm_card_visa` share one (both 4242). Mastercard 4444, Amex 8431 and Visa debit 5556 each have their own. Discover is declined ("Your card is not supported").
- Customer portal session with our configuration: works (billing.stripe.com).

## 3. Business rules as built

| Rule | Where | Notes |
|---|---|---|
| Rate card = finalized Quote with the three metered prices; Accept creates the subscription | `quote.ts` | Expired or canceled quote is replaced; if Quotes fail, the subscription is created directly (`via: "direct"`). |
| Every delivered sheet = one meter event, identifier `job:{id}:sheet:{no}:rev:{rev}:{meter}` | `index.stripeRecordUsage` (called by Data's deliver flow) | Duplicate identifier = ok. Never throws. |
| Trial: $60 promotional grant "Trial: first 10 sheets", once per card fingerprint | `sync.ensureTrial` | Sandbox scope, see below. |
| Pack: $250 per pack becomes a paid credit grant; the card becomes the invoice default | `sync.ensurePackGrant`, `processCheckoutSession` | Idempotent per Checkout Session. |
| Late sheet: promotional grant on that meter's price if the month is open; credit note (card share) + grant (credit share) if it is invoiced | `index.stripeGrantLateCredit` | Data's deliver flow writes the `credits` row. |
| Trusted tier after the first monthly invoice paid with real money: a card charge, or credits bought in a pack. Free trial and late credits do not count | `sync.trustInvoiceCount`, `reconcileTrust` | Cap $1,000 (`billing_thresholds.amount_gte` 100000), $2,500 after 3 such invoices. |
| Budget: Stripe usage alert on `sheets_taken_off` for this customer, renewed each month; also checked in the app | `alerts.ts`, `billing.setBudget` | |
| Export rule: company, email and a full billing address outside India before any Checkout | `checkout.assertReadyToPay` | Checkout never overwrites the customer's address (no `customer_update`). |

Why the trust rule counts pack credits: a prepaid customer can only queue work their credits cover (Data's submit gate), so their invoices are usually $0. Counting only card charges would almost never promote anyone. Counting the trial would let a free account get $1,000 of post-paid credit.

Trial once per card, sandbox scope: every visitor types the same Stripe test card numbers, so a global "one trial per fingerprint" would refuse every judge after the first. The app gives each browser a random `sl_visitor` cookie (set by the Checkout routes, stored in the session metadata) and refuses the trial when the same card already got it on another account opened in the same browser. Try it: `/start?fresh=1`, save 4242 again, and the feed shows "Free trial refused". With no visitor id (a card added another way) or `TRIAL_CARD_SCOPE=global`, every account counts. The ledger is `stripe_events` rows of type `sheetline.trial_granted` (hidden from the feed); a demo reset removes the workspace's row, so the presenter gets the trial again after a reset.

## 4. HTTP routes (all JSON `{ ok: true, ... }` or `{ ok: false, error, code }`, 401 without a session)

| Route | What it returns |
|---|---|
| `POST /api/quote/accept` | `{ subscriptionId, quoteId, quoteStatus, alreadyAccepted, via }`; idempotent |
| `GET /api/quote/pdf` | the quote PDF inline (`application/pdf`); creates a quote if the workspace has none |
| `POST /api/checkout/setup` `{ returnTo? }` | `{ url, sessionId }` (setup mode) |
| `POST /api/checkout/pack` `{ packs?: 1-10, returnTo? }` | `{ url, sessionId, packs, amountCents }` (payment mode) |
| `POST /api/checkout/complete` `{ sessionId }` | `{ mode, kind, status, paymentStatus, owned, card, trial: { granted, already, reason }, pack: { grantId, amountCents, packs } }`; 404 if the session is not this workspace's |
| `POST /api/portal` | `{ url }` (returns to `/app/billing`) |
| `POST /api/stripe/webhook` | Stripe only; see section 5 |
| `GET /api/billing[?fresh=1]` | `BillingView` plus `clockNow`, `trust { tier, paidInvoices, capCents, rule }`, `credits.stripeAvailableCents`, `credits.accruedCents`, `subscription`, `warnings`, `pending`; invoices carry `label`, `billingReason`, `subtotalCents`, `creditsAppliedCents`. Cached Stripe reads, see section 9; `?fresh=1` drops the cache and waits for everything |
| `POST /api/billing/sync` | `{ workspace, trial, subscription, invoices, grants, errors }`: pull reconciliation with Stripe (`syncWorkspaceFromStripe`): quote, subscription, default card (newest saved card if none is set) and the trial once per card, packs, invoices + trust tier + cap, credit grants and notes. For a late or missing webhook; the e2e test uses it after saving a card server-side |
| `POST /api/billing/budget` `{ sheets }` | `{ alertId, sheets, reason }`; 0 removes the budget |
| `GET /api/demo/clock` | `{ clock: { id, status, frozenTime }, period: { start, end }, clockNow, subscription, lastInvoice, canCloseMonth, reason }` |
| `POST /api/demo/clock` `{ action: "close_month" }` | the same plus `{ closedPeriod, invoice: { number, status, subtotalCents, creditsAppliedCents, totalCents, amountPaidCents, hostedUrl, pdfUrl, lines }, trust, steps: [{ step, atSeconds, detail }], warnings, seconds, finished }`; takes 60-150 s |
| `POST /api/demo/reset` | `{ workspace, clock, clockNow, oldClockDeleted }` |

Checkout returns to the `/app` page the request came from (Referer), else `/app/billing`: success `?checkout=success&session_id={CHECKOUT_SESSION_ID}`, cancel `?checkout=cancel`. The app layout's `CheckoutReturn` then calls `/api/checkout/complete`, so the app is right without webhooks (local dev has no public URL).

Next 16 note: `next.config.ts` has `cacheComponents: true`, and with Cache Components the `runtime` route segment export is not supported ("remove the export even when it is set to `runtime = 'nodejs'`", `node_modules/next/dist/docs/app/guides/migrating-to-cache-components.md`). Node.js is the only runtime there, so the routes export only `maxDuration`.

## 5. Webhook

Endpoint: `https://<domain>/api/stripe/webhook`, API version `2026-11-18.endive`, snapshot payloads. Register it with `npx tsx --conditions=react-server scripts/stripe-webhook.ts https://<domain>`: it creates the endpoint with the list below and writes the signing secret into `.env.local` as `STRIPE_WEBHOOK_SECRET` (never printed). Put the same value in Vercel (`npx vercel env add STRIPE_WEBHOOK_SECRET production`, paste it from `.env.local`) and redeploy.

Events to enable (exactly `WEBHOOK_EVENT_TYPES` in `src/lib/stripe/sync.ts`):

```
checkout.session.completed
checkout.session.expired
quote.finalized
quote.accepted
quote.canceled
customer.updated
customer.subscription.created
customer.subscription.updated
customer.subscription.deleted
invoice.created
invoice.finalized
invoice.paid
invoice.payment_failed
invoice.payment_action_required
invoice.voided
invoice.upcoming
billing.credit_grant.created
billing.credit_grant.updated
credit_note.created
billing.alert.triggered
test_helpers.test_clock.ready
```

Behaviour: the raw body is verified with `stripe.webhooks.constructEvent`; without `STRIPE_WEBHOOK_SECRET` the route answers 500 `webhook_secret_missing` and applies nothing (verification is never skipped); a bad signature is 400. Each event is written once to `stripe_events` with a one-line summary, then applied (idempotent). The route answers within about 8 s; slower work finishes after the response (`after()`); an error inside that window is a 500, so Stripe retries. Events of a customer that is no longer the workspace's (after a reset) are ignored. Without a webhook the app still works: the billing page copies new invoices (and recounts the trust tier) when it refreshes Stripe's invoice list, a background pull copies up to 300 recent events into the feed (every 30 s per workspace, every 5 min once `STRIPE_WEBHOOK_SECRET` is set; 20 s budget; it never holds a response back), the Checkout return page applies the session, and `POST /api/billing/sync` reconciles everything else.

## 6. Month-close runbook for the live demo

Before the demo (once):
1. `npx tsx --conditions=react-server scripts/stripe-housekeeping.ts` lists test clocks; add `--delete` to remove clocks no workspace uses.
2. Webhook registered and `STRIPE_WEBHOOK_SECRET` set on Vercel (section 5). Open `/demo` and check the feed shows events as they happen.
3. Use Chrome (Opera's ad blocker interferes with Checkout).

On stage:
1. `/` > "Try it as Lone Star Drywall" > onboarding: Accept rate card (2-4 s), Save a card with 4242 4242 4242 4242 (trial $60 appears), optionally Buy a pack ($250 of credits).
2. Upload the sample, submit, deliver sheets on `/desk`; mark one job late on `/demo` and deliver it (credit appears).
3. Billing page: usage by meter (ledger and Stripe agree within about a minute), credits, Stripe's invoice preview.
4. `/demo` > Close the month. Expect 60-150 s: up to about 60 s waiting for Stripe to count the last delivered sheets (so none is missed), then about 80 s for the clock. The answer lists each step. Then the invoice is Paid with its hosted link, credits applied, the card charged for the rest.
5. If the month was paid with card money or pack credits, the tier turns Trusted with the $1,000 cap, and the feed shows "Spending cap set". A month paid only by the free trial stays Prepaid; that is the rule.
6. To repeat the demo: `/demo` > Reset (new clock and customer; the old ones are deleted; the trial is available again in this browser).

If something stalls:
- Answer says `finished: false` (the clock still moving): refresh the billing page a minute later; the invoice and tier arrive by webhook or by the billing page's pull.
- Invoice `open` with a warning "The card was not charged": the card needs 3D Secure off-session (4000 0027 6000 3184). Pay from the hosted invoice link, or save 4242 instead.
- "Stripe was still counting sheets": the sheets delivered in the last seconds may miss this invoice. Wait a minute after the last delivery before closing.

## 7. Differences from `context/stripe-billing-playbook.md`

- Usage alerts fire for test-clock customers (playbook: not supported).
- Metered prices on Quotes work; acceptance creates a flexible-mode subscription with no first invoice (playbook: unverified).
- Credit grants created after a Checkout payment work (playbook: undocumented, unverified).
- For clock customers, omit the meter event timestamp; Stripe uses clock time (playbook: unverified 35-day question). Real-time timestamps land in closed periods.
- First monthly invoice of a flexible-mode subscription did include metered lines (playbook gotcha did not appear).
- Credit notes on paid invoices are prorated to the card-paid share, and the refund must equal `post_payment_amount` (not in the playbook).
- Credit balance summary filter rules (scope list must be covered by the grant; `price_type=metered` misses price-scoped grants).
- Trial scope per browser and the "real money" trust rule are product decisions for the sandbox (sections 3).

## 8. Known gaps

- Thin events (`v1.billing.meter.error_report_triggered`) need a separate thin-payload destination; not registered. Meter errors show up as failed usage rows (`stripe_status = failed`) and are re-sent before each month close.
- Threshold (cap) invoices on a frozen test clock appear only when the clock moves; the demo does not reach $1,000 in a month anyway.
- The trust tier never goes back down after a failed payment; a failed invoice shows as open/past due with a warning in the feed.
- Pulling events without a webhook reads the 300 newest account-wide events; with many visitors, older events of one customer can be missed in the feed (state is still correct: invoices, grants and notes are read directly).
- Quote PDF is served from cache as bytes, not streamed from Stripe (Stripe's render time dominates either way).

## 9. Read speed: what is cached and why (12 Dec)

Stripe calls from this sandbox are slow: measured from the dev machine on 12 Dec, a subscription or clock retrieve 0.6-0.7 s, `creditGrants.list` 1.4 s, `invoices.list` 1.8 s, `invoices.createPreview` 2.4 s, the credit balance (scope summary plus one summary per price-scoped grant) up to 5.4 s, one `events.list` page 4-16 s, and the old 300-event feed pull 34 s. `/api/billing` used to make most of these calls on every read (about 8 s) and the feed pull on every read 15 s apart.

Now (`src/lib/stripe/cache.ts`, `reads.ts`, `billing.ts`):
- Every Stripe read behind the pages is kept per workspace with stale-while-revalidate: younger than its TTL, it is served from memory; older, it is served at once and refreshed in the background (`after()`, so Vercel keeps the function alive); with no copy yet, the request waits for it. TTLs: test clock 20 s (2 s while it is advancing), subscription 30 s, credit grants and balances 20 s, Stripe's invoice list and credit notes 30 s, invoice preview 15 s, meter event summaries 15 s.
- Optional pieces (invoice preview, meter summaries, Stripe's invoice list) wait at most 1.2 s on a cold read; the answer then lists them in `pending` and the next poll has them. Until Stripe's invoice list is in, invoices come from our `invoices` table (without credit notes).
- `invalidateBilling(workspaceId)` drops all of a workspace's cached reads on this server instance. It runs on every webhook event, checkout completion, rate card acceptance, budget change, credit grant creation (trial, pack, late credit), pull sync, month close (also right after the clock starts moving) and reset. Other instances catch up within the TTLs. A load that started before an invalidation never writes its old answer (generation counter), and a background invoice sync never writes an old customer's invoices after a reset.
- The event feed is read from `stripe_events` only. The Events API pull runs in the background, at most every 30 s per workspace (every 5 min once `STRIPE_WEBHOOK_SECRET` is set), stops after 20 s, and afterwards reads only events newer than the last pull (minus 5 min).
- The trust count is retried by the invoice-list refresh while a paid monthly invoice still lacks its paid/promotional credit split (Stripe writes the credit balance transactions a little after the invoice is paid), so a month paid with pack credits turns the tier Trusted even if the close-month answer came first.
- Not cached, on purpose: anything that decides money. Submit's prepaid check (`stripeAvailableCreditCents`), deliver (meter events, clock time, late credits), expire and Close the month read Stripe directly.
