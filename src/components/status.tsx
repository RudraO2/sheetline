import type { SheetView, Tier } from "@/lib/types";
import { Chip, type Tone } from "./ui/chip";
import { displayRates, money } from "@/lib/client/format";

const JOB: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  estimating: { label: "Estimating", tone: "accent" },
  queued: { label: "Queued", tone: "accent" },
  in_takeoff: { label: "In takeoff", tone: "accent" },
  delivered: { label: "Delivered", tone: "ok" },
};

export function JobStatusChip({ status }: { status: string }) {
  const s = JOB[status] ?? { label: status.replace(/_/g, " "), tone: "neutral" as Tone };
  return (
    <Chip tone={s.tone} dot>
      {s.label}
    </Chip>
  );
}

const SHEET: Record<SheetView["status"], { label: string; tone: Tone }> = {
  excluded: { label: "Not billed", tone: "neutral" },
  queued: { label: "Queued", tone: "accent" },
  in_progress: { label: "In takeoff", tone: "accent" },
  review: { label: "Ready for review", tone: "accent" },
  delivered: { label: "Delivered", tone: "ok" },
  unchanged: { label: "No visible change", tone: "neutral" },
  credited: { label: "Credited", tone: "warn" },
};

export function SheetStatusChip({ sheet }: { sheet: Pick<SheetView, "status" | "late" | "kind"> & { ai?: SheetView["ai"]; dueAt?: string | null } }) {
  if (sheet.kind === "narrative") return <Chip>Addendum text</Chip>;
  // Before review, the automatic Claude takeoff says more than "Queued".
  if ((sheet.status === "queued" || sheet.status === "in_progress") && sheet.ai) {
    if (sheet.ai.status === "running")
      return (
        <Chip tone="accent" dot title="Claude Sonnet 5.5 is reading the drawing and taking off quantities.">
          Claude working
        </Chip>
      );
    if (sheet.ai.status === "failed")
      return (
        <Chip tone="warn" dot title={sheet.ai.error ?? "The automatic takeoff failed. The desk takes this sheet off by hand."}>
          {sheet.status === "in_progress" ? "Desk measuring" : "Needs manual takeoff"}
        </Chip>
      );
    if (sheet.ai.status === "waiting" && sheet.status === "queued" && sheet.dueAt !== null)
      return (
        <Chip tone="accent" dot title="Claude starts as soon as the drawing image is stored.">
          Waiting for Claude
        </Chip>
      );
  }
  if (sheet.late && (sheet.status === "delivered" || sheet.status === "credited"))
    return (
      <Chip tone="warn" dot title="Delivered after the promised time. The charge was credited back.">
        Late · credited
      </Chip>
    );
  const s = SHEET[sheet.status] ?? { label: sheet.status, tone: "neutral" as Tone };
  return (
    <Chip tone={s.tone} dot>
      {s.label}
    </Chip>
  );
}

const INVOICE: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  open: { label: "Open", tone: "accent" },
  paid: { label: "Paid", tone: "ok" },
  void: { label: "Void", tone: "neutral" },
  uncollectible: { label: "Uncollectible", tone: "bad" },
};

export function InvoiceStatusChip({ status }: { status: string }) {
  const s = INVOICE[status] ?? { label: status, tone: "neutral" as Tone };
  return (
    <Chip tone={s.tone} dot>
      {s.label}
    </Chip>
  );
}

export function TierChip({ tier }: { tier: Tier }) {
  return tier === "trusted" ? (
    <Chip tone="ok" title="Billed after delivery, with a spending cap">
      Trusted
    </Chip>
  ) : (
    <Chip tone="accent" title="Work runs on prepaid sheet credits">
      Prepaid
    </Chip>
  );
}

export function RushChip() {
  return (
    <Chip tone="warn" title={`24-hour turnaround, ${money(displayRates().rushCents)} per sheet`}>
      Rush
    </Chip>
  );
}
