// Links into the Stripe Dashboard (test mode) for the objects behind this demo customer.
// NEXT_PUBLIC_STRIPE_ACCOUNT_ID (the sandbox account id, not a secret) makes the links open the right account when the
// person is signed in to several; without it they open the currently selected account.

const ACCOUNT = process.env.NEXT_PUBLIC_STRIPE_ACCOUNT_ID?.trim() || null;

export function dashboardUrl(path: string) {
  return `https://dashboard.stripe.com/${ACCOUNT ? `${ACCOUNT}/` : ""}test/${path.replace(/^\/+/, "")}`;
}

export const stripeLinks = {
  customer: (id: string) => dashboardUrl(`customers/${id}`),
  subscription: (id: string) => dashboardUrl(`subscriptions/${id}`),
  invoice: (id: string) => dashboardUrl(`invoices/${id}`),
  invoicesOf: (customerId: string) => dashboardUrl(`invoices?customer=${encodeURIComponent(customerId)}`),
  simulations: () => dashboardUrl("billing/subscriptions/simulations"),
  meters: () => dashboardUrl("billing/meters"),
  events: () => dashboardUrl("events"),
  quote: (id: string) => dashboardUrl(`quotes/${id}`),
};
