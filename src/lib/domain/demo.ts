// Demo workspace defaults. Fictional company, fictional contact, reserved .example email domain. Owner: Data.
import type { Address } from "../types";

export const DEMO_COMPANY = "Lone Star Drywall";
export const DEMO_CONTACT = "Estimating desk";

/** Fictional street in Austin, TX 78745. Not a real business address. */
export const DEMO_ADDRESS: Address = {
  line1: "2417 Cedar Mill Loop",
  line2: "Suite 140",
  city: "Austin",
  state: "TX",
  postal_code: "78745",
  country: "US",
};

/** One email per demo workspace so each sandbox customer is easy to find in the Stripe Dashboard. */
export const demoEmail = (workspaceId: string) => `estimating+${workspaceId.slice(0, 8)}@lonestar-drywall.example`;
