import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { ButtonA } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/card";
import { MaineExampleTable } from "@/components/pricing/maine-example";
import { PACK, TRIAL_SHEETS } from "@/components/pricing/rate-table";
import { LandingPrices } from "@/components/landing/price-switcher";
import { SheetStory } from "@/components/landing/sheet-story";
import { Reveal } from "@/components/landing/reveal";
import {
  RATE_CARDS,
  REVISED_SHEET_CENTS,
  TAKEOFF_TIERS,
  TRUSTED_CAP_RAISED_CENTS,
  TRUSTED_CAP_START_CENTS,
  formatMoneyShort,
} from "@/lib/domain/pricing";
import { moneyShort } from "@/lib/client/format";

export const metadata: Metadata = {
  title: { absolute: "Sheetline: drywall takeoffs, billed only for sheets that changed" },
};

const REPO = "https://github.com/RudraO2/sheetline";

// Policy from docs/SPEC.md: the spending cap rises after this many paid invoices.
const CAP_RAISE_AFTER_INVOICES = 3;
const FIRST_SHEET = TAKEOFF_TIERS[0].cents;

// Measured on public Maine BGS bid documents; see README "Tested on" and docs/engine.md.
const PROOF = [
  { big: "11/11", body: "sheet numbers, titles, revisions and trade calls read right on Maine BGS project 3843" },
  { big: "5/5", body: "architect quotes taken word for word from the addendum letters" },
  { big: "37 s", body: "from submit to all 10 sheets of Maine BGS 3809 ready for review on the live site" },
  { big: "$0", body: "for an addendum that only changes the specs, and for any sheet we deliver late" },
];

const BILL_STEPS = [
  {
    k: moneyShort(FIRST_SHEET),
    title: "First takeoff",
    body: "For each sheet that matters for drywall or paint, less past 100 sheets a month. Structural, MEP, civil and cover sheets cost nothing.",
  },
  {
    k: moneyShort(REVISED_SHEET_CENTS),
    title: "A replaced sheet",
    body: "When the architect reissues a sheet, its re-takeoff is half price. The architect's words sit next to the line, and you can see what moved.",
  },
  {
    k: formatMoneyShort(0, "usd"),
    title: "Specs-only addenda and late sheets",
    body: "An addendum that changes no drawing costs nothing. A sheet delivered after its promised time is credited back without you asking.",
  },
];

const TRUST = [
  {
    title: "New customers prepay",
    body: `Jobs run on prepaid sheet credits: the ${TRIAL_SHEETS}-sheet trial or a ${moneyShort(PACK.priceCents)} pack. If a job's estimate is more than your credits, it waits for a top-up instead of running up a bill.`,
  },
  {
    title: "Then billed after delivery, with a cap",
    body: `After your first paid invoice you are billed monthly for sheets already delivered, capped at ${moneyShort(TRUSTED_CAP_START_CENTS)} (${formatMoneyShort(RATE_CARDS.gbp.capStartCents, "gbp")}, ${formatMoneyShort(RATE_CARDS.eur.capStartCents, "eur")}). The cap rises to ${moneyShort(TRUSTED_CAP_RAISED_CENTS)} after ${CAP_RAISE_AFTER_INVOICES} paid invoices.`,
  },
  {
    title: "A late sheet is credited automatically",
    body: "Every sheet has a promised delivery time. If we miss it, the charge comes back on its own, with the reason written on your bill.",
  },
  {
    title: "Every line names the job, sheet and revision",
    body: "You can check each charge against your own PDFs. Lines for replaced sheets quote the architect's words from the addendum.",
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

function TryButtons() {
  return (
    <>
      <ButtonA href="/start" size="lg" className="h-10 bg-[#5b7cff] px-4 text-white hover:bg-[#6d8bff] sm:h-11 sm:px-5">
        <span className="sm:hidden">Try the US demo</span>
        <span className="hidden sm:inline">Try it as Lone Star Drywall</span>
        <ArrowRight className="size-4" aria-hidden />
      </ButtonA>
      <ButtonA href="/start?persona=uk" size="lg" className="h-10 border border-white/20 bg-white/[0.04] px-4 text-white hover:bg-white/10 sm:h-11 sm:px-5">
        <span className="sm:hidden">UK demo</span>
        <span className="hidden sm:inline">Try it as a UK contractor</span>
      </ButtonA>
    </>
  );
}

function SectionHead({ eyebrow, title, children }: { eyebrow: string; title: string; children?: React.ReactNode }) {
  return (
    <Reveal>
      <p className="font-mono text-[12px] tracking-wide text-accent uppercase">{eyebrow}</p>
      <h2 className="mt-3 max-w-3xl text-[32px] leading-[1.06] font-semibold tracking-[-0.03em] text-ink md:text-[44px]">{title}</h2>
      {children ? <p className="mt-4 max-w-2xl text-[16px] leading-relaxed text-ink-2 md:text-[17px]">{children}</p> : null}
    </Reveal>
  );
}

export default function Landing() {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas">
      <header className="fixed inset-x-0 top-0 z-40 border-b border-white/[0.08] bg-[#0f1218]/80 text-white backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-4 px-4 md:px-6">
          <Wordmark tone="dark" />
          <nav aria-label="Sections" className="hidden items-center gap-7 text-[14px] text-white/60 md:flex">
            <a className="transition-colors hover:text-white" href="#story">
              How it works
            </a>
            <a className="transition-colors hover:text-white" href="#bill">
              The bill
            </a>
            <a className="transition-colors hover:text-white" href="#prices">
              Prices
            </a>
            <a className="transition-colors hover:text-white" href="#who">
              Who it is for
            </a>
            <Link className="transition-colors hover:text-white" href="/desk">
              Estimator desk
            </Link>
          </nav>
          <ButtonA href="/start" size="sm" className="bg-white text-[#0f1218] hover:bg-white/90">
            Try the demo
          </ButtonA>
        </div>
      </header>

      <main className="flex-1">
        <a
          href="#bill"
          className="sr-only z-50 rounded-md bg-ink px-3 py-2 text-white focus:not-sr-only focus:fixed focus:top-16 focus:left-4"
        >
          Skip the story
        </a>
        <div id="story">
          <SheetStory actions={<TryButtons />} />
        </div>

        {/* Proof */}
        <section className="bg-[#0f1218] text-white">
          <div className="mx-auto grid max-w-[1200px] grid-cols-2 border-t border-white/10 px-5 md:grid-cols-4">
            {PROOF.map((x, i) => (
              <Reveal
                key={x.big}
                delay={i * 80}
                className={`border-white/10 px-2 py-8 md:px-6 md:py-12 ${i % 2 === 1 ? "border-l pl-5" : ""} ${i > 0 ? "md:border-l md:pl-6" : ""} ${i > 1 ? "border-t md:border-t-0" : ""}`}
              >
                <p className="font-mono text-[32px] font-semibold tracking-tight text-white md:text-[44px]">{x.big}</p>
                <p className="mt-2 text-[13px] leading-snug text-white/55 md:text-[14px]">{x.body}</p>
              </Reveal>
            ))}
          </div>
          <p className="mx-auto max-w-[1200px] px-5 pb-10 text-[12px] text-white/35 md:px-11">
            Tested on public bid documents from the State of Maine Bureau of General Services.
          </p>
        </section>

        {/* The bill */}
        <section id="bill" className="scroll-mt-14">
          <div className="mx-auto max-w-[1200px] px-5 py-24 md:py-32">
            <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-[1fr_1fr] lg:gap-20">
              <div>
                <SectionHead eyebrow="The bill" title="One price per drawing sheet. Nothing for the ones that did not change.">
                  The sheet number and revision come from the title block, so every line on your bill points at a page you can open in your
                  own PDF.
                </SectionHead>
                <ol className="mt-10 space-y-3">
                  {BILL_STEPS.map((s, i) => (
                    <Reveal as="li" key={s.title} delay={i * 90}>
                      <div className="group flex gap-5 rounded-2xl border border-line bg-surface p-5 transition-[transform,box-shadow] duration-300 hover:-translate-y-0.5 hover:shadow-[var(--shadow-pop)]">
                        <span className="w-16 shrink-0 font-mono text-[26px] font-semibold tracking-tight text-ink">{s.k}</span>
                        <div>
                          <h3 className="text-[15px] font-semibold text-ink">{s.title}</h3>
                          <p className="mt-1 text-[14px] leading-relaxed text-ink-2">{s.body}</p>
                        </div>
                      </div>
                    </Reveal>
                  ))}
                </ol>
              </div>
              <Reveal delay={120} className="relative">
                <div className="overflow-hidden rounded-[28px] border border-line bg-[#f4f3f0]">
                  <Image
                    src="/landing/illus/addendum.png"
                    alt="A stack of eight drawing sheets with four lifted out and outlined in blue, next to the addendum letter that replaced them."
                    width={1200}
                    height={900}
                    sizes="(min-width: 1024px) 560px, 100vw"
                    className="h-auto w-full"
                  />
                </div>
                <p className="mt-3 text-center text-[13px] text-muted">Only the sheets the architect replaced go back on the bill.</p>
              </Reveal>
            </div>

            <Reveal className="mt-14">
              <Disclosure summary="See a second real example: Maine BGS project 3843, wellness center renovation" hint="3 addenda">
                <p className="mb-3 text-[13px] text-muted">
                  Six drawing sheets (GI001–GI003, AD101, AE101, AE501) and three addenda, from the State of Maine Bureau of General
                  Services public bid documents.
                </p>
                <MaineExampleTable />
              </Disclosure>
            </Reveal>
          </div>
        </section>

        {/* Prices */}
        <section id="prices" className="scroll-mt-14 border-y border-line bg-[#efede7]">
          <div className="mx-auto max-w-[1200px] px-5 py-24 md:py-32">
            <SectionHead eyebrow="Prices" title="The same numbers you accept on the Stripe quote.">
              Cards only, for customers outside India, billed in your own currency: USD, GBP, EUR, AUD, CAD, NZD, SGD or AED.
            </SectionHead>
            <Reveal delay={100}>
              <LandingPrices />
            </Reveal>
          </div>
        </section>

        {/* Who */}
        <section id="who" className="scroll-mt-14">
          <div className="mx-auto max-w-[1200px] px-5 py-24 md:py-32">
            <SectionHead eyebrow="Who it is for" title="Subcontractors who bid a lot, and the people who check the numbers." />
            <div className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-2">
              {[
                {
                  img: "/landing/illus/contractor.png",
                  alt: "A drywall subcontractor's site office with drawing sets, a laptop, a hard hat and gypsum boards.",
                  k: "The customer",
                  h: "Drywall, plasterboard and paint subcontractors outside India",
                  b: "Owners and estimators at firms that bid 10 to 20 jobs a month and buy takeoffs from outside estimators. Upload plan sets and addenda, get quantities back per sheet: wall length by partition type, board area, doors and paint, in feet and gallons or metres and litres.",
                },
                {
                  img: "/landing/illus/estimator-desk.png",
                  alt: "An estimator in India at a desk, checking a floor plan next to a table of quantities.",
                  k: "Who does the work",
                  h: "Claude Sonnet 5.5, then our estimating desk in India",
                  b: "Claude takes off each sheet as soon as you submit it. Our estimators proofread it line by line against the drawing, with length, area and count tools for anything that needs fixing. If Claude cannot read a sheet, a person takes it off by hand.",
                },
              ].map((c, i) => (
                <Reveal key={c.k} delay={i * 120}>
                  <article className="group h-full overflow-hidden rounded-[28px] border border-line bg-surface transition-shadow duration-300 hover:shadow-[var(--shadow-pop)]">
                    <div className="overflow-hidden border-b border-line bg-[#f4f3f0]">
                      <Image
                        src={c.img}
                        alt={c.alt}
                        width={1200}
                        height={900}
                        sizes="(min-width: 768px) 560px, 100vw"
                        className="aspect-[4/3] h-auto w-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.03]"
                      />
                    </div>
                    <div className="p-6 md:p-8">
                      <p className="text-[13px] font-medium text-muted">{c.k}</p>
                      <h3 className="mt-1 text-[20px] leading-snug font-semibold tracking-tight text-ink">{c.h}</h3>
                      <p className="mt-3 text-[15px] leading-relaxed text-ink-2">{c.b}</p>
                    </div>
                  </article>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        {/* Trust */}
        <section id="trust" className="scroll-mt-14 border-t border-line bg-[#efede7]">
          <div className="mx-auto max-w-[1200px] px-5 py-24 md:py-32">
            <SectionHead eyebrow="When you pay" title="Credit follows trust.">
              New customers prepay. Customers who have paid a month are billed after delivery, with a cap Stripe enforces.
            </SectionHead>
            <div className="mt-12 grid grid-cols-1 gap-px overflow-hidden rounded-[24px] border border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
              {TRUST.map((t, i) => (
                <Reveal key={t.title} delay={(i % 3) * 80} className="bg-surface p-6 md:p-8">
                  <span className="font-mono text-[12px] text-faint">0{i + 1}</span>
                  <h3 className="mt-2 text-[16px] font-semibold text-ink">{t.title}</h3>
                  <p className="mt-2 text-[14px] leading-relaxed text-ink-2">{t.body}</p>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        {/* Final call */}
        <section className="px-4 pb-6 md:px-6">
          <Reveal className="mx-auto max-w-[1392px] overflow-hidden rounded-[32px] bg-ink text-white">
            <div className="grid grid-cols-1 items-center gap-10 px-6 py-16 md:px-14 md:py-20 lg:grid-cols-[1.3fr_1fr]">
              <div>
                <Image src="/brand/logo-icon.svg" alt="" width={56} height={56} className="rounded-[14px] ring-1 ring-white/15" />
                <h2 className="mt-6 text-[32px] leading-[1.06] font-semibold tracking-[-0.03em] md:text-[48px]">
                  Run a whole month in five minutes.
                </h2>
                <p className="mt-4 max-w-xl text-[16px] leading-relaxed text-white/70">
                  Accept the rate card, save a test card, upload the Maine sample and watch Claude take off its sheets. Approve one at the
                  estimator desk, then close the month in the demo console. Every billing step is a real call to a Stripe sandbox.
                </p>
                <div className="mt-8 flex flex-wrap gap-3">
                  <ButtonA href="/start" size="lg" className="bg-white text-ink hover:bg-white/90">
                    Try it as Lone Star Drywall
                    <ArrowRight className="size-4" aria-hidden />
                  </ButtonA>
                  <ButtonA href="/start?persona=uk" size="lg" className="border border-white/20 bg-transparent text-white hover:bg-white/10">
                    Try it as a UK contractor
                  </ButtonA>
                </div>
              </div>
              <ol className="space-y-3 text-[14px]">
                {[
                  "Accept the Stripe quote with three metered prices",
                  "Save 4242 4242 4242 4242 in Stripe Checkout",
                  "Submit the 8-sheet Maine sample: $48 on trial credits",
                  "Approve a sheet: one meter event lands in Stripe",
                  "Add Addendum 4: $12 for four replaced sheets",
                  "Close the month on a test clock: invoice paid",
                ].map((s, i) => (
                  <li key={s} className="flex items-center gap-4 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3">
                    <span className="font-mono text-[12px] text-white/45">0{i + 1}</span>
                    <span className="text-white/85">{s}</span>
                  </li>
                ))}
              </ol>
            </div>
          </Reveal>
        </section>
      </main>

      <footer className="mx-auto w-full max-w-[1440px] px-5 py-10 md:px-8">
        <div className="flex flex-col gap-8 md:flex-row md:items-start md:justify-between">
          <div className="max-w-sm">
            <Wordmark />
            <p className="mt-3 text-[13px] leading-relaxed text-muted">
              Drywall and paint takeoffs by Claude, checked by people in India, billed per sheet on Stripe.
            </p>
          </div>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-x-12 gap-y-2 text-[13px] sm:grid-cols-3">
            <Link className="text-ink-2 hover:text-ink" href="/start">
              Try the demo
            </Link>
            <Link className="text-ink-2 hover:text-ink" href="/desk">
              Estimator desk
            </Link>
            <Link className="text-ink-2 hover:text-ink" href="/demo">
              Demo console
            </Link>
            <a className="text-ink-2 hover:text-ink" href="#prices">
              Prices
            </a>
            <a className="text-ink-2 hover:text-ink" href={REPO} target="_blank" rel="noreferrer">
              Source on GitHub
            </a>
            <a className="text-ink-2 hover:text-ink" href="https://www.maine.gov/dafs/bgs/node/42" target="_blank" rel="noreferrer">
              Maine BGS bid documents
            </a>
          </nav>
        </div>
        <p className="mt-10 border-t border-line pt-5 text-[12px] text-muted">
          Sandbox demo. Test cards only. Sample drawings: State of Maine Bureau of General Services public bid documents.
        </p>
      </footer>
    </div>
  );
}
