import Link from "next/link";
import { CrossIcon, TickIcon } from "@/components/hard-check-icons";
import { InfoTip } from "@/components/info-tip";
import { Card } from "@/components/ui/card";
import type { HardCheckCard } from "@/lib/reports/setup-view.ts";
import { cn } from "@/lib/utils";

function CardBody({ card }: { card: HardCheckCard }) {
  return (
    <>
      <div
        className={cn(
          "flex items-center gap-2 font-semibold",
          card.ok ? "text-pass" : "text-fail"
        )}
      >
        {card.ok ? (
          <TickIcon size={16} strokeWidth={2.6} />
        ) : (
          <CrossIcon size={16} strokeWidth={2.6} />
        )}
        {card.label}
        <InfoTip className="ml-0" label={`About ${card.label}`}>
          {card.help}
        </InfoTip>
      </div>
      <div className="mt-1.5 text-[22px] leading-tight font-medium tabular-nums">
        {card.value}{" "}
        <span className="text-muted-foreground text-[13px] font-normal">
          {card.valueNote}
        </span>
      </div>
      {card.failure === undefined && card.detail.length > 0 ? (
        <div className="text-muted-foreground text-xs">{card.detail}</div>
      ) : null}
    </>
  );
}

const cardClass = "gap-0 px-4 py-3.5";

/**
 * The four hard checks, one card each. A card that failed turns red, and for a
 * check the judge answers on a reply it links to the first reply that failed.
 */
export function HardCheckCards({ cards }: { cards: readonly HardCheckCard[] }) {
  return (
    <section
      aria-label="Hard checks"
      className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-3"
    >
      {cards.map((card) => {
        const tone = card.ok ? "" : "bg-fail-panel ring-fail-line";
        // The tip is a button, so the card cannot be a link around it. The link
        // is the detail line.
        return (
          <Card className={cn(cardClass, tone)} key={card.id}>
            <CardBody card={card} />
            {card.failure === undefined ? null : (
              <Link
                className="text-fail-strong mt-0.5 block text-xs underline"
                href={card.failure.href}
              >
                Read the reply
              </Link>
            )}
          </Card>
        );
      })}
    </section>
  );
}
