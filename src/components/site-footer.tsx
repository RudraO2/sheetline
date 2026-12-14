import { cn } from "@/lib/client/cn";

/** Shown on every page. */
export function SiteFooter({ className }: { className?: string }) {
  return (
    <footer className={cn("border-t border-line px-4 py-4 text-[12px] text-muted md:px-10", className)}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-medium text-ink-2">
          <span aria-hidden className="size-1.5 rounded-full bg-warn" />
          Sandbox demo
        </span>
        <span>Test cards only. Sample drawings: State of Maine Bureau of General Services public bid documents.</span>
      </p>
    </footer>
  );
}
