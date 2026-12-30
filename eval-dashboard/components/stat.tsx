import type { ReactNode } from "react";

import { InfoTip } from "@/components/info-tip";

/** A key number: a 12px label over a 24px value. Put it in a `StatRow`. */
export function Stat({
  label,
  note,
  tip,
  value,
}: {
  label: string;
  /** A muted line under the value. */
  note?: ReactNode;
  tip?: { content: ReactNode; label: string };
  value: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-muted-foreground flex items-center text-sm">
        {label}
        {tip === undefined ? null : (
          <InfoTip label={tip.label}>{tip.content}</InfoTip>
        )}
      </dt>
      <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
      {note === undefined ? null : (
        <dd className="text-muted-foreground text-sm">{note}</dd>
      )}
    </div>
  );
}

/** A row of key numbers in equal columns. */
export function StatRow({
  children,
  wide = false,
}: {
  children: ReactNode;
  /** For a row that spans the page. The columns wrap sooner. */
  wide?: boolean;
}) {
  return (
    <dl
      className={
        wide
          ? "grid grid-cols-[repeat(auto-fit,minmax(min(120px,100%),1fr))] gap-4"
          : "grid grid-cols-[repeat(auto-fit,minmax(min(104px,100%),1fr))] gap-4"
      }
    >
      {children}
    </dl>
  );
}
