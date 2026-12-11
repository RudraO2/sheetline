// STUB. Owner: Stripe. Replace the bodies; keep the exported names and signatures (see src/lib/contracts.ts).
import "server-only";
import type { StripeContracts } from "../contracts";

const todo = (name: string) => () => {
  throw new Error(`${name} not implemented yet`);
};

export const stripeCreateCustomerWithClockAndQuote: StripeContracts["stripeCreateCustomerWithClockAndQuote"] = todo("stripeCreateCustomerWithClockAndQuote");
export const stripeUpdateCustomer: StripeContracts["stripeUpdateCustomer"] = todo("stripeUpdateCustomer");
export const stripeClockNow: StripeContracts["stripeClockNow"] = async () => new Date();
export const stripeAvailableCreditCents: StripeContracts["stripeAvailableCreditCents"] = async () => 0;
export const stripeRecordUsage: StripeContracts["stripeRecordUsage"] = todo("stripeRecordUsage");
export const stripeGrantLateCredit: StripeContracts["stripeGrantLateCredit"] = todo("stripeGrantLateCredit");
