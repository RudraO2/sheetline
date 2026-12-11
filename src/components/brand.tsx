import Link from "next/link";
import { cn } from "@/lib/client/cn";

/** Mark: a drawing sheet with a title block strip and one highlighted revision cloud line. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-6", className)} aria-hidden>
      <rect x="2.5" y="4" width="19" height="16" rx="2" fill="#fff" stroke="currentColor" strokeWidth="1.5" />
      <path d="M16.5 4v16" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5.5 9h8M5.5 12.5h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M5.5 16h8" stroke="var(--color-accent)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Wordmark({ href = "/", className, suffix }: { href?: string; className?: string; suffix?: string }) {
  return (
    <Link href={href} className={cn("inline-flex items-center gap-2 text-ink", className)}>
      <LogoMark className="text-ink" />
      <span className="text-[15px] font-semibold tracking-tight">Sheetline</span>
      {suffix ? <span className="text-[13px] font-normal text-muted">{suffix}</span> : null}
    </Link>
  );
}
