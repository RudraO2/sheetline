"use client";
import { useState, type FormEvent, type ReactNode } from "react";
import { Check, CreditCard, ExternalLink, FileText, Package } from "lucide-react";
import type { WorkspaceView } from "@/lib/types";
import {
  acceptQuote,
  errorMessage,
  patchWorkspace,
  QUOTE_PDF_URL,
  retryStripeSetup,
  startCardSetup,
  startPackCheckout,
} from "@/lib/client/api";
import { revalidate, setCache } from "@/lib/client/use-get";
import { useBilling, useWorkspace } from "@/lib/client/hooks";
import { COUNTRIES, NEEDS_STATE } from "@/lib/client/countries";
import { money, timeOnly } from "@/lib/client/format";
import { PACK_PRICE_CENTS, PACK_SHEETS, TRIAL_CREDIT_CENTS } from "@/lib/domain/pricing";
import { cn } from "@/lib/client/cn";
import { setupState } from "@/components/app/setup";
import { RateTable, TRIAL_SHEETS } from "@/components/pricing/rate-table";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, PageHeader } from "@/components/ui/card";
import { SelectField, TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/states";
import { Chip } from "@/components/ui/chip";

function StepCard({
  n,
  title,
  done,
  description,
  children,
  locked,
}: {
  n: number;
  title: string;
  done: boolean;
  description?: ReactNode;
  children: ReactNode;
  locked?: string | null;
}) {
  return (
    <Card className={cn(locked ? "opacity-90" : "")}>
      <header className="flex items-start gap-4 border-b border-line px-5 py-4">
        <span
          className={cn(
            "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border font-mono text-[13px] font-medium",
            done ? "border-ok bg-ok text-white" : "border-line-strong bg-surface text-ink-2",
          )}
          aria-hidden
        >
          {done ? <Check className="size-4" strokeWidth={3} /> : n}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
            {done ? (
              <Chip tone="ok" dot>
                Done
              </Chip>
            ) : null}
          </div>
          {description ? <div className="mt-0.5 text-[13px] text-muted">{description}</div> : null}
        </div>
      </header>
      <div className="px-5 py-5">
        {locked ? (
          <p className="mb-4 rounded-md border border-line bg-sunken px-3 py-2 text-[13px] text-muted" role="note">
            {locked}
          </p>
        ) : null}
        {children}
      </div>
    </Card>
  );
}

// ---------- Step 1: company and billing address ----------

type AddressDraft = {
  companyName: string;
  contactName: string;
  email: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  postal_code: string;
  country: string;
};

function draftFrom(ws: WorkspaceView): AddressDraft {
  const a = ws.address ?? {};
  return {
    companyName: ws.companyName ?? "",
    contactName: ws.contactName ?? "",
    email: ws.email ?? "",
    line1: a.line1 ?? "",
    line2: a.line2 ?? "",
    city: a.city ?? "",
    state: a.state ?? "",
    postal_code: a.postal_code ?? "",
    country: a.country && a.country !== "IN" ? a.country : "US",
  };
}

function validate(d: AddressDraft): Partial<Record<keyof AddressDraft, string>> {
  const e: Partial<Record<keyof AddressDraft, string>> = {};
  if (!d.companyName.trim()) e.companyName = "Enter the company name that goes on invoices.";
  if (!/^\S+@\S+\.\S+$/.test(d.email.trim())) e.email = "Enter an email address for invoices and receipts.";
  if (!d.line1.trim()) e.line1 = "Enter the street address.";
  if (!d.city.trim()) e.city = "Enter the city.";
  if (NEEDS_STATE.has(d.country) && !d.state.trim()) e.state = "Enter the state or province.";
  if (!d.postal_code.trim()) e.postal_code = "Enter the postal code.";
  if (!d.country || d.country === "IN") e.country = "The billing country must be outside India.";
  return e;
}

function AddressForm({ workspace }: { workspace: WorkspaceView }) {
  const [d, setD] = useState<AddressDraft>(() => draftFrom(workspace));
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [stripeWarning, setStripeWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errors = touched ? validate(d) : {};
  const set = (k: keyof AddressDraft) => (e: { target: { value: string } }) => {
    setD((prev) => ({ ...prev, [k]: e.target.value }));
    setSavedAt(null);
  };

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (Object.keys(validate(d)).length) return;
    setSaving(true);
    setError(null);
    try {
      const res = await patchWorkspace({
        companyName: d.companyName.trim(),
        contactName: d.contactName.trim() || undefined,
        email: d.email.trim(),
        address: {
          line1: d.line1.trim(),
          line2: d.line2.trim() || undefined,
          city: d.city.trim(),
          state: d.state.trim(),
          postal_code: d.postal_code.trim(),
          country: d.country,
        },
      });
      if (res.workspace) setCache("/api/workspace", res);
      else await revalidate("/api/workspace");
      setSavedAt(Date.now());
      setStripeWarning(res.stripeSynced === false ? res.stripeError || "Stripe did not accept the update." : null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField label="Company" value={d.companyName} onChange={set("companyName")} error={errors.companyName} autoComplete="organization" />
        <TextField label="Contact name" value={d.contactName} onChange={set("contactName")} autoComplete="name" hint="Optional" />
        <TextField
          label="Billing email"
          type="email"
          value={d.email}
          onChange={set("email")}
          error={errors.email}
          autoComplete="email"
          wrapClassName="sm:col-span-2"
          hint="Stripe sends invoices and receipts here. In the sandbox no email leaves Stripe."
        />
        <TextField label="Street address" value={d.line1} onChange={set("line1")} error={errors.line1} autoComplete="address-line1" />
        <TextField label="Suite or unit" value={d.line2} onChange={set("line2")} autoComplete="address-line2" hint="Optional" />
        <TextField label="City" value={d.city} onChange={set("city")} error={errors.city} autoComplete="address-level2" />
        <div className="grid grid-cols-2 gap-4">
          <TextField label="State" value={d.state} onChange={set("state")} error={errors.state} autoComplete="address-level1" />
          <TextField label="Postal code" value={d.postal_code} onChange={set("postal_code")} error={errors.postal_code} autoComplete="postal-code" />
        </div>
        <SelectField
          label="Country"
          value={d.country}
          onChange={set("country")}
          error={errors.country}
          autoComplete="country"
          hint="Billing addresses in India are not accepted: this is an export service."
          wrapClassName="sm:col-span-2"
        >
          {COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </SelectField>
      </div>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" loading={saving}>
          Save address
        </Button>
        {savedAt && !stripeWarning ? (
          <span className="text-[13px] text-ok" role="status">
            Saved at {timeOnly(savedAt)}. The Stripe customer is updated too.
          </span>
        ) : null}
      </div>
      {savedAt && stripeWarning ? (
        <Notice tone="warn" title={`Saved here at ${timeOnly(savedAt)}, but not in Stripe yet`}>
          {stripeWarning} Save again to retry.
        </Notice>
      ) : null}
    </form>
  );
}

// ---------- Step 2: rate card (Stripe quote) ----------

function RateCardStep({ workspace, locked }: { workspace: WorkspaceView; locked: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acceptedSub, setAcceptedSub] = useState<string | null>(null);
  const accepted = workspace.quote?.status === "accepted" || !!workspace.subscriptionId || !!acceptedSub;
  const subscriptionId = workspace.subscriptionId ?? acceptedSub;

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const res = await acceptQuote();
      setAcceptedSub(res.subscriptionId ?? null);
      await revalidate("/api/workspace");
      // quote.accepted arrives by webhook a moment later and flips the workspace to active.
      window.setTimeout(() => void revalidate("/api/workspace"), 2500);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-line px-4 py-1">
        <RateTable />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
        <a
          href={QUOTE_PDF_URL}
          target="_blank"
          rel="noopener"
          className="inline-flex items-center gap-1.5 font-medium text-accent hover:underline"
        >
          <FileText className="size-4" aria-hidden />
          Open the Stripe quote (PDF)
          <ExternalLink className="size-3.5" aria-hidden />
        </a>
        {workspace.quote?.id ? (
          <span className="text-muted">
            Quote <code className="font-mono text-ink-2">{workspace.quote.id}</code>
            {workspace.quote.status ? ` · ${workspace.quote.status}` : ""}
          </span>
        ) : (
          <span className="text-muted">No quote on this workspace yet.</span>
        )}
      </div>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {accepted ? (
        <Notice tone="ok" title="Rate card accepted">
          Stripe turned the quote into your monthly subscription
          {subscriptionId ? (
            <>
              {" "}
              <code className="font-mono">{subscriptionId}</code>
            </>
          ) : null}
          . Sheets are metered against these prices from now on.
        </Notice>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={accept} loading={busy} disabled={locked || !workspace.quote?.id}>
            Accept rate card
          </Button>
          <span className="text-[13px] text-muted">Accepting creates the subscription. Nothing is charged now.</span>
        </div>
      )}
    </div>
  );
}

// ---------- Step 3: payment method or prepaid pack ----------

function PaymentStep({ workspace, locked }: { workspace: WorkspaceView; locked: boolean }) {
  const { billing } = useBilling();
  const [busy, setBusy] = useState<"setup" | "pack" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function go(kind: "setup" | "pack") {
    setBusy(kind);
    setError(null);
    try {
      const { url } = kind === "setup" ? await startCardSetup() : await startPackCheckout(1);
      window.location.assign(url);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      {workspace.card?.last4 ? (
        <Notice tone="ok" title={`${workspace.card.brand ? workspace.card.brand[0].toUpperCase() + workspace.card.brand.slice(1) : "Card"} ending ${workspace.card.last4} is saved`}>
          {workspace.trialGranted
            ? `Your ${TRIAL_SHEETS} free trial sheets (${money(TRIAL_CREDIT_CENTS)} of promotional credit) are added.`
            : "This card already used its trial on another account, so no trial credit was added."}{" "}
          Prepaid sheet credits available now: <span className="font-mono font-medium">{billing ? money(billing.credits.availableCents) : "–"}</span>.
        </Notice>
      ) : null}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="flex flex-col rounded-lg border border-line p-4">
          <div className="flex items-center gap-2 text-ink">
            <CreditCard className="size-4 text-accent" aria-hidden />
            <h3 className="text-[14px] font-semibold">Start with {TRIAL_SHEETS} free sheets: save a card</h3>
          </div>
          <p className="mt-2 flex-1 text-[13px] text-ink-2">
            Save a card on Stripe Checkout. We add {money(TRIAL_CREDIT_CENTS)} of promotional sheet credits, once per card. Nothing is
            charged today; later sheets are billed to this card.
          </p>
          <Button className="mt-4 self-start" variant="primary" onClick={() => go("setup")} loading={busy === "setup"} disabled={locked || busy !== null}>
            {workspace.card?.last4 ? "Replace the saved card" : "Save a card"}
          </Button>
        </div>
        <div className="flex flex-col rounded-lg border border-line p-4">
          <div className="flex items-center gap-2 text-ink">
            <Package className="size-4 text-accent" aria-hidden />
            <h3 className="text-[14px] font-semibold">
              Buy a {PACK_SHEETS}-sheet pack for {money(PACK_PRICE_CENTS)}
            </h3>
          </div>
          <p className="mt-2 flex-1 text-[13px] text-ink-2">
            Paid once on Stripe Checkout. It becomes {money(PACK_PRICE_CENTS)} of prepaid sheet credits, used against your sheet charges
            before your card is.
          </p>
          <Button className="mt-4 self-start" onClick={() => go("pack")} loading={busy === "pack"} disabled={locked || busy !== null}>
            Buy a pack
          </Button>
        </div>
      </div>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <p className="text-[12px] text-muted">
        Sandbox test cards: <span className="font-mono text-ink-2">4242 4242 4242 4242</span> (no extra step),{" "}
        <span className="font-mono text-ink-2">4000 0027 6000 3184</span> (asks for 3D Secure). Any future date, any CVC.
      </p>
    </div>
  );
}

/** Shown when /start could not create the Stripe customer, test clock and quote. */
function StripeSetupRetry() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function retry() {
    setBusy(true);
    setError(null);
    try {
      const res = await retryStripeSetup();
      setCache("/api/workspace", { workspace: res.workspace });
      await Promise.all([revalidate("/api/workspace"), revalidate("/api/billing")]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Notice
      tone="bad"
      title="Billing setup with Stripe did not finish"
      className="mb-6 max-w-4xl"
      action={
        <Button variant="primary" size="sm" onClick={retry} loading={busy}>
          Retry billing setup
        </Button>
      }
    >
      We create a Stripe customer, a test clock and your rate card quote when you start. That call failed, so nothing below can be
      billed yet. Your workspace is saved.
      {error ? <span className="mt-1.5 block font-medium">{error}</span> : null}
    </Notice>
  );
}

export function Onboarding() {
  const { workspace } = useWorkspace();
  const { billing } = useBilling();
  if (!workspace) return null;
  const s = setupState(workspace, billing);
  return (
    <>
      {!workspace.stripeCustomerId ? <StripeSetupRetry /> : null}
      <PageHeader
        title="Account setup"
        description="Three steps before the first job: who we bill, the prices you agree to, and how you pay."
        actions={
          s.complete ? (
            <ButtonLink href="/app/jobs/new" variant="primary">
              Create your first job
            </ButtonLink>
          ) : null
        }
      />
      <div className="grid max-w-4xl grid-cols-1 gap-6">
        <StepCard
          n={1}
          title="Company and billing address"
          done={s.addressDone}
          description="Stripe needs a full billing address outside India before any payment. It also goes on every invoice."
        >
          <AddressForm key={workspace.id} workspace={workspace} />
        </StepCard>
        <StepCard
          n={2}
          title="Rate card"
          done={s.quoteDone}
          description="Three metered prices and the things that cost nothing. This is a Stripe quote; accepting it starts your subscription."
          locked={!s.addressDone ? "Save the billing address first. The quote is addressed to it." : null}
        >
          <RateCardStep workspace={workspace} locked={!s.addressDone} />
        </StepCard>
        <StepCard
          n={3}
          title="Payment"
          done={s.paymentDone}
          description="New customers start on prepaid sheet credits. After your first paid invoice you move to billing after delivery."
          locked={!s.addressDone || !s.quoteDone ? "Save the address and accept the rate card first." : null}
        >
          <PaymentStep workspace={workspace} locked={!s.addressDone || !s.quoteDone} />
        </StepCard>
      </div>
    </>
  );
}
