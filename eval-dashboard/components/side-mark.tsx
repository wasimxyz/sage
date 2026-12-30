import { cn } from "@/lib/utils";

/** The round A or B mark that names a side of a comparison. */
export function SideMark({ letter }: { letter: "A" | "B" }) {
  return (
    <span
      className={cn(
        "flex size-6 flex-none items-center justify-center rounded-full text-xs font-semibold",
        letter === "A" ? "bg-muted" : "bg-primary text-primary-foreground"
      )}
    >
      {letter}
    </span>
  );
}
