import type { ReactNode } from "react";

/** A block folded away until you open it. */
export function Folded({
  children,
  summary,
}: {
  children: ReactNode;
  summary: ReactNode;
}) {
  return (
    <details className="border-border rounded-lg border">
      <summary className="text-muted-foreground px-3 py-2 text-xs font-medium">
        {summary}
      </summary>
      <div className="border-border flex flex-col gap-3 border-t px-3 py-3">
        {children}
      </div>
    </details>
  );
}
