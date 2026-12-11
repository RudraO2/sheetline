# Build status (lead's handoff note)

Last updated: 11 Dec 2026, evening IST.

## Done
- Idea locked as Sheetline (refined takeoffs). Spec: `docs/SPEC.md`.
- Next.js 16 scaffold, all dependencies installed, shared types/contracts, pricing module, DB client, session helper.
- Supabase project `sheetline` (ref aiaxhyqvmjmgxqjbjxrl, ap-south-1): migrations 001 and 002 applied, storage buckets `plans` and `renders`.
- `.env.local` holds Stripe, Gemini, Supabase and session secrets (gitignored, never commit).
- Maine BGS 3843 sample set in `public/samples/maine-3843/`, 3809 in `demo-data/`.

## In progress (as of 11 Dec, night)
Agents were restarted several times (network drop, then account usage limits). Their code is committed after each stop. State by area:
- Stripe: library done (`src/lib/stripe/*`, sync rules, catalog created by `scripts/stripe-setup.ts`). Still to check/finish: route handlers in `src/app/api/{quote,checkout,portal,stripe,billing,demo}/`, `docs/stripe.md` from `scripts/stripe-verify.ts`.
- Engine: PDF heuristics, diff, takeoff math done (`src/lib/pdf/*`, `src/lib/takeoff/*`). Still to finish: `src/lib/ai/index.ts` (was a stub), `/api/ai/assist`, `scripts/pdf-fixtures.ts` + `src/fixtures/maine-3843.json` + renders, `docs/engine.md`.
- Data: DB layer and routes for workspace/jobs/sets/sheets/uploads/desk done. Still to finish: full HTTP flow test, `docs/data.md`.
- UI: landing, onboarding, dashboard, jobs, addenda, billing done; desk started (`src/app/desk/layout.tsx`, seat header). Still to finish: `/desk`, `/desk/sheets/[id]` takeoff workspace, `/demo` console, full click-through.
To resume: read this file, `docs/SPEC.md`, `git log`, then relaunch one agent per unfinished area with "continue from files on disk".

## Next (lead)
1. User runs `npx vercel login`; deploy to Vercel (region bom1, `vercel.json`), set env vars there.
2. Register the Stripe webhook endpoint `https://<domain>/api/stripe/webhook` (event list in `docs/stripe.md`), put `STRIPE_WEBHOOK_SECRET` in Vercel env and `.env.local`.
3. End-to-end QA of the 9-step demo flow on the live link with test card 4242 4242 4242 4242.
4. Public GitHub repo (only the user as author, no AI trailers), README, one-page write-up, optional 2-3 min video, demo script and judge Q&A.
