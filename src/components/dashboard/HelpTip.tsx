import type { ReactElement, ReactNode } from "react";
import { HelpCircle } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type Side = "top" | "right" | "bottom" | "left";

/** Ícone (?) que mostra uma dica ao passar o mouse. */
export function HelpTip({ text, side = "top", className }: { text: ReactNode; side?: Side; className?: string }) {
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label="Ajuda"
          className={cn("inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full align-middle text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
          onClick={(e) => e.preventDefault()}
        >
          <HelpCircle className="h-3.5 w-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side={side} className="max-w-xs text-xs leading-relaxed">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

/** Mostra uma dica ao passar o mouse sobre o elemento filho (botão, item de menu etc.). */
export function Tip({ text, side = "top", children }: { text: ReactNode; side?: Side; children: ReactElement }) {
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} className="max-w-xs text-xs leading-relaxed">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}
