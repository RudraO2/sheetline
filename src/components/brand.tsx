import Link from "next/link";
import { cn } from "@/lib/client/cn";

/**
 * Mark: one drawing sheet with its title-block strip on the right, two lines of drawing,
 * and one measured line in brand blue. Same drawing as public/brand/logo-mark.svg.
 */
export function LogoMark({ className, paper = "#fff" }: { className?: string; paper?: string }) {
  return (
    <svg viewBox="5 14 54 36" className={cn("h-5 w-[30px]", className)} aria-hidden fill="none">
      <rect x="7" y="16" width="50" height="32" rx="3.5" fill={paper} stroke="currentColor" strokeWidth="2.8" />
      <path d="M46.6 16v32M46.6 29.8H57M46.6 37.8H57" stroke="currentColor" strokeWidth="2.4" />
      <path d="M12.8 25.8h29.6M12.8 32h20.4" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
      <path d="M12.8 38.8h29.2M12.8 36.4v4.8M42 36.4v4.8" stroke="var(--color-accent)" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export function Wordmark({
  href = "/",
  className,
  suffix,
  tone = "light",
}: {
  href?: string;
  className?: string;
  suffix?: string;
  /** "dark" for use on an ink background: white lines, see-through sheet. */
  tone?: "light" | "dark";
}) {
  const dark = tone === "dark";
  return (
    <Link href={href} className={cn("group inline-flex items-center gap-2.5", dark ? "text-white" : "text-ink", className)}>
      <LogoMark paper={dark ? "transparent" : "#fff"} className="transition-transform duration-300 group-hover:-rotate-3" />
      <span className="text-[16px] font-semibold tracking-[-0.02em]">Sheetline</span>
      {suffix ? <span className={cn("text-[13px] font-normal", dark ? "text-white/60" : "text-muted")}>{suffix}</span> : null}
    </Link>
  );
}
