import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_URL || "https://sheetline-app.vercel.app"),
  title: {
    default: "Sheetline: drywall takeoffs billed per sheet",
    template: "%s · Sheetline",
  },
  description:
    "Claude takes off every drawing sheet, an estimator checks it, and Stripe bills per sheet. An addendum costs only the sheets the architect replaced.",
  openGraph: {
    type: "website",
    siteName: "Sheetline",
    title: "Sheetline: drywall takeoffs, billed only for sheets that changed",
    description: "Claude takes off every sheet. An estimator checks it. You pay per sheet, and an addendum costs only the sheets the architect replaced.",
  },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = {
  themeColor: "#f7f6f3",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-canvas text-[14px] leading-normal text-ink">{children}</body>
    </html>
  );
}
