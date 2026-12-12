"use client";
import type { ReactNode } from "react";
import { useWorkspace } from "@/lib/client/hooks";
import { ButtonA } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorState, Spinner } from "@/components/ui/states";

/** Renders the page only when this browser has a workspace; otherwise offers to start one. */
export function WorkspaceGate({ children }: { children: ReactNode }) {
  const { workspace, loading, error, refresh } = useWorkspace();
  if (workspace) return <>{children}</>;
  if (loading)
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner label="Loading your workspace" />
      </div>
    );
  if (error && (error.status === 401 || error.status === 403 || (error.status === 404 && !error.body)))
    return (
      <Card className="mx-auto mt-10 max-w-lg">
        <div className="px-6 py-8 text-center">
          <h1 className="text-[18px] font-semibold text-ink">Start the demo</h1>
          <p className="mt-2 text-[14px] text-muted">
            This browser has no workspace yet. Starting one creates a Stripe sandbox customer on its own test clock and a quote with the
            rate card. No real money moves.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <ButtonA href="/start" variant="primary">
              Start as Lone Star Drywall (US)
            </ButtonA>
            <ButtonA href="/start?persona=uk">Start as a UK contractor</ButtonA>
          </div>
          {error.status === 404 ? <p className="mt-4 text-[12px] text-muted">({error.message})</p> : null}
        </div>
      </Card>
    );
  return (
    <Card className="mx-auto mt-10 max-w-lg">
      <ErrorState title="Your workspace did not load" message={error?.message} onRetry={() => void refresh()} />
    </Card>
  );
}
