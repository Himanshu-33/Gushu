import { cn } from "@/lib/utils";

// Use the official brand logo asset
const logoUrl = "/__l5e/assets-v1/df9f9834-b883-44f1-b4d1-b15875d100b4/gushu-logo.png";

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
