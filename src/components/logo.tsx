import { cn } from "@/lib/utils";

// Use a data URL for the logo as fallback
const logoUrl = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E%F0%9F%91%8B%3C/text%3E%3C/svg%3E";

export function Logo({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <img
      src={logoUrl}
      alt="Gushu"
      width={size}
      height={size}
      className={cn("select-none object-contain", className)}
      draggable={false}
      style={{ imageRendering: "auto" }}
    />
  );
}

export function Wordmark({ className }: { className?: string }) {
  return <span className={cn("font-display tracking-tight", className)}>Gushu</span>;
}
