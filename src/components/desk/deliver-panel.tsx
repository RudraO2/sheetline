"use client";
import { useState } from "react";
import { ChevronRight, CircleCheck, PackageCheck, RefreshCw } from "lucide-react";
import type { DeskSheetView, Meter, QuantityInput } from "@/lib/types";
import { deliverSheet, errorMessage, type DeliveryResult } from "@/lib/client/api";
import { useSandboxNow } from "@/lib/client/hooks";
import { dateTime, dueState, meterLabel, money, plural, sheetLabel, spanLabel } from "@/lib/client/format";
import { RUSH_SHEET_CENTS } from "@/lib/domain/pricing";
import { cn } from "@/lib/client/cn";
import { Button, ButtonLink } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Notice } from "@/components/ui/states";

const STRIPE_OBJECT: Record<string, string> = {
  credit_grant: "Credit grant",
  credit_note: "Credit note",
};

function StatusChip({ status }: { status: string | null }) {
  if (status === "sent")
    return (
      <Chip tone="ok" dot>
        Sent
      </Chip>
    );
  if (status === "failed")
    return (
      <Chip tone="bad" dot>
        Failed
      </Chip>
    );
  return <Chip dot>{status ?? "Pending"}</Chip>;
}

/** What one delivery did: meter events with their idempotency identifiers, prices, and the late credit. */
export function DeliveryReceipt({
  result,
  jobId,
  nextHref,
  onRetry,
  retrying,
}: {
  result: DeliveryResult;
  jobId: string;
  nextHref: string | null;
  onRetry: () => void;
  retrying: boolean;
}) {
  const failed = result.usage.some((u) => u.status === "failed") || !!result.credit?.items.some((c) => c.status === "failed");
  const billedTotal = result.usage.reduce((n, u) => n + (u.priceCents ?? 0), 0);
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2.5">
        <CircleCheck className="mt-0.5 size-5 shrink-0 text-ok" aria-hidden />
        <div className="min-w-0">
          <p className="text-[14px] font-semibold text-ink">
            {result.alreadyDelivered ? "Delivered earlier" : "Delivered"} {result.sheetLabel ?? ""}
          </p>
          <p className="text-[12px] text-muted">
            {dateTime(result.deliveredAt)} on the sandbox clock · promised {dateTime(result.dueAt)}
          </p>
          <div className="mt-1.5">
            {result.late ? (
              <Chip tone="warn" dot>
                Late{result.lateBy ? ` by ${result.lateBy}` : ""}: charge credited back
              </Chip>
            ) : (
              <Chip tone="ok" dot>
                On time
              </Chip>
            )}
          </div>
        </div>
      </div>

      {result.duplicateOf ? (
        <Notice tone="info" title="Not billed again">
          Another page with the same sheet number and revision was already billed, so this delivery sends no new meter event.
        </Notice>
      ) : null}
      {result.alreadyDelivered && !result.duplicateOf ? (
        <p className="text-[12px] text-muted">This sheet was delivered before. The identifiers below make sure Stripe counts it once; any call that failed was sent again.</p>
      ) : null}

      {result.usage.length ? (
        <div className="rounded-md border border-line">
          <p className="border-b border-line bg-sunken/60 px-3 py-1.5 text-[12px] font-medium text-muted">Meter events sent to Stripe</p>
          <ul className="divide-y divide-line">
            {result.usage.map((u) => (
              <li key={u.identifier ?? String(u.meter)} className="px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="text-[13px] font-medium text-ink">{meterLabel(u.meter as Meter)}</span>
                    <code className="ml-1.5 font-mono text-[11px] text-muted">{String(u.meter)}</code>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-[13px] text-ink tabular">{money(u.priceCents)}</span>
                    <StatusChip status={u.status} />
                  </div>
                </div>
                <p className="mt-1 font-mono text-[11px] break-all text-muted" title="Idempotency identifier: Stripe accepts one event per identifier, so a retry can never bill twice.">
                  {u.identifier}
                </p>
                {u.error ? <p className="mt-1 text-[12px] text-bad">{u.error}</p> : null}
              </li>
            ))}
          </ul>
          {result.usage.length > 1 ? (
            <p className="flex justify-between border-t border-line px-3 py-1.5 text-[12px] text-muted">
              <span>Billed for this sheet</span>
              <span className="font-mono text-ink tabular">{money(billedTotal)}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {result.credit ? (
        <div className="rounded-md border border-warn-line bg-warn-soft/50">
          <p className="border-b border-warn-line px-3 py-1.5 text-[12px] font-medium text-warn">
            Credited back automatically: {money(result.credit.amountCents)}
          </p>
          <ul className="divide-y divide-warn-line">
            {result.credit.items.map((c, i) => (
              <li key={`${c.meter}-${i}`} className="px-3 py-2 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink">{meterLabel(c.meter as Meter)}</span>
                  <span className="flex items-center gap-2">
                    <span className="font-mono text-ink tabular">{money(c.amountCents)}</span>
                    <StatusChip status={c.status} />
                  </span>
                </div>
                {c.stripeObjectId ? (
                  <p className="mt-0.5 text-muted">
                    {STRIPE_OBJECT[c.stripeObjectType ?? ""] ?? "Stripe object"} <code className="font-mono">{c.stripeObjectId}</code>
                  </p>
                ) : null}
                {c.error ? <p className="mt-0.5 text-bad">{c.error}</p> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.quantities != null ? (
        <p className="text-[12px] text-muted">
          {plural(result.quantities, "quantity line")} saved. The customer sees them on the job page now.
        </p>
      ) : null}

      {failed ? (
        <Notice
          tone="bad"
          title="Stripe did not accept every call"
          action={
            <Button size="xs" onClick={onRetry} loading={retrying} icon={<RefreshCw className="size-3.5" aria-hidden />}>
              Send again
            </Button>
          }
        >
          The delivery is saved in our ledger. Sending again uses the same identifiers, so nothing is billed twice.
        </Notice>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <ButtonLink href={`/app/jobs/${jobId}`} size="sm">
          See it as the customer
        </ButtonLink>
        {nextHref ? (
          <ButtonLink href={nextHref} size="sm" variant="primary">
            Next sheet in the queue
            <ChevronRight className="size-3.5" aria-hidden />
          </ButtonLink>
        ) : (
          <ButtonLink href="/desk" size="sm" variant="ghost">
            Back to the queue
          </ButtonLink>
        )}
      </div>
    </div>
  );
}

type SheetForDelivery = DeskSheetView & { rush: boolean };

export function DeliverPanel({
  sheet,
  inputs,
  missing,
  blocked,
  result,
  onDelivered,
  nextHref,
}: {
  sheet: SheetForDelivery;
  inputs: QuantityInput[];
  missing: number;
  blocked: string | null;
  result: DeliveryResult | null;
  onDelivered: (r: DeliveryResult) => Promise<void> | void;
  nextHref: string | null;
}) {
  const now = useSandboxNow();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = sheet.status === "delivered" || sheet.status === "credited";

  async function send(quantities: QuantityInput[]) {
    setBusy(true);
    setError(null);
    try {
      const r = await deliverSheet(sheet.id, quantities);
      setConfirming(false);
      await onDelivered(r);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <div className="border-t border-line bg-surface px-4 py-4">
        <DeliveryReceipt result={result} jobId={sheet.jobId} nextHref={nextHref} onRetry={() => void send([])} retrying={busy} />
        {error ? <p className="mt-2 text-[12px] text-bad">{error}</p> : null}
      </div>
    );
  }

  if (done) {
    return (
      <div className="border-t border-line bg-surface px-4 py-4">
        <div className="flex items-start gap-2.5">
          <PackageCheck className="mt-0.5 size-5 shrink-0 text-ok" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[14px] font-semibold text-ink">Delivered {dateTime(sheet.deliveredAt)}</p>
            <p className="text-[12px] text-muted">
              {sheet.late ? "After the promised time: the charge was credited back." : "On time."}{" "}
              {sheet.billedMeter ? `Billed ${money(sheet.priceCents)} as ${meterLabel(sheet.billedMeter).toLowerCase()}.` : "Not billed."}
            </p>
          </div>
        </div>
        <Button size="sm" className="mt-3" loading={busy} onClick={() => void send([])}>
          Show the delivery record
        </Button>
        {error ? <p className="mt-2 text-[12px] text-bad">{error}</p> : null}
      </div>
    );
  }

  const state = dueState(sheet.dueAt, now);
  const meter: Meter = sheet.kind === "revised" ? "sheets_revised" : "sheets_taken_off";
  const total = (sheet.priceCents ?? 0) + (sheet.rush ? RUSH_SHEET_CENTS : 0);
  const canDeliver = !blocked && inputs.length > 0;
  const fromClaude = inputs.filter((q) => q.meta?.by === "claude");
  const changed = fromClaude.filter((q) => q.meta?.edited === true).length;
  const added = inputs.length - fromClaude.length;
  const review = fromClaude.length > 0;

  return (
    <div className="border-t border-line bg-surface px-4 py-3.5">
      <div className="flex items-start justify-between gap-3 text-[12px]">
        <div className="min-w-0">
          <p className="text-muted">{review ? "Bills when you approve" : "Bills on delivery"}</p>
          <p className="mt-0.5 text-ink">
            <span className="font-mono font-semibold tabular">{money(sheet.priceCents)}</span> {meterLabel(meter).toLowerCase()}
            {sheet.rush ? (
              <>
                {" "}
                + <span className="font-mono font-semibold tabular">{money(RUSH_SHEET_CENTS)}</span> rush
              </>
            ) : null}
          </p>
        </div>
        <div className="text-right">
          <p className="text-muted">Promised by</p>
          <p className={cn("mt-0.5 font-mono tabular", state === "late" ? "text-bad" : state === "soon" ? "text-warn" : "text-ink")}>
            {state === "late" && sheet.dueAt && now != null ? `overdue ${spanLabel(now - new Date(sheet.dueAt).getTime())}` : dateTime(sheet.dueAt)}
          </p>
        </div>
      </div>

      {state === "late" && !blocked ? (
        <Notice tone="warn" className="mt-3">
          Past the promised time. Delivering now still sends the meter {sheet.rush ? "events" : "event"}, then credits the full {money(total)} back
          to the customer automatically.
        </Notice>
      ) : null}
      {blocked ? (
        <Notice tone="info" className="mt-3">
          {blocked}
        </Notice>
      ) : null}
      {missing > 0 && !blocked ? (
        <p className="mt-2 text-[12px] text-warn">
          {plural(missing, "line")} without a number will be left out.
        </p>
      ) : null}
      {error ? (
        <Notice tone="bad" className="mt-3" title="Delivery did not go through">
          {error}
        </Notice>
      ) : null}

      {confirming ? (
        <div className="mt-3 rounded-md border border-accent-line bg-accent-soft px-3 py-2.5">
          <p className="text-[13px] text-ink">
            {review
              ? `Approve ${sheetLabel(sheet)}: ${plural(fromClaude.length, "line")} from Claude (${changed ? `${changed} changed by you` : "none changed"})${added ? `, ${plural(added, "line")} you added` : ""}? `
              : `Deliver ${sheetLabel(sheet)} with ${plural(inputs.length, "quantity line")}? `}
            This records the sheet as done, shows the quantities to the customer and sends the meter event to Stripe.
          </p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="primary" loading={busy} onClick={() => void send(inputs)} icon={<PackageCheck className="size-4" aria-hidden />}>
              {review ? "Approve and deliver now" : "Deliver now"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
              Not yet
            </Button>
          </div>
        </div>
      ) : (
        <Button
          variant="primary"
          size="lg"
          className="mt-3 w-full"
          disabled={!canDeliver}
          onClick={() => setConfirming(true)}
          icon={<PackageCheck className="size-4" aria-hidden />}
        >
          {review
            ? `Approve and deliver (${plural(inputs.length, "line")})`
            : inputs.length
              ? `Deliver sheet (${plural(inputs.length, "line")})`
              : "Deliver sheet"}
        </Button>
      )}
      {!blocked && !inputs.length ? <p className="mt-1.5 text-center text-[12px] text-muted">Add at least one checked quantity first.</p> : null}
    </div>
  );
}
