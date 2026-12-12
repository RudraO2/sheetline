import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { SiteFooter } from "@/components/site-footer";
import { ButtonA } from "@/components/ui/button";
import { MAINE_ADDENDA, MaineExampleTable, maineBill } from "@/components/pricing/maine-example";
import { PACK, TRIAL_SHEETS } from "@/components/pricing/rate-table";
import { LandingPrices } from "@/components/landing/price-switcher";
import {
  RATE_CARDS,
  REVISED_SHEET_CENTS,
  TAKEOFF_TIERS,
  TRUSTED_CAP_RAISED_CENTS,
  TRUSTED_CAP_START_CENTS,
  formatMoney,
  formatMoneyShort,
  formatUsd,
} from "@/lib/domain/pricing";
import { moneyShort } from "@/lib/client/format";

export const metadata: Metadata = {
  title: { absolute: "Sheetline: drywall takeoffs by Claude, checked by people, billed per sheet" },
};

// Policy from docs/SPEC.md: the spending cap rises after this many paid invoices.
const CAP_RAISE_AFTER_INVOICES = 3;

const FIRST_SHEET = TAKEOFF_TIERS[0].cents;

const SAMPLE_SHEETS = [
  { n: "AE101", t: "First floor plan and details" },
  { n: "AE501", t: "Removal and construction details" },
];

function AddendumBillCard() {
  const a1 = MAINE_ADDENDA[0];
  return (
    <div className="relative rounded-xl border border-line bg-surface shadow-[0_12px_40px_-12px_rgb(16_24_40/0.18)]">
      <div className="border-b border-line px-5 py-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[14px] font-semibold text-ink">Wellness Center Re-Use Renovation</p>
          <span className="rounded-full border border-accent-line bg-accent-soft px-2 py-0.5 text-[12px] font-medium text-accent">
            Addendum {a1.n}
          </span>
        </div>
        <p className="mt-0.5 text-[13px] text-muted">Maine BGS project 3843 · issued {a1.issued}</p>
      </div>
      <div className="px-5 pt-4">
        <p className="text-[12px] font-medium text-muted">The architect wrote</p>
        <blockquote className="mt-1 border-l-2 border-accent pl-3 font-mono text-[13px] text-ink">“{a1.quote}”</blockquote>
      </div>
      <ul className="mt-4 divide-y divide-line border-y border-line">
        {SAMPLE_SHEETS.map((s) => (
          <li key={s.n} className="flex items-center gap-3 px-5 py-2.5">
            <code className="w-14 shrink-0 font-mono text-[13px] font-medium text-ink">{s.n}</code>
            <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">{s.t}</span>
            <span className="hidden text-[12px] text-muted sm:inline">Re-takeoff</span>
            <span className="w-14 text-right font-mono text-[13px] text-ink tabular">{formatUsd(REVISED_SHEET_CENTS)}</span>
          </li>
        ))}
        <li className="flex items-center gap-3 px-5 py-2.5">
          <span className="w-14 shrink-0 font-mono text-[12px] whitespace-nowrap text-muted">+4</span>
          <span className="min-w-0 flex-1 truncate text-[13px] text-muted">GI001–GI003 and AD101: not replaced</span>
          <span className="w-14 text-right font-mono text-[13px] text-ok tabular">{formatMoney(0, "usd")}</span>
        </li>
      </ul>
      <div className="flex items-center justify-between px-5 py-4">
        <span className="text-[13px] font-medium text-ink">Bill for this addendum</span>
        <span className="font-mono text-[18px] font-semibold text-ink tabular">{formatUsd(maineBill(a1.replaced))}</span>
      </div>
    </div>
  );
}

const BILL_STEPS = [
  {
    title: "First takeoff",
    body: `${moneyShort(FIRST_SHEET)} for each sheet that matters for drywall or paint, less past 100 sheets a month. Structural, MEP, civil and cover sheets cost nothing.`,
  },
  {
    title: "Addenda",
    body: `When the architect replaces a sheet, its re-takeoff is ${moneyShort(REVISED_SHEET_CENTS)}. The architect's words sit next to the line, and you can see what moved on the drawing.`,
  },
  {
    title: "Spec-only addenda and late sheets",
    body: `An addendum that only changes specifications costs ${formatMoneyShort(0, "usd")}. A sheet we deliver after the promised time is credited back without you asking.`,
  },
];

const TAKEOFF_STEPS = [
  {
    title: "Claude Sonnet 5.5 does the takeoff",
    body: "As soon as you submit, Claude Sonnet 5.5 reads each drywall and paint sheet: the drawing image plus the door schedule, tags, wall types and notes from the PDF text. It counts doors, frames and rooms and measures linear feet of each partition type and square feet of board.",
  },
  {
    title: "Materials worked out from the quantities",
    body: "Boards, studs, track and paint gallons come from the measured walls and the wall height on the sheet. When the sheet gives no height, the takeoff uses 10 ft and says so on the line.",
  },
  {
    title: "An estimator in India proofreads every sheet",
    body: "Each sheet waits at our desk as Ready for review. An estimator checks every line against the drawing, corrects it with length, area and count tools, and clicks Approve and deliver. Only then are you billed.",
  },
  {
    title: "You see who did what",
    body: "Your job page shows each sheet move from Claude working to Ready for review to Delivered. Delivered lines say who took them off; a line the reviewer changed is marked, and Claude's first number is kept.",
  },
];

const TRUST = [
  {
    title: "New customers prepay",
    body: `Jobs run on prepaid sheet credits: the ${TRIAL_SHEETS}-sheet trial or a ${moneyShort(PACK.priceCents)} pack. If a job's estimate is more than your credits, it waits for a top-up instead of running up a bill.`,
  },
  {
    title: "Then billed after delivery, with a cap",
    body: `After your first paid invoice you are billed monthly for sheets already delivered, with a spending cap of ${moneyShort(TRUSTED_CAP_START_CENTS)} (${formatMoneyShort(RATE_CARDS.gbp.capStartCents, "gbp")} in pounds, ${formatMoneyShort(RATE_CARDS.eur.capStartCents, "eur")} in euros). The cap rises to ${moneyShort(TRUSTED_CAP_RAISED_CENTS)} (${formatMoneyShort(RATE_CARDS.gbp.capRaisedCents, "gbp")}, ${formatMoneyShort(RATE_CARDS.eur.capRaisedCents, "eur")}) after ${CAP_RAISE_AFTER_INVOICES} paid invoices. If a month reaches the cap early, Stripe invoices right away.`,
  },
  {
    title: "A late sheet is credited automatically",
    body: "Every sheet has a promised delivery time. If we deliver after it, the charge comes back on its own, with the reason written on your bill.",
  },
  {
    title: "Every line names the job, sheet and revision",
    body: "You can check each charge against your own PDFs. Lines for revised sheets quote the architect's words from the addendum.",
  },
  {
    title: "A retry can never bill a sheet twice",
    body: "Each charge carries one identifier built from the job, sheet, revision and meter. Stripe and our own ledger both refuse a repeat.",
  },
  {
    title: "You set a monthly budget",
    body: "Pick a number of sheets. When the month passes it, you get an alert before more work is queued.",
  },
];

export default function Landing() {
  return (
    <div className="flex min-h-dvh flex-col bg-surface">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-5">
          <Wordmark />
          <nav aria-label="Sections" className="hidden items-center gap-6 text-[14px] text-muted md:flex">
            <a className="hover:text-ink" href="#takeoff">
              How a sheet is done
            </a>
            <a className="hover:text-ink" href="#bill">
              How the bill works
            </a>
            <a className="hover:text-ink" href="#prices">
              Prices
            </a>
            <a className="hover:text-ink" href="#trust">
              When you pay
            </a>
            <a className="hover:text-ink" href="#who">
              Who it is for
            </a>
          </nav>
          <ButtonA href="/start" variant="primary" size="sm">
            Try it as Lone Star Drywall
          </ButtonA>
        </div>
      </header>

      <main className="flex-1">
        <section className="border-b border-line bg-canvas">
          <div className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-12 px-5 py-14 md:py-20 lg:grid-cols-[1.15fr_0.85fr]">
            <div>
              <p className="text-[14px] font-medium text-accent">Takeoffs for drywall and paint subcontractors anywhere outside India</p>
              <h1 className="mt-3 text-[38px] leading-[1.06] font-semibold tracking-[-0.02em] text-ink md:text-[52px]">
                Drywall takeoffs by Claude, checked by people, billed only for sheets that changed.
              </h1>
              <p className="mt-5 max-w-xl text-[17px] leading-relaxed text-ink-2">
                Upload a plan set. We read each sheet&apos;s number, title and revision from its title block and price only the sheets that
                matter for drywall and paint. Claude Sonnet 5.5 does the takeoff; an estimator in India proofreads every sheet before you
                are billed. When the architect issues an addendum, you pay for the sheets the architect replaced. Nothing else.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <ButtonA href="/start" variant="primary" size="lg" icon={null}>
                  Try it as Lone Star Drywall
                  <ArrowRight className="size-4" aria-hidden />
                </ButtonA>
                <ButtonA href="/start?persona=uk" variant="secondary" size="lg">
                  Try it as a UK contractor
                </ButtonA>
                <ButtonA href="#bill" variant="secondary" size="lg">
                  How the bill works
                </ButtonA>
              </div>
              <p className="mt-5 max-w-xl text-[13px] text-muted">
                Lone Star Drywall is a drywall subcontractor in Austin, Texas, billed in US dollars with quantities in feet and gallons. The
                UK contractor, Northgate Plasterboard in Manchester, is billed in pounds and gets plasterboard takeoffs in metres, square
                metres and litres. Both are fictional. Payments run on a Stripe sandbox: use the test card{" "}
                <span className="font-mono text-ink-2">4242 4242 4242 4242</span>, any future date, any CVC.
              </p>
            </div>
            <AddendumBillCard />
          </div>
        </section>

        <section id="takeoff" className="scroll-mt-16 border-b border-line">
          <div className="mx-auto max-w-6xl px-5 py-16">
            <h2 className="text-[28px] font-semibold tracking-tight text-ink">How a sheet is done</h2>
            <p className="mt-2 max-w-2xl text-[16px] text-ink-2">
              The model does the counting and measuring. A person signs off on every number. Billing waits for the person.
            </p>
            <ol className="mt-10 grid grid-cols-1 gap-8 sm:grid-cols-2 lg:grid-cols-4">
              {TAKEOFF_STEPS.map((s, i) => (
                <li key={s.title} className="border-t-2 border-ink pt-4">
                  <span className="font-mono text-[12px] text-muted">0{i + 1}</span>
                  <h3 className="mt-1 text-[16px] font-semibold text-ink">{s.title}</h3>
                  <p className="mt-2 text-[14px] leading-relaxed text-ink-2">{s.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="bill" className="scroll-mt-16 border-b border-line bg-canvas">
          <div className="mx-auto max-w-6xl px-5 py-16">
            <h2 className="text-[28px] font-semibold tracking-tight text-ink">How the bill works</h2>
            <p className="mt-2 max-w-2xl text-[16px] text-ink-2">
              One price per drawing sheet. The sheet number and revision come from the title block, so every line on your bill points at a
              page you can open in your own PDF.
            </p>
            <ol className="mt-10 grid grid-cols-1 gap-8 md:grid-cols-3">
              {BILL_STEPS.map((s, i) => (
                <li key={s.title} className="border-t-2 border-ink pt-4">
                  <span className="font-mono text-[12px] text-muted">0{i + 1}</span>
                  <h3 className="mt-1 text-[16px] font-semibold text-ink">{s.title}</h3>
                  <p className="mt-2 text-[14px] leading-relaxed text-ink-2">{s.body}</p>
                </li>
              ))}
            </ol>

            <div className="mt-12 rounded-xl border border-line bg-surface">
              <div className="border-b border-line px-5 py-4">
                <h3 className="text-[15px] font-semibold text-ink">A real example: Maine BGS project 3843, wellness center renovation</h3>
                <p className="mt-0.5 text-[13px] text-muted">
                  Six drawing sheets (GI001–GI003, AD101, AE101, AE501) and three addenda, from the State of Maine Bureau of General
                  Services public bid documents. This is the sample set you can upload in the demo.
                </p>
              </div>
              <div className="px-5 py-3">
                <MaineExampleTable />
              </div>
            </div>
          </div>
        </section>

        <section id="prices" className="scroll-mt-16 border-b border-line">
          <div className="mx-auto max-w-6xl px-5 py-16">
            <h2 className="text-[28px] font-semibold tracking-tight text-ink">Prices</h2>
            <p className="mt-2 max-w-2xl text-[16px] text-ink-2">
              Cards only, for customers anywhere outside India. You pay in one of eight currencies: US dollars, British pounds, euros,
              Australian, Canadian, New Zealand and Singapore dollars, or UAE dirhams. The rest of Europe pays in euros and everyone else in
              US dollars. These are the same prices on the Stripe quote you accept before any work starts.
            </p>
            <LandingPrices />
          </div>
        </section>

        <section id="trust" className="scroll-mt-16 border-b border-line bg-canvas">
          <div className="mx-auto max-w-6xl px-5 py-16">
            <h2 className="text-[28px] font-semibold tracking-tight text-ink">When you pay</h2>
            <p className="mt-2 max-w-2xl text-[16px] text-ink-2">
              Credit follows trust. You start on prepaid sheet credits and move to billing after delivery once you have paid an invoice.
            </p>
            <div className="mt-10 grid grid-cols-1 gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
              {TRUST.map((t) => (
                <div key={t.title}>
                  <h3 className="text-[15px] font-semibold text-ink">{t.title}</h3>
                  <p className="mt-1.5 text-[14px] leading-relaxed text-ink-2">{t.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="who" className="scroll-mt-16 border-b border-line">
          <div className="mx-auto max-w-6xl px-5 py-16">
            <h2 className="text-[28px] font-semibold tracking-tight text-ink">Who it is for</h2>
            <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2">
              <div className="rounded-xl border border-line bg-surface p-6">
                <p className="text-[13px] font-medium text-muted">The customer</p>
                <h3 className="mt-1 text-[18px] font-semibold text-ink">Drywall, plasterboard and paint subcontractors outside India</h3>
                <p className="mt-2 text-[14px] leading-relaxed text-ink-2">
                  Owners and estimators at firms that bid 10 to 20 jobs a month and buy takeoffs from outside estimators. You upload plan
                  sets and addenda (tender addenda in the UK) and get quantities back per sheet: wall length by partition type, board
                  area, door counts and paint, in feet and gallons or in metres, square metres and litres. Firms in the US, the UK,
                  Ireland, Canada, Australia, New Zealand, the UAE and Singapore are billed in their own currency.
                </p>
              </div>
              <div className="rounded-xl border border-line bg-surface p-6">
                <p className="text-[13px] font-medium text-muted">Who does the work</p>
                <h3 className="mt-1 text-[18px] font-semibold text-ink">Claude Sonnet 5.5, then our estimating desk in India</h3>
                <p className="mt-2 text-[14px] leading-relaxed text-ink-2">
                  Claude Sonnet 5.5 takes off each sheet as soon as you submit it. Our estimators then proofread it in the browser, line
                  by line against the drawing, with length, area and count tools for anything that needs fixing. If Claude cannot read a
                  sheet, an estimator takes it off by hand. Approving the sheet is the moment you are billed.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section>
          <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-5 py-14 md:flex-row md:items-center">
            <div>
              <h2 className="text-[22px] font-semibold tracking-tight text-ink">Run the whole month in five minutes</h2>
              <p className="mt-1 max-w-2xl text-[15px] text-ink-2">
                Accept the rate card, save a test card, upload the Maine sample and watch Claude take off its sheets. Approve one at the
                estimator desk, then close the month in the demo console. Every billing step is a real call to a Stripe sandbox.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <ButtonA href="/start" variant="primary" size="lg">
                Try it as Lone Star Drywall
              </ButtonA>
              <ButtonA href="/start?persona=uk" variant="secondary" size="lg">
                Try it as a UK contractor
              </ButtonA>
              <Link href="/desk" className="inline-flex h-11 items-center px-2 text-[14px] font-medium text-accent hover:underline">
                Estimator desk
              </Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter className="mx-auto w-full max-w-6xl px-5" />
    </div>
  );
}
