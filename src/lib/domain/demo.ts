// Demo workspace defaults. Fictional companies, fictional contacts, reserved .example email domains. Owner: Data.
// Two personas: "us" (Lone Star Drywall, Austin TX, US dollars, imperial) is the default; "uk" (Northgate Plasterboard,
// Manchester, British pounds, metric) shows the same product for a contractor outside the US.
import type { Address } from "../types";
import type { Currency } from "./pricing";
import type { UnitSystem } from "./locale";

export type PersonaKey = "us" | "uk";

export type Persona = {
  key: PersonaKey;
  company: string;
  contact: string;
  address: Address;
  currency: Currency;
  unitSystem: UnitSystem;
  /** Email domain under the reserved .example TLD, so no real inbox is ever addressed. */
  emailDomain: string;
};

export const PERSONAS: Record<PersonaKey, Persona> = {
  us: {
    key: "us",
    company: "Lone Star Drywall",
    contact: "Estimating desk",
    /** Fictional street in Austin, TX 78745. Not a real business address. */
    address: {
      line1: "2417 Cedar Mill Loop",
      line2: "Suite 140",
      city: "Austin",
      state: "TX",
      postal_code: "78745",
      country: "US",
    },
    currency: "usd",
    unitSystem: "imperial",
    emailDomain: "lonestar-drywall.example",
  },
  uk: {
    key: "uk",
    company: "Northgate Plasterboard Ltd",
    contact: "Estimating team",
    /** Fictional street in Manchester. Not a real business address. */
    address: {
      line1: "Unit 7, Tanners Yard",
      line2: "48 Kettle Street",
      city: "Manchester",
      state: "",
      postal_code: "M4 6BF",
      country: "GB",
    },
    currency: "gbp",
    unitSystem: "metric",
    emailDomain: "northgate-plasterboard.example",
  },
};

export const DEFAULT_PERSONA: PersonaKey = "us";

/** "uk" for ?persona=uk (also "gb"), else the default US persona. */
export function toPersonaKey(v: string | null | undefined): PersonaKey {
  const s = (v ?? "").trim().toLowerCase();
  return s === "uk" || s === "gb" ? "uk" : "us";
}

// Kept for old call sites: the default (US) persona.
export const DEMO_COMPANY = PERSONAS.us.company;
export const DEMO_CONTACT = PERSONAS.us.contact;
export const DEMO_ADDRESS: Address = PERSONAS.us.address;

/** One email per demo workspace so each sandbox customer is easy to find in the Stripe Dashboard. */
export const demoEmail = (workspaceId: string, persona: PersonaKey = "us") =>
  `estimating+${workspaceId.slice(0, 8)}@${PERSONAS[persona].emailDomain}`;
