"use client";

import { useCallback, useState, useTransition } from "react";

import type { TrainingResult } from "@/components/reader-training";
import { Button } from "@/components/ui/button";

// The buttons that save a pair from the compare page. They draw the button and
// the answer and call the functions they are given: nothing here knows where a
// pair is stored. The compare page draws them only when it is given `training`.

export interface CompareTraining {
  /** Why saving is off, such as when the dashboard is not running under `make eval-dashboard-dev`. The buttons show it and stay off. */
  disabledReason?: string;
  /** Item keys (`itemId#repeat`) that already have a saved pair, so the row can say so. */
  saved: readonly string[];
  /** Saves every item listed under Fixed, A failed and B passes, as a pair that prefers B. Resolves with how many it saved. */
  saveFixed: () => Promise<
    { ok: true; saved: number } | { message: string; ok: false }
  >;
  /** Saves the first Sage reply of both sides as a pair, with the reply of `prefer` as the one to copy. */
  savePair: (input: {
    itemId: string;
    prefer: "a" | "b";
    repeat: number;
  }) => Promise<TrainingResult>;
}

/** "Save as pair, prefer A" for one item. */
export function SavePairButton({
  itemId,
  prefer,
  repeat,
  saved,
  training,
}: {
  itemId: string;
  prefer: "a" | "b";
  repeat: number;
  saved: boolean;
  training: CompareTraining;
}) {
  const [done, setDone] = useState(false);
  const [message, setMessage] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  const handleClick = useCallback(() => {
    setMessage(undefined);
    startTransition(async () => {
      const result = await training.savePair({ itemId, prefer, repeat });
      if (result.ok) {
        setDone(true);
      } else {
        setMessage(result.message);
      }
    });
  }, [itemId, prefer, repeat, training]);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        className="bg-card dark:bg-card h-9 px-3 text-[13px] font-semibold"
        disabled={training.disabledReason !== undefined || pending}
        onClick={handleClick}
        type="button"
        variant="outline"
      >
        Save as pair, prefer {prefer.toUpperCase()}
      </Button>
      <span
        aria-live="polite"
        className={
          message === undefined
            ? "text-muted-foreground text-xs"
            : "text-fail-strong text-xs"
        }
      >
        {message ?? (done || saved ? "Saved" : (training.disabledReason ?? ""))}
      </span>
    </span>
  );
}

/** "Save every fixed item as a training pair". */
export function SaveFixedButton({ training }: { training: CompareTraining }) {
  const [message, setMessage] = useState<string | undefined>();
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();
  const handleClick = useCallback(() => {
    setMessage(undefined);
    startTransition(async () => {
      const result = await training.saveFixed();
      setFailed(!result.ok);
      setMessage(
        result.ok
          ? `Saved ${result.saved} ${result.saved === 1 ? "pair" : "pairs"}`
          : result.message
      );
    });
  }, [training]);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        className="h-auto px-0 text-[13px] font-semibold"
        disabled={training.disabledReason !== undefined || pending}
        onClick={handleClick}
        type="button"
        variant="link"
      >
        Save every fixed item as a training pair
      </Button>
      <span
        aria-live="polite"
        className={
          failed ? "text-fail-strong text-xs" : "text-muted-foreground text-xs"
        }
      >
        {message ?? training.disabledReason ?? ""}
      </span>
    </span>
  );
}
