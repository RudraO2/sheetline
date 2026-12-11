import { cn } from "@/lib/client/cn";

/** Shown on every page. */
export function SiteFooter({ className }: { className?: string }) {
  return (
    <footer className={cn("border-t border-line px-6 py-4 text-[12px] text-muted", className)}>
      <p>
        Sandbox demo. Test cards only. Sample drawings: State of Maine Bureau of General Services public bid documents.
      </p>
    </footer>
  );
}
