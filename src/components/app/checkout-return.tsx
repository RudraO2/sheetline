"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { completeCheckout, errorMessage } from "@/lib/client/api";
import { money } from "@/lib/client/format";
import { TRIAL_CREDIT_CENTS } from "@/lib/domain/pricing";
import { revalidate } from "@/lib/client/use-get";
import { Notice } from "@/components/ui/states";
import { Button } from "@/components/ui/button";

type Outcome =
  | { kind: "working" }
  | { kind: "done"; message: string }
  | { kind: "cancel" }
  | { kind: "setup_error" }
  | { kind: "error"; message: string };

type CompleteAnswer = {
  mode?: unknown;
  card?: { brand?: string | null; last4?: string | null } | null;
  trial?: { granted?: boolean; already?: boolean; reason?: string | null } | null;
  pack?: { amountCents?: number; packs?: number } | null;
};

/** Plain-words result of /api/checkout/complete: which card, whether the trial was added, what a pack bought. */
function outcomeMessage(raw: unknown): string {
  const res = (raw ?? {}) as CompleteAnswer;
  const card = res.card?.last4 ? `${res.card.brand ? res.card.brand[0].toUpperCase() + res.card.brand.slice(1) : "Card"} ending ${res.card.last4}` : "Your card";
  const parts: string[] = [];
  if (res.pack && typeof res.pack.amountCents === "number") {
    const packs = res.pack.packs ?? 1;
    parts.push(`Payment received: ${packs > 1 ? `${packs} packs` : "one 50-sheet pack"}, ${money(res.pack.amountCents)} of prepaid sheet credits added.`);
  } else if (res.mode === "payment") {
    parts.push("Payment received. Your prepaid sheet credits are updated.");
  }
  if (res.mode === "setup" || res.card) parts.push(`${card} is saved for your monthly invoices.`);
  // A pack bought after the trial reports the old trial as granted+already: do not announce it again.
  const packPurchase = res.mode === "payment" || !!res.pack;
  if (res.trial?.granted && !(packPurchase && res.trial.already)) parts.push(`${money(TRIAL_CREDIT_CENTS)} of free trial credits added: your first 10 sheets.`);
  else if (res.trial?.already && !packPurchase) parts.push("Your free trial credits were already added.");
  else if (res.trial && res.trial.granted === false && res.trial.reason) parts.push(`No trial credits: ${res.trial.reason}`);
  return parts.length ? parts.join(" ") : "Checkout finished. Your card and credits are updated.";
}

/**
 * Handles the return from Stripe Checkout on any /app page:
 * ?checkout=success&session_id=... → POST /api/checkout/complete, then refresh workspace and billing.
 * ?checkout=cancel or ?setup_error=1 → explain that nothing was charged.
 * Keep inside <Suspense> (reads search params).
 */
export function CheckoutReturn() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const status = params.get("checkout");
  const sessionId = params.get("session_id");
  const setupError = params.get("setup_error");
  const handled = useRef<string | null>(null);
  const [result, setResult] = useState<Outcome | null>(null);

  useEffect(() => {
    if (status !== "success" || !sessionId || handled.current === sessionId) return;
    handled.current = sessionId;
    completeCheckout(sessionId)
      .then(async (res) => {
        await Promise.all([revalidate("/api/workspace"), revalidate("/api/billing")]);
        setResult({ kind: "done", message: outcomeMessage(res) });
        router.replace(pathname, { scroll: false });
      })
      .catch((e: unknown) => setResult({ kind: "error", message: errorMessage(e) }));
  }, [status, sessionId, router, pathname]);

  const fromParams: Outcome | null =
    status === "success" && sessionId
      ? { kind: "working" }
      : status && status.startsWith("cancel")
        ? { kind: "cancel" }
        : setupError
          ? { kind: "setup_error" }
          : null;
  const outcome = result ?? fromParams;
  if (!outcome) return null;

  const dismiss = (
    <Button
      size="xs"
      variant="ghost"
      onClick={() => {
        setResult(null);
        if (fromParams) router.replace(pathname, { scroll: false });
      }}
    >
      Dismiss
    </Button>
  );
  if (outcome.kind === "working")
    return (
      <Notice tone="info" className="mb-6" title="Confirming with Stripe">
        Reading the Checkout session and updating your account.
      </Notice>
    );
  if (outcome.kind === "done")
    return (
      <Notice tone="ok" className="mb-6" title="Back from Stripe Checkout" action={dismiss}>
        {outcome.message}
      </Notice>
    );
  if (outcome.kind === "cancel")
    return (
      <Notice tone="warn" className="mb-6" title="Checkout was closed before it finished" action={dismiss}>
        Nothing was charged and no card was saved.
      </Notice>
    );
  if (outcome.kind === "setup_error")
    return (
      <Notice tone="bad" className="mb-6" title="Card setup did not finish" action={dismiss}>
        Nothing was charged. Try saving the card again, or buy a pack instead.
      </Notice>
    );
  return (
    <Notice tone="bad" className="mb-6" title="Could not confirm the Checkout session" action={dismiss}>
      {outcome.message} If you paid, the billing page updates when Stripe&apos;s webhook arrives.
    </Notice>
  );
}
