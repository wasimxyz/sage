import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { type CheckTier, tierLabel } from "@/lib/reports/check-info.ts";
import { cn } from "@/lib/utils";

const toneClass = {
  default: "bg-muted text-muted-foreground",
  fail: "bg-fail-soft text-fail-strong",
  pass: "bg-pass-soft text-pass",
  warn: "bg-warn-soft text-warn",
} as const;

export type ChipTone = keyof typeof toneClass;

/** A shadcn badge for a status, 20px high. A setting is plain text, not a chip. */
export function Chip({
  children,
  className,
  tone = "default",
}: {
  children: ReactNode;
  className?: string;
  tone?: ChipTone;
}) {
  return (
    <Badge
      className={cn("rounded-full", toneClass[tone], className)}
      variant="secondary"
    >
      {children}
    </Badge>
  );
}

/** The tier of a check: Must-pass in the fail colours, and every other tier in grey. */
export function TierChip({ tier }: { tier: CheckTier }) {
  return (
    <Chip tone={tier === "hard" ? "fail" : "default"}>{tierLabel[tier]}</Chip>
  );
}
