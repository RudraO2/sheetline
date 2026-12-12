// Pure job and sheet rules: status machine, due times, meter identifiers, labels. Owner: Data.
// No database or network access here, so the UI can import it too.
import type { Meter } from "../types";

export type JobStatus = "draft" | "estimating" | "queued" | "in_takeoff" | "delivered";
export type SheetStatus = "excluded" | "queued" | "in_progress" | "review" | "delivered" | "unchanged" | "credited";

/** Statuses of a sheet that is waiting at the desk (or not yet submitted): not finished, still billable. */
export const OPEN_STATUSES: SheetStatus[] = ["queued", "in_progress", "review"];
export const isOpenStatus = (s: string) => (OPEN_STATUSES as string[]).includes(s);
export type SheetKind = "base" | "revised" | "added" | "narrative";

type StatusSheet = { trade_relevant: boolean; status: SheetStatus; due_at: string | null };

/** Sheet statuses that mean the work on that sheet is finished (billed, credited or not billable). */
export const DONE_STATUSES: SheetStatus[] = ["delivered", "unchanged", "credited"];

/** Billable work that is waiting: relevant, queued, in progress or waiting for review. */
export const isPending = (s: { trade_relevant: boolean; status: SheetStatus }) => s.trade_relevant && isOpenStatus(s.status);

/** Pending and already sent to the desk (submit sets due_at). */
export const isSubmittedPending = (s: StatusSheet) => isPending(s) && s.due_at !== null;

/** Pending but not yet submitted by the customer. */
export const isUnsubmitted = (s: StatusSheet) => s.trade_relevant && s.status === "queued" && s.due_at === null;

/**
 * Job status, derived from its sheets:
 * draft (no plan set) -> estimating (sheets to submit, or nothing relevant) -> queued (at the desk, none started)
 * -> in_takeoff (at the desk, some started or done) -> delivered (nothing left at the desk or to submit).
 * Work at the desk wins over unsubmitted work, so a job with an unsubmitted addendum and sheets still
 * being measured shows in_takeoff; the UI shows unsubmitted sheets from sheet.dueAt === null.
 */
export function deriveJobStatus(hasSets: boolean, sheets: StatusSheet[]): JobStatus {
  if (!hasSets) return "draft";
  const atDesk = sheets.filter(isSubmittedPending);
  const done = sheets.filter((s) => s.trade_relevant && DONE_STATUSES.includes(s.status));
  if (atDesk.length) {
    const started = atDesk.some((s) => s.status === "in_progress" || s.status === "review") || done.length > 0;
    return started ? "in_takeoff" : "queued";
  }
  if (sheets.some(isUnsubmitted)) return "estimating";
  if (done.length) return "delivered";
  return "estimating";
}

const HOUR = 60 * 60 * 1000;

/**
 * When we promise a sheet back.
 * Rush: 24 hours after submit.
 * Standard: 24 hours before the bid is due, so the customer has a day to price it. If that is already past,
 * the bid due time itself; if the bid is already due or past, 24 hours. No bid date: 72 hours.
 */
export function computeDueAt(input: { now: Date; rush: boolean; bidDueAt: string | Date | null }): Date {
  const now = input.now.getTime();
  if (input.rush) return new Date(now + 24 * HOUR);
  if (!input.bidDueAt) return new Date(now + 72 * HOUR);
  const bid = new Date(input.bidDueAt).getTime();
  if (Number.isNaN(bid)) return new Date(now + 72 * HOUR);
  const dayBefore = bid - 24 * HOUR;
  if (dayBefore > now) return new Date(dayBefore);
  if (bid > now) return new Date(bid);
  return new Date(now + 24 * HOUR);
}

/** Meter a delivered sheet bills to. Revised sheets are re-takeoffs; base and added sheets are first takeoffs. */
export const meterForKind = (kind: SheetKind): "sheets_taken_off" | "sheets_revised" =>
  kind === "revised" ? "sheets_revised" : "sheets_taken_off";

/** Upper-case, no spaces, dashes, dots or underscores. Used only to match sheet numbers across sets. */
export const normalizeSheetNumber = (s: string | null | undefined) =>
  (s ?? "").toUpperCase().replace(/[\s\-_.]/g, "");

/** Stable key of a sheet inside a job: its sheet number, or its page when the number could not be read. */
export function sheetKey(s: { sheet_number: string | null; page_index: number; setSeq: number }) {
  const n = (s.sheet_number ?? "").toUpperCase().replace(/[^A-Z0-9.\-]/g, "").slice(0, 20);
  return n || `P${s.setSeq}-${s.page_index + 1}`;
}

/** Stripe meter event identifier: job:{jobId}:sheet:{sheetNumber}:rev:{revision}:{meter}. Max 100 chars. */
export function meterIdentifier(input: { jobId: string; sheetKey: string; revision: string; meter: Meter }) {
  const rev = (input.revision || "0").replace(/[^A-Za-z0-9.\-]/g, "").slice(0, 8) || "0";
  return `job:${input.jobId}:sheet:${input.sheetKey}:rev:${rev}:${input.meter}`.slice(0, 100);
}

/** Human label of a sheet: "AE101", "AE101 rev 1", or "Page 4" when no number was found. */
export function sheetLabel(s: { sheet_number: string | null; page_index: number; kind: SheetKind; revision: string }) {
  const base = s.sheet_number || `Page ${s.page_index + 1}`;
  return s.kind === "revised" && s.revision && s.revision !== "0" ? `${base} rev ${s.revision}` : base;
}

/** "2 h 10 min", "45 min", "3 days 2 h". */
export function formatDuration(ms: number) {
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 48) return m ? `${h} h ${m} min` : `${h} h`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh ? `${d} days ${rh} h` : `${d} days`;
}

/** Revision for a replaced sheet. Uses the title block revision when it is new; else the addendum number. */
export function revisedRevision(input: { indexRevision: string | null | undefined; previousRevision: string; addendumSeq: number; taken: Set<string> }) {
  const fromIndex = (input.indexRevision ?? "").trim();
  const candidates = [fromIndex, String(input.addendumSeq), `A${input.addendumSeq}`];
  for (const c of candidates) {
    if (c && c !== "0" && c !== input.previousRevision && !input.taken.has(c)) return c;
  }
  let n = input.addendumSeq + 1;
  while (input.taken.has(String(n))) n++;
  return String(n);
}
