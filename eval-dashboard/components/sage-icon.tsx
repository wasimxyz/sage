import { LeafIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/** Sage's leaf: the lucide leaf that Sage's app icon draws on its sky. */
export function SageIcon({ className }: { className?: string }) {
  return (
    <LeafIcon
      aria-hidden="true"
      className={cn("size-5 flex-none", className)}
    />
  );
}
