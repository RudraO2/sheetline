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
import { COUNTRIES, PINNED_COUNTRY_COUNT, addressFormat, currencyForCountry, tradeWords } from "@/lib/client/countries";
import { postalOptional } from "@/lib/domain/locale";
import { timeOnly } from "@/lib/client/format";
import { CURRENCY_NAMES, PACK_SHEETS, TRIAL_SHEETS, formatMoney, rateCard, toCurrency } from "@/lib/domain/pricing";
import { cn } from "@/lib/client/cn";
import { setupState } from "@/components/app/setup";
import { RateTable } from "@/components/pricing/rate-table";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, PageHeader } from "@/components/ui/card";
import { SelectField, TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/states";

type StepMode = "open" | "done" | "upcoming";

/**
 * One setup step. Only the step being worked on is open; a finished step folds to a one-line summary with an Edit link,
 * and a later step shows only its title until the earlier ones are done.
 */
function StepCard({
  n,
  title,
  mode,
  done,
  description,
  summary,
  waiting,
  onEdit,
  onClose,
  children,
}: {
  n: number;
  title: string;
  mode: StepMode;
  done: boolean;
  description?: ReactNode;
  /** One line shown when the step is finished and folded. */
  summary?: ReactNode;
  /** Shown on a later step: what has to happen first. */
  waiting?: string;
  onEdit?: () => void;
  /** Set when a finished step was opened again: folds it back. */
  onClose?: () => void;
  children: ReactNode;
}) {
  const open = mode === "open";
  return (
    <Card className={cn(mode === "upcoming" && "bg-surface/60 shadow-none")}>
      <header className={cn("flex items-start gap-4 px-5 py-4", open && "border-b border-line")}>
        <span
          className={cn(
            "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border font-mono text-[13px] font-medium",
            done ? "border-ok bg-ok text-white" : open ? "border-accent bg-accent text-white" : "border-line-strong bg-surface text-muted",
          )}
          aria-hidden
        >
          {done ? <Check className="size-4" strokeWidth={3} /> : n}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className={cn("text-[15px] font-semibold", mode === "upcoming" ? "text-muted" : "text-ink")}>{title}</h2>
          {open && description ? <div className="mt-0.5 text-[13px] text-muted">{description}</div> : null}
          {mode === "done" && summary ? <div className="mt-0.5 truncate text-[13px] text-ink-2">{summary}</div> : null}
          {mode === "upcoming" && waiting ? <div className="mt-0.5 text-[13px] text-faint">{waiting}</div> : null}
        </div>
        {mode === "done" && onEdit ? (
          <button type="button" onClick={onEdit} className="mt-0.5 shrink-0 text-[13px] font-medium text-accent hover:underline">
            Edit
          </button>
        ) : null}
        {open && onClose ? (
          <button type="button" onClick={onClose} className="mt-0.5 shrink-0 text-[13px] font-medium text-ink-2 hover:text-ink">
            Close
          </button>
        ) : null}
      </header>
      {open ? <div className="px-5 py-5">{children}</div> : null}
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
  const f = addressFormat(d.country);
  if (!d.companyName.trim()) e.companyName = "Enter the company name that goes on invoices.";
  if (!/^\S+@\S+\.\S+$/.test(d.email.trim())) e.email = "Enter an email address for invoices and receipts.";
  if (!d.line1.trim()) e.line1 = "Enter the street address.";
  if (!d.city.trim()) e.city = `Enter the ${f.cityLabel.toLowerCase()}.`;
  if (!f.stateHidden && f.stateRequired && !d.state.trim()) e.state = `Enter the ${f.stateLabel.toLowerCase()}.`;
  if (!f.postalHidden && !postalOptional(d.country) && !d.postal_code.trim()) e.postal_code = `Enter the ${f.postalLabel.toLowerCase()}.`;
  if (!d.country || d.country === "IN") e.country = "The billing country must be outside India.";
  return e;
}

const currencyLabel = (c: string) => `${CURRENCY_NAMES[toCurrency(c)]} (${toCurrency(c).toUpperCase()})`;

function AddressForm({ workspace }: { workspace: WorkspaceView }) {
  const [d, setD] = useState<AddressDraft>(() => draftFrom(workspace));
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [stripeWarning, setStripeWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errors = touched ? validate(d) : {};
  const set = (k: keyof AddressDraft) => (e: { target: { value: string } }) => {
    const v = e.target.value;
    // State and postal code are written differently in every country: start them empty after a country change.
    setD((prev) => (k === "country" && v !== prev.country ? { ...prev, country: v, state: "", postal_code: "" } : { ...prev, [k]: v }));
    setSavedAt(null);
  };

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (Object.keys(validate(d)).length) return;
    setSaving(true);
    setError(null);
    try {
      const f = addressFormat(d.country);
      const res = await patchWorkspace({
        companyName: d.companyName.trim(),
        contactName: d.contactName.trim() || undefined,
        email: d.email.trim(),
        address: {
          line1: d.line1.trim(),
          line2: d.line2.trim() || undefined,
          city: d.city.trim(),
          state: f.stateHidden ? "" : d.state.trim(),
          postal_code: f.postalHidden ? "" : d.postal_code.trim(),
          country: d.country,
        },
      });
      if (res.workspace) setCache("/api/workspace", res);
      else await revalidate("/api/workspace");
      if (res.currencyChanged) await revalidate("/api/billing");
      setSavedAt(Date.now());
      setStripeWarning(res.stripeSynced === false ? res.stripeError || "Stripe did not accept the update." : null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const f = addressFormat(d.country);
  // Stripe fixes a customer's currency at the first subscription, so after the rate card is accepted it stays.
  const currencyLocked = !!workspace.subscriptionId;
  const nextCurrency = currencyForCountry(d.country);
  const currencyWillChange = !currencyLocked && nextCurrency !== toCurrency(workspace.currency);
  const cityField = (
    <TextField key="city" label={f.cityLabel} value={d.city} onChange={set("city")} error={errors.city} autoComplete="address-level2" />
  );
  const stateField = f.stateHidden ? null : (
    <TextField
      key="state"
      label={f.stateLabel}
      value={d.state}
      onChange={set("state")}
      error={errors.state}
      autoComplete="address-level1"
    />
  );
  const postalField = f.postalHidden ? null : (
    <TextField
      key="postal"
      label={f.postalLabel}
      value={d.postal_code}
      onChange={set("postal_code")}
      error={errors.postal_code}
      autoComplete="postal-code"
      placeholder={f.postalPlaceholder || undefined}
    />
  );
  const placeRow = f.order
    .map((k) => (k === "city" ? cityField : k === "state" ? stateField : postalField))
    .filter((x) => x !== null);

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
        <SelectField
          label="Country"
          value={d.country}
          onChange={set("country")}
          error={errors.country}
          autoComplete="country"
          hint="Any country except India: this is an export service, and Stripe India needs a billing address outside India."
          wrapClassName="sm:col-span-2"
        >
          {COUNTRIES.slice(0, PINNED_COUNTRY_COUNT).map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
          <option disabled value="">
            ──────────
          </option>
          {COUNTRIES.slice(PINNED_COUNTRY_COUNT).map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </SelectField>
        <TextField label="Street address" value={d.line1} onChange={set("line1")} error={errors.line1} autoComplete="address-line1" />
        <TextField label="Building, suite or unit" value={d.line2} onChange={set("line2")} autoComplete="address-line2" hint="Optional" />
        <div className={cn("grid gap-4 sm:col-span-2", placeRow.length === 3 ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-1 sm:grid-cols-2")}>
          {placeRow}
        </div>
        {f.postalHidden ? (
          <p className="text-[12px] text-muted sm:col-span-2">This country does not use postal codes, so the address has none.</p>
        ) : null}
      </div>
      <div className="rounded-md border border-line bg-sunken px-3 py-2 text-[13px] text-ink-2" role="note">
        Billing currency: <span className="font-medium text-ink">{currencyLabel(workspace.currency)}</span>.{" "}
        {currencyLocked ? (
          <>
            Your rate card is accepted, so invoices stay in {CURRENCY_NAMES[toCurrency(workspace.currency)]}. Stripe fixes a
            customer&apos;s currency at the first subscription; a new address does not change it.
          </>
        ) : currencyWillChange ? (
          <>
            Saving this address moves billing to <span className="font-medium text-ink">{currencyLabel(nextCurrency)}</span> and
            replaces the rate card quote with one in that currency.
          </>
        ) : (
          <>Set by the billing country until you accept the rate card.</>
        )}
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

// ---------- Takeoff units (editable at any time) ----------

function UnitsChoice({ workspace }: { workspace: WorkspaceView }) {
  const [saving, setSaving] = useState<"metric" | "imperial" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const words = tradeWords(workspace.country);
  const options = [
    { value: "metric" as const, label: "Metric", detail: "m, m², L" },
    { value: "imperial" as const, label: "Imperial", detail: "ft, sq ft, gal" },
  ];

  async function choose(next: "metric" | "imperial") {
    if (next === workspace.unitSystem || saving) return;
    setSaving(next);
    setError(null);
    try {
      const res = await patchWorkspace({ unitSystem: next });
      if (res.workspace) setCache("/api/workspace", res);
      else await revalidate("/api/workspace");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(null);
    }
  }

  return (
    <fieldset className="mt-6 border-t border-line pt-5">
      <legend className="sr-only">Takeoff units</legend>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="text-[13px] font-medium text-ink-2" aria-hidden>
          Takeoff units
        </span>
        <div className="inline-flex rounded-md border border-line-strong bg-surface p-0.5" role="radiogroup" aria-label="Takeoff units">
          {options.map((o) => {
            const on = workspace.unitSystem === o.value;
            return (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={saving !== null}
                onClick={() => void choose(o.value)}
                className={cn(
                  "rounded px-3 py-1 text-[13px] transition-colors",
                  on ? "bg-ink text-white" : "text-ink-2 hover:bg-sunken",
                  saving === o.value ? "opacity-70" : "",
                )}
              >
                <span className="font-medium">{o.label}</span> <span className={on ? "text-white/80" : "text-muted"}>({o.detail})</span>
              </button>
            );
          })}
        </div>
      </div>
      <p className="mt-2 text-[12px] text-muted">
        {workspace.unitSystem === "metric"
          ? `${words.Board} and paint areas in m², lengths in m, paint in litres.`
          : `${words.Board} and paint areas in sq ft, lengths in ft, paint in gallons.`}{" "}
        Change it any time; it does not change prices, which are per drawing sheet.
      </p>
      {error ? (
        <Notice tone="bad" className="mt-3">
          {error}
        </Notice>
      ) : null}
    </fieldset>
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

  const words = tradeWords(workspace.country);
  return (
    <div className="space-y-4">
      <p className="text-[13px] text-ink-2">
        Prices in <span className="font-medium text-ink">{currencyLabel(workspace.currency)}</span>, per drawing sheet. A sheet
        re-measured because of a {words.addendum} is billed at the revised-sheet price.
      </p>
      <div className="rounded-lg border border-line px-4 py-1">
        <RateTable currency={workspace.currency} board={words.board} />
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
  const rc = rateCard(workspace.currency);
  const money = (cents: number | null | undefined) => (cents == null ? "–" : formatMoney(cents, workspace.currency));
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
            ? `Your ${TRIAL_SHEETS} free trial sheets (${money(rc.trialCents)} of promotional credit) are added.`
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
            Save a card on Stripe Checkout. We add {money(rc.trialCents)} of promotional sheet credits, once per card. Nothing is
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
              Buy a {PACK_SHEETS}-sheet pack for {money(rc.packCents)}
            </h3>
          </div>
          <p className="mt-2 flex-1 text-[13px] text-ink-2">
            Paid once on Stripe Checkout. It becomes {money(rc.packCents)} of prepaid sheet credits, used against your sheet charges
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
  const [editing, setEditing] = useState<1 | 2 | 3 | null>(null);
  if (!workspace) return null;
  const s = setupState(workspace, billing);
  const current: 1 | 2 | 3 | null = !s.addressDone ? 1 : !s.quoteDone ? 2 : !s.paymentDone ? 3 : null;
  const openStep = editing ?? current;
  const mode = (n: 1 | 2 | 3, done: boolean): StepMode => (openStep === n ? "open" : done ? "done" : "upcoming");
  const edit = (n: 1 | 2 | 3) => () => setEditing(n);
  const close = (n: 1 | 2 | 3, done: boolean) => (editing === n && done ? () => setEditing(null) : undefined);

  const a = workspace.address ?? {};
  const country = COUNTRIES.find((c) => c.code === a.country)?.name ?? a.country ?? "";
  const addressSummary = [
    workspace.companyName,
    [a.city, country].filter(Boolean).join(", "),
    `billed in ${toCurrency(workspace.currency).toUpperCase()}`,
    workspace.unitSystem === "metric" ? "metric units" : "imperial units",
  ]
    .filter(Boolean)
    .join(" · ");
  const subscriptionId = workspace.subscriptionId;
  const rateSummary = `Accepted${subscriptionId ? ` · subscription ${subscriptionId}` : ""}`;
  const card = workspace.card?.last4
    ? `${workspace.card.brand ? workspace.card.brand[0].toUpperCase() + workspace.card.brand.slice(1) : "Card"} ending ${workspace.card.last4}`
    : null;
  const credits = billing ? formatMoney(billing.credits.availableCents, workspace.currency) : null;
  const paymentSummary = [card ?? "No card saved", credits ? `${credits} of prepaid sheet credits` : null].filter(Boolean).join(" · ");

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
      <div className="grid max-w-4xl grid-cols-1 gap-3">
        {s.complete && editing == null ? (
          <Notice
            tone="ok"
            className="mb-3"
            title="Setup is done"
            action={
              <ButtonLink href="/app/jobs/new" size="sm" variant="primary">
                Create a job
              </ButtonLink>
            }
          >
            Upload a plan set next. You see the sheet list and the price before anything is billed.
          </Notice>
        ) : null}
        <StepCard
          n={1}
          title="Company and billing address"
          mode={mode(1, s.addressDone)}
          done={s.addressDone}
          description="Stripe needs a full billing address outside India before any payment. It also goes on every invoice."
          summary={addressSummary}
          onEdit={edit(1)}
          onClose={close(1, s.addressDone)}
        >
          <AddressForm key={workspace.id} workspace={workspace} />
          <UnitsChoice workspace={workspace} />
        </StepCard>
        <StepCard
          n={2}
          title="Rate card"
          mode={mode(2, s.quoteDone)}
          done={s.quoteDone}
          description="Three metered prices and the things that cost nothing. This is a Stripe quote; accepting it starts your subscription."
          summary={rateSummary}
          waiting={!s.addressDone ? "After the billing address. The quote is addressed to it." : undefined}
          onEdit={edit(2)}
          onClose={close(2, s.quoteDone)}
        >
          <RateCardStep workspace={workspace} locked={!s.addressDone} />
        </StepCard>
        <StepCard
          n={3}
          title="Payment"
          mode={mode(3, s.paymentDone)}
          done={s.paymentDone}
          description="New customers start on prepaid sheet credits. After your first paid invoice you move to billing after delivery."
          summary={paymentSummary}
          waiting={!s.addressDone || !s.quoteDone ? "After the rate card is accepted." : undefined}
          onEdit={edit(3)}
          onClose={close(3, s.paymentDone)}
        >
          <PaymentStep workspace={workspace} locked={!s.addressDone || !s.quoteDone} />
        </StepCard>
      </div>
    </>
  );
}
