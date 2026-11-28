import { CheckIcon, CopyIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

/**
 * Copying a recovery key puts it on the clipboard, where other apps and
 * Universal Clipboard can read it. `clear` replaces it once the person says
 * they saved the key, and again when the screen goes away.
 */
export function useRecoveryKeyClipboard(recoveryKey: string) {
  const [copied, setCopied] = useState(false);
  const copiedKey = useRef<string | null>(null);

  const clear = useCallback(() => {
    setCopied(false);
    if (copiedKey.current === null) {
      return;
    }
    copiedKey.current = null;
    navigator.clipboard.writeText("").catch(() => undefined);
  }, []);

  useEffect(() => clear, [clear]);

  const copy = useCallback(() => {
    navigator.clipboard
      .writeText(recoveryKey)
      .then(() => {
        copiedKey.current = recoveryKey;
        setCopied(true);
      })
      .catch(() => toast.error("Could not copy the recovery key."));
  }, [recoveryKey]);

  return { clear, copied, copy };
}

/** The Copy button. It says Copied for as long as the key is on the clipboard. */
function RecoveryKeyCopyButton({
  copied,
  label,
  onCopy,
}: {
  copied: boolean;
  /** What the button says before the key is copied, like "Copy". */
  label: string;
  onCopy: () => void;
}) {
  const text = copied ? "Copied" : label;
  return (
    <Button
      aria-label="Copy recovery key"
      onClick={onCopy}
      size="sm"
      type="button"
      variant="secondary"
    >
      {copied ? (
        <CheckIcon data-icon="inline-start" />
      ) : (
        <CopyIcon data-icon="inline-start" />
      )}
      {text}
    </Button>
  );
}

/** Says the clipboard is cleared once the person moves on. Shown after a copy. */
function RecoveryKeyClipboardNote({ copied }: { copied: boolean }) {
  if (!copied) {
    return null;
  }
  return (
    <p className="text-muted-foreground text-sm">
      Sage clears your clipboard when you continue.
    </p>
  );
}

/**
 * The key as it is written, with its dashes, on one line in a gray box, and
 * the Copy button under it. Used by the Settings dialogs, which are too
 * narrow to fit the button beside the key. Sage generates the key and the
 * page only shows it.
 */
export function RecoveryKeyBox({
  copied,
  onCopy,
  recoveryKey,
}: {
  copied: boolean;
  onCopy: () => void;
  recoveryKey: string;
}) {
  return (
    <>
      <div className="bg-muted flex flex-col items-center gap-3 rounded-lg px-4 py-3">
        {/* No line break at a dash. */}
        <p className="font-mono text-base tracking-wider whitespace-nowrap select-all">
          {recoveryKey}
        </p>
        <RecoveryKeyCopyButton copied={copied} label="Copy" onCopy={onCopy} />
      </div>
      <RecoveryKeyClipboardNote copied={copied} />
    </>
  );
}

/**
 * The key on one line in a card, with the Copy button centered under it. Used
 * by first-launch setup, where the key is the whole screen.
 */
export function RecoveryKeyCard({
  copied,
  onCopy,
  recoveryKey,
}: {
  copied: boolean;
  onCopy: () => void;
  recoveryKey: string;
}) {
  return (
    <div className="bg-card flex flex-col items-center gap-4 rounded-xl border px-6 py-6 text-center">
      <p className="font-mono text-xl tracking-wider select-all">
        {recoveryKey}
      </p>
      <RecoveryKeyCopyButton copied={copied} label="Copy key" onCopy={onCopy} />
      <RecoveryKeyClipboardNote copied={copied} />
    </div>
  );
}
