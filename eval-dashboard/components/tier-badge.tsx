import { Badge } from "@/components/ui/badge";
import { type CheckTier, tierLabel } from "@/lib/reports/check-info.ts";
import { cn } from "@/lib/utils";

const tierClass: Record<CheckTier, string> = {
  counted: "bg-tier-counted-soft text-tier-counted",
  hard: "bg-tier-hard-soft text-tier-hard",
  memory: "bg-tier-search-soft text-tier-search",
  other: "bg-tier-slip-soft text-tier-slip",
  rubric: "bg-tier-slip-soft text-tier-slip",
  search: "bg-tier-search-soft text-tier-search",
  slip: "bg-tier-slip-soft text-tier-slip",
};

/** The tier of a check as a small badge: Hard, Counted, Search, Memory, or Slip. */
export function TierBadge({
  className,
  tier,
}: {
  className?: string;
  tier: CheckTier;
}) {
  return (
    <Badge
      className={cn(
        "h-auto rounded-[5px] px-[7px] py-px text-[11px] leading-[1.45] font-semibold",
        tierClass[tier],
        className
      )}
    >
      {tierLabel[tier]}
    </Badge>
  );
}
