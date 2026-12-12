// Bill lines for one job: what is billed, what is still an estimate, what was credited, and the explicit $0 lines.
// Pure function (no I/O), so it is easy to test and the UI can trust that every line traces to sheets. Owner: Data.
import type { AddendumParse, JobDetailView, Meter } from "../types";
import { formatMoney, rateCard, unitPriceCents } from "./pricing";
import { formatDuration, isPending, meterForKind, sheetLabel, type SheetKind, type SheetStatus } from "./jobs";

export type BillLineStatus = "billed" | "pending" | "credit" | "free";

/**
 * True when the change summary says the visible change does not touch drywall or paint (e.g. "these changes do not
 * affect drywall or paint work").
 */
export function changeSkipsTrade(summary: string | null | undefined): boolean {
  if (!summary) return false;
  return /\b(do(es)?\s+not|doesn'?t|don'?t|no|not|without)\b[^.]{0,60}\b(affect|change|impact|touch|involve|alter)\w*[^.]{0,60}\b(drywall|paint|gypsum|partition|board)/i.test(summary)
    || /\bno\s+(drywall|paint|gypsum|partition)[^.]{0,40}\b(change|impact|work)/i.test(summary);
}

/**
 * Billing rule for a replaced sheet whose visible change looks outside drywall and paint: the architect replaced the
 * whole sheet, so it is re-checked in full and billed as a re-takeoff ($3). Only a replaced sheet with no visible
 * change at all is $0. Said next to the bill line so the summary and the price never contradict each other.
 */
export const RECHECK_RULE =
  "The visible change looks outside drywall and paint, but the architect replaced the whole sheet, so we re-check all of it against the new drawing: billed as a re-takeoff. Only a replaced sheet with no visible change at all is $0.";

/** JobDetailView bill line plus fields the UI can use to style and explain the line. */
export type BillLine = JobDetailView["billLines"][number] & {
  status: BillLineStatus;
  quote?: string | null; // the architect's words for revised sheets
  addendum?: number | null;
};

export type BillSheet = {
  id: string;
  set_id: string;
  page_index: number;
  sheet_number: string | null;
  revision: string;
  kind: SheetKind;
  status: SheetStatus;
  trade_relevant: boolean;
  relevance_reason: string | null;
  discipline: string | null;
  architect_quote: string | null;
  change: { summary?: string | null; visiblyChanged?: boolean } | null;
  due_at: string | null;
  delivered_at: string | null;
  late: boolean;
  billed_meter: "sheets_taken_off" | "sheets_revised" | null;
  price_cents: number | null;
  rush: boolean;
};

export type BillSet = { id: string; kind: "base" | "addendum"; seq: number; narrative: AddendumParse | null };
export type BillUsage = { sheet_id: string | null; meter: Meter; price_cents: number | null };
export type BillCredit = { sheet_id: string | null; meter: Meter | null; amount_cents: number; stripe_status: string | null; kind: string };

export type BillInput = {
  jobRush: boolean;
  sets: BillSet[];
  sheets: BillSheet[];
  usage: BillUsage[];
  credits: BillCredit[];
  /** sheets_taken_off events already recorded this billing period (all jobs), for tier prices of pending sheets. */
  usedThisPeriod: number;
  /** Workspace billing currency (default usd). */
  currency?: string | null;
};

export type BillResult = {
  lines: BillLine[];
  billedCents: number;
  pendingCents: number;
  creditCents: number; // negative or zero
  totalCents: number; // billed + pending + credits
  /** Estimated price of each pending sheet (meter price only, rush not included), by sheet id. */
  pendingPrice: Map<string, number>;
};

const DONE: SheetStatus[] = ["delivered", "credited"];

export function addendumNumber(set: BillSet | undefined) {
  if (!set) return null;
  return set.narrative?.addendumNumber ?? set.seq;
}

/** Order sheets as they appear in the job: set order, then page order. */
function orderSheets(sheets: BillSheet[], seqOf: (setId: string) => number) {
  return [...sheets].sort((a, b) => seqOf(a.set_id) - seqOf(b.set_id) || a.page_index - b.page_index);
}

/** Estimated meter price for each pending sheet, walking the graduated tiers in job order. */
export function pendingPrices(sheets: BillSheet[], usedThisPeriod: number, seqOf: (setId: string) => number, currency?: string | null) {
  const out = new Map<string, number>();
  let used = usedThisPeriod;
  for (const s of orderSheets(sheets, seqOf)) {
    if (!isPending(s)) continue;
    if (meterForKind(s.kind) === "sheets_revised") out.set(s.id, rateCard(currency).revisedCents);
    else out.set(s.id, unitPriceCents("sheets_taken_off", used++, currency));
  }
  return out;
}

/** Rush applies per sheet: locked at submit (sheet.rush) or, before submit, the job's current setting. */
export const sheetRush = (s: BillSheet, jobRush: boolean) => (s.due_at ? s.rush : jobRush);

export function buildBillLines(input: BillInput): BillResult {
  const setById = new Map(input.sets.map((s) => [s.id, s]));
  const seqOf = (id: string) => setById.get(id)?.seq ?? 0;
  const sheets = orderSheets(input.sheets, seqOf);
  const label = (s: BillSheet) => sheetLabel(s);
  const addendumOf = (s: BillSheet) => addendumNumber(setById.get(s.set_id));
  const cur = input.currency;
  const RUSH_SHEET_CENTS = rateCard(cur).rushCents;
  const REVISED_SHEET_CENTS = rateCard(cur).revisedCents;
  const formatUsd = (c: number) => formatMoney(c, cur);
  const pendingPrice = pendingPrices(sheets, input.usedThisPeriod, seqOf, cur);

  const usageBySheet = new Map<string, BillUsage[]>();
  for (const u of input.usage) {
    if (!u.sheet_id) continue;
    usageBySheet.set(u.sheet_id, [...(usageBySheet.get(u.sheet_id) ?? []), u]);
  }
  const billedPrice = (s: BillSheet, meter: Meter): number | null => {
    const ev = (usageBySheet.get(s.id) ?? []).find((u) => u.meter === meter);
    if (ev) return ev.price_cents ?? (meter === "rush_sheets" ? RUSH_SHEET_CENTS : s.price_cents ?? 0);
    return null;
  };

  const lines: BillLine[] = [];

  // 1. First takeoffs already delivered, grouped by unit price (graduated tiers).
  const takeoffBilled = new Map<number, BillSheet[]>();
  for (const s of sheets) {
    if (!DONE.includes(s.status) || meterForKind(s.kind) !== "sheets_taken_off") continue;
    const price = billedPrice(s, "sheets_taken_off");
    if (price === null) continue;
    takeoffBilled.set(price, [...(takeoffBilled.get(price) ?? []), s]);
  }
  for (const [price, group] of [...takeoffBilled.entries()].sort((a, b) => b[0] - a[0])) {
    if (price === 0) continue;
    lines.push({
      label: `Sheets taken off: ${group.length} x ${formatUsd(price)}`,
      sheets: group.map(label),
      meter: "sheets_taken_off",
      cents: group.length * price,
      status: "billed",
    });
  }

  // 2. First takeoffs still to do (estimate), grouped by the tier price they will land in.
  const takeoffPending = new Map<number, BillSheet[]>();
  for (const s of sheets) {
    if (!isPending(s) || meterForKind(s.kind) !== "sheets_taken_off") continue;
    const price = pendingPrice.get(s.id) ?? 0;
    takeoffPending.set(price, [...(takeoffPending.get(price) ?? []), s]);
  }
  for (const [price, group] of [...takeoffPending.entries()].sort((a, b) => b[0] - a[0])) {
    lines.push({
      label: `Sheets to take off: ${group.length} x ${formatUsd(price)}`,
      sheets: group.map(label),
      meter: "sheets_taken_off",
      cents: group.length * price,
      status: "pending",
      note: "Estimate. Each sheet is billed only when our desk approves and delivers it.",
    });
  }

  // 3. Revised sheets, one line each, with the architect's own words.
  for (const s of sheets) {
    if (s.kind !== "revised" || !s.trade_relevant) continue;
    const delivered = DONE.includes(s.status);
    const pending = isPending(s);
    if (!delivered && !pending) continue;
    const price = delivered ? billedPrice(s, "sheets_revised") : pendingPrice.get(s.id) ?? REVISED_SHEET_CENTS;
    if (delivered && price === null) continue;
    const n = addendumOf(s);
    lines.push({
      label: `${label(s)}, replaced in Addendum ${n}: re-takeoff`,
      sheets: [label(s)],
      meter: "sheets_revised",
      cents: price ?? REVISED_SHEET_CENTS,
      status: delivered ? "billed" : "pending",
      note:
        (s.architect_quote ? `Architect: "${s.architect_quote}"` : "Included in the addendum drawings. The addendum narrative does not list it.") +
        (changeSkipsTrade(s.change?.summary) ? ` ${RECHECK_RULE}` : ""),
      quote: s.architect_quote,
      addendum: n,
    });
  }

  // 4. Rush surcharge.
  const rushBilled = sheets.filter((s) => DONE.includes(s.status) && billedPrice(s, "rush_sheets") !== null);
  if (rushBilled.length) {
    const cents = rushBilled.reduce((sum, s) => sum + (billedPrice(s, "rush_sheets") ?? RUSH_SHEET_CENTS), 0);
    lines.push({
      label: `Rush (24-hour): ${rushBilled.length} x ${formatUsd(RUSH_SHEET_CENTS)}`,
      sheets: rushBilled.map(label),
      meter: "rush_sheets",
      cents,
      status: "billed",
    });
  }
  const rushPending = sheets.filter((s) => isPending(s) && sheetRush(s, input.jobRush));
  if (rushPending.length) {
    lines.push({
      label: `Rush (24-hour), still to deliver: ${rushPending.length} x ${formatUsd(RUSH_SHEET_CENTS)}`,
      sheets: rushPending.map(label),
      meter: "rush_sheets",
      cents: rushPending.length * RUSH_SHEET_CENTS,
      status: "pending",
      note: "Estimate. Billed per sheet when we deliver it.",
    });
  }

  // 5. Late credits: the whole charge for that sheet comes back.
  const creditsBySheet = new Map<string, BillCredit[]>();
  for (const c of input.credits) {
    if (c.kind !== "late" || !c.sheet_id) continue;
    creditsBySheet.set(c.sheet_id, [...(creditsBySheet.get(c.sheet_id) ?? []), c]);
  }
  for (const s of sheets) {
    const credits = creditsBySheet.get(s.id);
    if (!credits?.length) continue;
    const cents = credits.reduce((sum, c) => sum + c.amount_cents, 0);
    const lateBy =
      s.due_at && s.delivered_at ? ` ${formatDuration(new Date(s.delivered_at).getTime() - new Date(s.due_at).getTime())} late` : " late";
    const unconfirmed = credits.some((c) => c.stripe_status && c.stripe_status !== "sent");
    lines.push({
      label: `Late credit: ${label(s)} delivered${lateBy}`,
      sheets: [label(s)],
      meter: s.billed_meter ?? meterForKind(s.kind),
      cents: -cents,
      status: "credit",
      note: unconfirmed
        ? "Credited back automatically. Stripe has not confirmed the credit yet; it is retried on the next delivery."
        : "Credited back automatically because we missed the promised time.",
    });
  }

  // 6. Explicit $0 lines, so the customer sees what was not billed and why.
  for (const s of sheets) {
    if (s.kind === "revised" && s.status === "unchanged") {
      lines.push({
        label: `${label(s)} replaced in Addendum ${addendumOf(s)} but nothing visibly changed`,
        sheets: [label(s)],
        meter: null,
        cents: 0,
        status: "free",
        note: s.change?.summary || "We compared the old and new sheet and found no visible change, so there is nothing to re-measure.",
        quote: s.architect_quote,
        addendum: addendumOf(s),
      });
    } else if ((s.kind === "revised" || s.kind === "added") && !s.trade_relevant) {
      lines.push({
        label: `${label(s)}: not your trade`,
        sheets: [label(s)],
        meter: null,
        cents: 0,
        status: "free",
        note: s.relevance_reason || `This ${s.discipline ?? "sheet"} sheet has no drywall or paint work.`,
        quote: s.kind === "revised" ? s.architect_quote : null,
        addendum: addendumOf(s),
      });
    } else if (DONE.includes(s.status) && (s.price_cents === 0 || (s.billed_meter === null && !usageBySheet.has(s.id)))) {
      lines.push({
        label: `${label(s)}: same sheet already billed`,
        sheets: [label(s)],
        meter: null,
        cents: 0,
        status: "free",
        note: "Another page with the same sheet number and revision was already billed on this job.",
      });
    }
  }
  for (const set of [...input.sets].sort((a, b) => a.seq - b.seq)) {
    if (set.kind !== "addendum" || !set.narrative?.specOnly) continue;
    const changes = set.narrative.otherChanges?.filter(Boolean) ?? [];
    lines.push({
      label: `Addendum ${addendumNumber(set)}: specifications only`,
      sheets: [],
      meter: null,
      cents: 0,
      status: "free",
      note: set.narrative.summary || (changes.length ? `No drawing sheets changed. ${changes.slice(0, 3).join("; ")}` : "No drawing sheets changed."),
      addendum: addendumNumber(set),
    });
  }
  const baseExcluded = sheets.filter((s) => s.kind === "base" && !s.trade_relevant);
  if (baseExcluded.length) {
    const disciplines = [...new Set(baseExcluded.map((s) => s.discipline).filter((d): d is string => !!d && d !== "other"))];
    lines.push({
      label: `${baseExcluded.length} ${baseExcluded.length === 1 ? "sheet" : "sheets"} with no drywall or paint work`,
      sheets: baseExcluded.map(label),
      meter: null,
      cents: 0,
      status: "free",
      note: disciplines.length
        ? `Not taken off and not billed (${disciplines.join(", ").replace(/_/g, " ")}).`
        : "Not taken off and not billed.",
    });
  }

  const sum = (st: BillLineStatus) => lines.filter((l) => l.status === st).reduce((n, l) => n + l.cents, 0);
  const billedCents = sum("billed");
  const pendingCents = sum("pending");
  const creditCents = sum("credit");
  return { lines, billedCents, pendingCents, creditCents, totalCents: billedCents + pendingCents + creditCents, pendingPrice };
}

/** Cents needed to submit the given sheets now: meter price per sheet in job order, plus rush. */
export function estimateSubmitCents(input: {
  sheets: BillSheet[];
  sets: BillSet[];
  usedThisPeriod: number;
  rush: boolean;
  currency?: string | null;
}) {
  const setSeq = new Map(input.sets.map((s) => [s.id, s.seq]));
  const prices = pendingPrices(input.sheets, input.usedThisPeriod, (id) => setSeq.get(id) ?? 0, input.currency);
  let cents = 0;
  for (const p of prices.values()) cents += p + (input.rush ? rateCard(input.currency).rushCents : 0);
  return { cents, sheets: prices.size };
}
