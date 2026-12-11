/* Renders stored sheet images (signed Supabase URLs that change every hour, so next/image caching does not apply). */
import { cn } from "@/lib/client/cn";

export function SheetImage({
  src,
  alt,
  className,
  eager,
}: {
  src: string;
  alt: string;
  className?: string;
  eager?: boolean;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} className={cn("bg-white object-contain", className)} loading={eager ? "eager" : "lazy"} decoding="async" draggable={false} />
  );
}
