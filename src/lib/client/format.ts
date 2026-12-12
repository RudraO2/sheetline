// Display helpers shared by every screen. Pure functions, safe on server and client.
import { formatMoney, formatMoneyShort, formatUsd, METER_LABELS, rateCard, toCurrency, type Currency } from "@/lib/domain/pricing";
import type { Meter } from "@/lib/types";

export { formatUsd };

// The billing currency of the workspace open in this browser. Set on the client when the workspace loads
// (useWorkspace); money() and displayRates() use it when no currency is passed. Stays usd on the server.
let displayCurrency: Currency = "usd";
export function setDisplayCurrency(c: string | null | undefined) {
  if (typeof window !== "undefined") displayCurrency = toCurrency(c);
}
export const getDisplayCurrency = () => displayCurrency;

// The trade word for the board in the workspace's country: "drywall" (US, Canada), "plasterboard" (UK, Ireland,
// Australia, New Zealand). Set with the currency when the workspace loads.
let displayBoard = "drywall";
export function setDisplayBoard(word: string | null | undefined) {
  if (typeof window !== "undefined" && word) displayBoard = word;
}
export const boardWord = () => displayBoard;

/** The rate card in the workspace's currency (or the one given). */
export const displayRates = (currency?: string | null) => rateCard(currency ?? displayCurrency);

export const money = (cents: number | null | undefined, currency?: string | null) =>
  cents == null ? "–" : formatMoney(cents, currency ?? displayCurrency);

/** "$6" for whole amounts, "$6.50" otherwise. Used in short labels like "$3: re-takeoff". */
export const moneyShort = (cents: number, currency?: string | null) => formatMoneyShort(cents, currency ?? displayCurrency);

export const meterLabel = (meter: Meter | string | null | undefined) =>
  meter && meter in METER_LABELS ? METER_LABELS[meter as Meter] : meter ?? "Not metered";

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const pad = (n: number) => String(n).padStart(2, "0");

function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value == null || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "Fri 18 Dec, 2:00 PM" in the viewer's time zone. */
export function dateTime(value: string | number | Date | null | undefined) {
  const d = toDate(value);
  if (!d) return "–";
  return d.toLocaleString("en-US", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** "18 Dec 2026" */
export function dateOnly(value: string | number | Date | null | undefined) {
  const d = toDate(value);
  if (!d) return "–";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** "14:32:05" */
export function timeOnly(value: string | number | Date | null | undefined) {
  const d = toDate(value);
  if (!d) return "–";
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** "1 Dec – 31 Dec 2026" */
export function period(start: string | null | undefined, end: string | null | undefined) {
  const s = toDate(start);
  const e = toDate(end);
  if (!s || !e) return "–";
  const sameYear = s.getFullYear() === e.getFullYear();
  const left = s.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
  return `${left} – ${dateOnly(e)}`;
}

/** Splits a millisecond span into a short human label: "2d 4h", "3h 12m", "45m", "40s". */
export function spanLabel(ms: number) {
  const abs = Math.abs(ms);
  const s = Math.floor(abs / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

export type DueState = "none" | "ok" | "soon" | "late";

/** How close a due time is. "soon" = under 2 hours left. */
export function dueState(dueAt: string | null | undefined, now: number | null): DueState {
  const d = toDate(dueAt);
  if (!d || now == null) return "none";
  const left = d.getTime() - now;
  if (left <= 0) return "late";
  if (left < 2 * 3600 * 1000) return "soon";
  return "ok";
}

export function dueLabel(dueAt: string | null | undefined, now: number | null) {
  const d = toDate(dueAt);
  if (!d) return "No due time";
  if (now == null) return dateTime(d);
  const left = d.getTime() - now;
  return left > 0 ? `in ${spanLabel(left)}` : `${spanLabel(left)} ago`;
}

export const bytes = (n: number) => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
};

export const qty = (n: number, digits = 2) =>
  Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: digits }) : "–";

/** "AE101 rev 1" or "Page 4" when the title block had no sheet number. */
export function sheetLabel(sheet: { sheetNumber: string | null; revision?: string | null; pageIndex?: number }) {
  const num = sheet.sheetNumber ?? (sheet.pageIndex != null ? `Page ${sheet.pageIndex + 1}` : "Sheet");
  return sheet.revision && sheet.revision !== "0" ? `${num} rev ${sheet.revision}` : num;
}

export const DISCIPLINE_LABELS: Record<string, string> = {
  general: "General",
  civil: "Civil",
  architectural: "Architectural",
  interiors: "Interiors",
  structural: "Structural",
  mechanical: "Mechanical",
  electrical: "Electrical",
  plumbing: "Plumbing",
  fire_protection: "Fire protection",
  demolition: "Demolition",
  narrative: "Narrative",
  other: "Other",
};

export const disciplineLabel = (d: string | null | undefined) => (d ? DISCIPLINE_LABELS[d] ?? d : "–");

/** Shortens long Stripe or uuid identifiers for tables: "in_1Q2w…9XyZ". */
export function shortId(id: string | null | undefined, keep = 6) {
  if (!id) return "–";
  if (id.length <= keep * 2 + 1) return id;
  return `${id.slice(0, keep + (id.indexOf("_") >= 0 ? id.indexOf("_") + 1 : 0))}…${id.slice(-4)}`;
}
