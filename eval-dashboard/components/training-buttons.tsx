"use client";

import { useCallback, useState, useTransition } from "react";

import { acceptSuggestion, unmarkReply } from "@/app/training/actions";
import { Button } from "@/components/ui/button";

// The buttons of the Training page that change a mark. Each calls a server
// action and says what it answered. `disabledReason` turns the button off, and
// the text is its tooltip, for a build that cannot save.

/** Takes the mark off a reply. */
export function UnmarkButton({
  disabledReason,
  id,
}: {
  disabledReason?: string;
  id: string;
}) {
  const [message, setMessage] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  const handleClick = useCallback(() => {
    setMessage(undefined);
    startTransition(async () => {
      const result = await unmarkReply(id);
      if (!result.ok) {
        setMessage(result.message);
      }
    });
  }, [id]);
  return (
    <span className="inline-flex items-center gap-2">
      {message === undefined ? null : (
        <span className="text-fail-strong text-xs" role="alert">
          {message}
        </span>
      )}
      <Button
        className="bg-card dark:bg-card h-8 px-2.5 text-xs font-semibold"
        disabled={disabledReason !== undefined || pending}
        onClick={handleClick}
        title={disabledReason}
        type="button"
        variant="outline"
      >
        Unmark
      </Button>
    </span>
  );
}

/** Saves a suggested reply as a good example. */
export function AcceptButton({
  disabledReason,
  itemId,
  repeat,
  setupId,
  sweepId,
  turn,
}: {
  disabledReason?: string;
  itemId: string;
  repeat: number;
  setupId: string;
  sweepId: string;
  turn: number;
}) {
  const [message, setMessage] = useState<string | undefined>();
  const [accepted, setAccepted] = useState(false);
  const [pending, startTransition] = useTransition();
  const handleClick = useCallback(() => {
    setMessage(undefined);
    startTransition(async () => {
      const result = await acceptSuggestion(
        { itemId, repeat, setupId, sweepId },
        turn
      );
      if (result.ok) {
        setAccepted(true);
      } else {
        setMessage(result.message);
      }
    });
  }, [itemId, repeat, setupId, sweepId, turn]);
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button
        className="h-9 px-3.5 text-[13px] font-semibold"
        disabled={disabledReason !== undefined || pending || accepted}
        onClick={handleClick}
        title={disabledReason}
        type="button"
        variant={accepted ? "outline" : "default"}
      >
        {accepted ? "Accepted" : "Accept"}
      </Button>
      {message === undefined ? null : (
        <span className="text-fail-strong text-xs" role="alert">
          {message}
        </span>
      )}
    </span>
  );
}
