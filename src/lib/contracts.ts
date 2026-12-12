// Cross-owner function contracts. Owner: lead.
// Each owner implements these signatures in the module named below and exports them with exactly these names.
// Stubs exist from the start so the project compiles; owners replace the stub bodies.

import type {
  Address,
  AddendumParse,
  Meter,
  PageText,
  SheetChange,
  SheetIndexEntry,
  TakeoffSuggestion,
} from "./types";

// ---------- Stripe (implemented in src/lib/stripe/index.ts) ----------
export type StripeContracts = {
  /** Creates a Stripe customer (address outside India) on a NEW test clock frozen at now, plus a finalized Quote with the three metered prices in `currency` (default usd). */
  stripeCreateCustomerWithClockAndQuote(input: {
    workspaceId: string;
    currency?: string;
    companyName: string;
    contactName: string | null;
    email: string | null;
    address: Address;
  }): Promise<{ customerId: string; testClockId: string; quoteId: string | null; quotePdfUrl: string | null }>;

  stripeUpdateCustomer(customerId: string, input: { companyName?: string; email?: string | null; address?: Address }): Promise<void>;

  /** Current time for this customer: the test clock's frozen time when a clock exists, else now. */
  stripeClockNow(testClockId: string | null): Promise<Date>;

  /** Sends one meter event. Idempotent on `identifier`. Never throws: returns ok=false with an error message instead. */
  stripeRecordUsage(input: {
    workspaceId: string;
    customerId: string;
    testClockId: string | null;
    meter: Meter;
    value: number;
    identifier: string;
  }): Promise<{ ok: boolean; error?: string; timestamp: number }>;

  /** Credits the customer can still spend this period, in minor units of the workspace currency (Stripe credit balance summary). */
  stripeAvailableCreditCents(customerId: string): Promise<number>;

  /** Credits back a late sheet: promotional credit grant scoped to the meter's price if the period is open, else a credit note on the invoice. */
  stripeGrantLateCredit(input: {
    workspaceId: string;
    customerId: string;
    meter: Meter;
    amountCents: number;
    label: string; // "Late: job Wellness Center, sheet AE101 rev 1"
    sheetId: string;
  }): Promise<{ type: "credit_grant" | "credit_note"; id: string }>;
};

// ---------- AI (implemented in src/lib/ai/index.ts, server-only) ----------
export type AiContracts = {
  /** Reads the title block text of every page and returns the sheet index, including trade relevance for drywall/paint. */
  aiSheetIndex(pages: PageText[], opts: { setKind: "base" | "addendum" }): Promise<SheetIndexEntry[]>;

  /** Reads an addendum's narrative pages and returns the official list of replaced/added/deleted sheets with the architect's words. */
  aiAddendumParse(pages: PageText[], index: SheetIndexEntry[]): Promise<AddendumParse>;

  /** Describes in one or two plain sentences what changed between the old and new crop of a sheet. PNGs as base64 (no data: prefix). */
  aiChangeSummary(input: {
    sheetNumber: string;
    title: string | null;
    oldPngBase64: string | null;
    newPngBase64: string | null;
    boxes: SheetChange["boxes"];
  }): Promise<string>;

  /** Suggests takeoff line items for drywall/paint from the sheet's text layer (legends, tags, schedules, rooms). */
  aiTakeoffAssist(input: { page: PageText; sheet: SheetIndexEntry }): Promise<TakeoffSuggestion[]>;
};

// ---------- PDF in the browser (implemented in src/lib/pdf/client.ts, "use client" only) ----------
export type PdfClientContracts = {
  /** Loads a PDF from a URL, File or ArrayBuffer. */
  loadPdf(src: string | File | ArrayBuffer): Promise<unknown /* PDFDocumentProxy */>;
  /** Extracts positioned text for every page (title block reading). */
  extractPagesText(pdf: unknown): Promise<PageText[]>;
  /** Renders one page to a PNG Blob at a target width in pixels. */
  renderPagePng(pdf: unknown, pageIndex: number, targetWidth: number): Promise<{ blob: Blob; width: number; height: number }>;
  /** Pixel-diffs two renders of the same sheet and returns changed regions. */
  diffSheets(oldPng: Blob, newPng: Blob): Promise<Omit<SheetChange, "summary">>;
};

// ---------- Pricing (implemented in src/lib/domain/pricing.ts) ----------
export type PricingContracts = {
  /** Price in cents for the next sheet on a meter, given how many sheets of that meter were already used this period. */
  unitPriceCents(meter: Meter, alreadyUsedThisPeriod: number): number;
  /** Estimate for a number of new takeoff sheets (+ rush) given usage so far this period. */
  estimateCents(input: { sheets: number; rush: boolean; usedThisPeriod: number }): number;
};
