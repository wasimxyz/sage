"use client";

import type { ReactElement, ReactNode } from "react";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * A shadcn tooltip on any element: `children` is the element you hover or
 * focus, and `content` is what the tooltip says. Give the element an
 * accessible name or text of its own; the tooltip only adds to it.
 */
export function HoverTip({
  children,
  content,
  side = "top",
}: {
  children: ReactElement;
  content: ReactNode;
  side?: "bottom" | "left" | "right" | "top";
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent className="max-w-72 text-left text-sm" side={side}>
        {content}
      </TooltipContent>
    </Tooltip>
  );
}
