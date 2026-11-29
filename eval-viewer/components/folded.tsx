import type { ReactNode } from "react";

/** A block folded away until you open it. The tool calls of a turn use the same look. */
export function Folded({
  children,
  summary,
}: {
  children: ReactNode;
  summary: ReactNode;
}) {
  return (
    <details className="rounded-md border">
      <summary className="text-muted-foreground px-3 py-2 text-xs">
        {summary}
      </summary>
      <div className="flex flex-col gap-3 border-t px-3 py-3">{children}</div>
    </details>
  );
}
