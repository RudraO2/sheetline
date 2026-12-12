// zod schemas for the core API request bodies. Owner: Data. Pure, so tests and the UI can import them.
import { z } from "zod";

const num = z
  .number()
  .nullable()
  .transform((v) => (v === null || !Number.isFinite(v) ? 0 : v));

export const pageTextSchema = z.object({
  pageIndex: z.number().int().min(0).max(5000),
  width: z.number().positive().max(100_000),
  height: z.number().positive().max(100_000),
  items: z
    .array(z.object({ str: z.string().max(5000), x: num, y: num, w: num, h: num }))
    .max(200_000),
});

export const pagesTextSchema = z.array(pageTextSchema).max(2000);

/** ISO date string (with or without offset) or null. Converted to an ISO string in UTC. */
export const isoDate = z
  .string()
  .trim()
  .max(64)
  .refine((s) => !Number.isNaN(Date.parse(s)), "must be a date, for example 2026-12-18T14:00:00Z")
  .transform((s) => new Date(s).toISOString());

export const addressSchema = z.object({
  line1: z.string().trim().min(1, "Street address is required").max(200),
  line2: z.string().trim().max(200).optional().nullable().transform((v) => v || undefined),
  city: z.string().trim().min(1, "City is required").max(100),
  state: z.string().trim().max(100).default(""),
  // Empty is allowed here only for countries without postcodes (the UAE, Hong Kong, ...); updateProfile checks the country.
  postal_code: z.string().trim().max(20).default(""),
  country: z
    .string()
    .trim()
    .length(2, "Country must be a 2-letter code like US")
    .transform((c) => c.toUpperCase()),
});

export const quantityInputSchema = z.object({
  item: z.string().trim().min(1).max(300),
  unit: z.string().trim().min(1).max(16),
  qty: z.number().finite().min(0).max(1e9),
  source: z.enum(["ai", "estimator"]).default("estimator"),
  meta: z.record(z.string(), z.unknown()).optional(),
});

export const diffBoxSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().min(0),
  h: z.number().finite().min(0),
});

/** Storage path inside a bucket: no "..", no leading slash, no backslashes. */
export const storagePath = z
  .string()
  .trim()
  .min(3)
  .max(500)
  .refine((p) => !p.includes("..") && !p.startsWith("/") && !p.includes("\\"), "is not a valid storage path");

/** Public sample shipped in /public/samples, referenced as "sample:maine-3843/drawings.pdf". */
export const SAMPLE_PATH_RE = /^sample:[a-z0-9-]+\/[a-z0-9-]+\.pdf$/;
