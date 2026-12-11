"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { completeCheckout, errorMessage } from "@/lib/client/api";
import { revalidate } from "@/lib/client/use-get";
import { Notice } from "@/components/ui/states";
import { Button } from "@/components/ui/button";

type Outcome =
  | { kind: "working" }
  | { kind: "done"; message: string }
  | { kind: "cancel" }
  | { kind: "setup_error" }
  | { kind: "error"; message: string };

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
        const mode = typeof res.mode === "string" ? res.mode : null;
        setResult({
          kind: "done",
          message:
            mode === "payment"
              ? "Payment received. Your prepaid sheet credits are updated."
              : mode === "setup"
                ? "Card saved. Trial credits are added once per card."
                : "Checkout finished. Your card and credits are updated.",
        });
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
