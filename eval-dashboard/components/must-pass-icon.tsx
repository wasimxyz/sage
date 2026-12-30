import { CircleCheckIcon, CircleMinusIcon, CircleXIcon } from "lucide-react";

import { type MustPassResult, mustPassState } from "@/lib/reports/must-pass.ts";
import { cn } from "@/lib/utils";

const icons = {
  fail: { className: "text-fail", icon: CircleXIcon },
  partial: { className: "text-muted-foreground", icon: CircleMinusIcon },
  pass: { className: "text-pass", icon: CircleCheckIcon },
  unmeasured: { className: "text-muted-foreground", icon: CircleMinusIcon },
} as const;

/** A tick when all four must-pass checks passed, a cross when one failed, and a grey dash when some were not measured. */
export function MustPassIcon({
  className,
  result,
}: {
  className?: string;
  result: MustPassResult;
}) {
  const { className: tone, icon: Icon } = icons[mustPassState(result)];
  return (
    <Icon aria-hidden="true" className={cn("flex-none", tone, className)} />
  );
}

/** The text colour that goes with it. */
export const mustPassText = {
  fail: "text-fail-strong",
  partial: "",
  pass: "text-pass",
  unmeasured: "text-muted-foreground",
} as const;
