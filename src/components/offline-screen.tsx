import { WifiOff, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import logoUrl from "@/assets/logo.png";
import { cn } from "@/lib/utils";

interface OfflineScreenProps {
  onRetry?: () => void;
  title?: string;
  description?: string;
  className?: string;
}

export function OfflineScreen({
  onRetry = () => window.location.reload(),
  title = "Unable to connect",
  description = "Please check your internet connection and try again.",
  className
}: OfflineScreenProps) {
  return (
    <div className={cn(
      "fixed inset-0 z-[9999] flex flex-col items-center justify-center bg-[#0B0B13] px-6 text-center animate-in fade-in duration-500",
      className
    )}>
      {/* Background Aesthetic Glow */}
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 size-[300px] bg-primary/10 blur-[100px] rounded-full" />
      
      <div className="relative flex flex-col items-center gap-8">
        {/* Logo Section */}
        <div className="relative">
          <div className="absolute -inset-4 bg-primary/20 blur-2xl rounded-full opacity-50 animate-pulse" />
          <img 
            src={logoUrl} 
            alt="Gushu Logo" 
            className="size-20 relative grayscale brightness-200" 
          />
        </div>

        {/* Content Section */}
        <div className="space-y-3">
          <div className="flex items-center justify-center gap-2 text-red-400/80">
            <WifiOff className="size-5" />
            <h1 className="font-display text-2xl tracking-tight text-white sm:text-3xl">
              {title}
            </h1>
          </div>
          <p className="max-w-[280px] text-sm leading-relaxed text-slate-400 sm:max-w-xs">
            {description}
          </p>
        </div>

        {/* Action Section */}
        <Button
          onClick={onRetry}
          variant="outline"
          className="group relative h-12 w-full max-w-[200px] overflow-hidden rounded-2xl border-white/10 bg-white/5 font-medium text-white transition-all hover:bg-white/10 hover:ring-2 hover:ring-primary/50 sm:h-14"
        >
          <div className="absolute inset-0 bg-gradient-to-r from-primary/20 to-transparent opacity-0 transition-opacity group-hover:opacity-100" />
          <span className="relative flex items-center justify-center gap-2">
            <RefreshCw className="size-4 transition-transform group-hover:rotate-180 duration-500" />
            Try again
          </span>
        </Button>
      </div>

      {/* Footer Branding */}
      <div className="absolute bottom-12 opacity-30">
        <span className="text-[10px] uppercase tracking-[0.3em] font-medium text-white">
          Gushu Secure Messenger
        </span>
      </div>
    </div>
  );
}
