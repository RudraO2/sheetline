// GET /api/quote/pdf -> the Stripe quote PDF (the rate card) for this workspace, shown inline. Owner: Stripe.
// Stripe takes 11-15 s to render a quote PDF, so the bytes are cached in storage after the first download (and warmed when
// the quote is created). A workspace without a quote gets one created here.
import { handler, requireCustomer, requireWorkspace } from "@/lib/stripe/http";
import { QUOTE_PDF_ROUTE } from "@/lib/stripe";
import { createRateCardQuote, quotePdfBytes } from "@/lib/stripe/quote";
import { updateWorkspace } from "@/lib/stripe/store";

export const maxDuration = 60;

export const GET = handler(async () => {
  const ws = await requireWorkspace();
  const customerId = requireCustomer(ws);
  let quoteId = ws.stripe_quote_id;
  if (!quoteId) {
    const quote = await createRateCardQuote(customerId, ws.id, "", ws.currency);
    await updateWorkspace(ws.id, { stripe_quote_id: quote.id, quote_status: quote.status, quote_pdf_url: QUOTE_PDF_ROUTE });
    quoteId = quote.id;
  }
  const bytes = await quotePdfBytes(ws.id, quoteId);
  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": `inline; filename="sheetline-rate-card-${quoteId}.pdf"`,
      "Cache-Control": "private, max-age=600",
    },
  });
});
