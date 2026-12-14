import { MoonStarIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { stopDream } from "@/bridge";
import { useDream } from "@/components/dream-provider";
import { Hint } from "@/components/hint";
import { useMemoryFeature } from "@/components/memory-feature-provider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogActions,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { ollamaDownDreamPrompt } from "@/lib/dream-errors";
import { formatDreamProgress } from "@/lib/dream-progress";
import { formatLastDreamed } from "@/lib/format-relative-age";
import { cn } from "@/lib/utils";

const ageTickMs = 60_000;

/**
 * Dream's row at the bottom of the sidebar, on both tabs. While Dream runs, a
 * ring at its right edge fills as it works, and hovering the row shows the
 * percent.
 */
export function DreamNavItem({ className }: { className?: string }) {
  return (
    <SidebarMenuItem>
      <DreamMenu className={className} />
    </SidebarMenuItem>
  );
}

/**
 * Dream's end and failures already toast. This covers the silent start. It
 * lives at the top of the app, because the sidebar can be closed or showing
 * another menu when Dream starts.
 */
export function DreamStartAnnouncement() {
  const {
    state: { running },
  } = useDream();
  return <output className="sr-only">{running ? "Dream started" : ""}</output>;
}

function DreamMenu({ className }: { className?: string }) {
  const {
    state: { running },
  } = useDream();
  if (running) {
    return <DreamingMenuButton className={className} />;
  }
  return <IdleDreamMenuButton className={className} />;
}

function IdleDreamMenuButton({ className }: { className?: string }) {
  const {
    actions: { prompt },
    state: { lastDreamedAt, pending },
  } = useDream();
  const now = useRelativeNow();
  const age = lastDreamedAt ? formatLastDreamed(lastDreamedAt, now) : "";
  const button = (
    <SidebarMenuButton
      className={cn("justify-between", className)}
      onClick={prompt}
    >
      <DreamMenuLabel>Dream</DreamMenuLabel>
      {pending > 0 ? <PendingDot /> : null}
    </SidebarMenuButton>
  );
  if (!age) {
    return button;
  }
  return (
    <Hint label={`Last dreamed ${age}`} side="top">
      {button}
    </Hint>
  );
}

// Sits in a 14px box, the same size as the row's icons, so it lines up with
// the shortcuts at the right edge of the other rows.
function PendingDot() {
  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center">
      <span aria-hidden className="bg-brand size-1.5 rounded-full" />
      <span className="sr-only">Needs dreaming</span>
    </span>
  );
}

// While Dream runs, its label dims, but the ring stays at full strength.
// Clicking the row asks whether to stop it.
function DreamingMenuButton({ className }: { className?: string }) {
  const {
    state: { done, total },
  } = useDream();
  const [stopOpen, setStopOpen] = useState(false);
  const progress = formatDreamProgress(done, total);
  const openStop = useCallback(() => setStopOpen(true), []);
  return (
    <>
      <Hint label={progress} side="top">
        <SidebarMenuButton
          aria-busy
          className={cn("justify-between", className)}
          onClick={openStop}
        >
          <DreamMenuLabel className="opacity-50">Dreaming…</DreamMenuLabel>
          <DreamProgressRing done={done} label={progress} total={total} />
        </SidebarMenuButton>
      </Hint>
      <StopDreamDialog onOpenChange={setStopOpen} open={stopOpen} />
    </>
  );
}

function StopDreamDialog({
  onOpenChange,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const onStop = useCallback(() => {
    setBusy(true);
    stopDream()
      .catch(() => {
        toast.error("Could not stop Dream.");
      })
      .finally(() => {
        setBusy(false);
        onOpenChange(false);
      });
  }, [onOpenChange]);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Stop Dream?</DialogTitle>
          <DialogDescription>
            What Dream finished stays saved. The next Dream picks up the rest.
          </DialogDescription>
        </DialogHeader>
        <DialogActions>
          <DialogClose render={<Button variant="secondary" />}>
            Cancel
          </DialogClose>
          <Button disabled={busy} onClick={onStop} variant="destructive">
            {busy ? <Spinner data-icon="inline-start" /> : null}
            Stop Dream
          </Button>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

const ringRadius = 6;
const ringLength = 2 * Math.PI * ringRadius;

// Fills clockwise from the top as Dream works through its items. It sits in
// the pending dot's 14px box.
function DreamProgressRing({
  done,
  label,
  total,
}: {
  done: number;
  label: string;
  total: number;
}) {
  const fraction = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center">
      <svg aria-hidden className="-rotate-90" fill="none" viewBox="0 0 14 14">
        <circle
          className="stroke-sidebar-foreground/15"
          cx="7"
          cy="7"
          r={ringRadius}
          strokeWidth="2"
        />
        <circle
          className="stroke-brand transition-[stroke-dashoffset] duration-300 motion-reduce:transition-none"
          cx="7"
          cy="7"
          r={ringRadius}
          strokeDasharray={ringLength}
          strokeDashoffset={ringLength * (1 - fraction)}
          strokeLinecap="round"
          strokeWidth="2"
        />
      </svg>
      <span className="sr-only">{label}</span>
    </span>
  );
}

function DreamMenuLabel({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("flex min-w-0 items-center gap-2", className)}>
      <MoonStarIcon />
      <span className="truncate">{children}</span>
    </span>
  );
}

export function DreamConfirmDialog() {
  const {
    actions: { dismiss },
    state: { confirmOpen, ollamaRunning },
  } = useDream();
  const onOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        dismiss();
      }
    },
    [dismiss]
  );
  return (
    <Dialog onOpenChange={onOpenChange} open={confirmOpen}>
      <DialogContent>
        {ollamaRunning ? <ConfirmDreamContent /> : <StartOllamaContent />}
      </DialogContent>
    </Dialog>
  );
}

function ConfirmDreamContent() {
  const { memoryEnabled } = useMemoryFeature();
  const {
    actions: { start },
  } = useDream();
  const onConfirm = useCallback(() => {
    start().catch(() => undefined);
  }, [start]);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Start dreaming?</DialogTitle>
        <DialogDescription>
          {memoryEnabled
            ? "Sage will read new and changed journal entries and chats, then update your topics and About you. Chat pauses until this finishes."
            : "Sage will index and summarize journal entries and chats, and title chats. Chat pauses until this finishes."}
        </DialogDescription>
      </DialogHeader>
      <DialogActions>
        <DialogClose render={<Button variant="secondary" />}>
          Cancel
        </DialogClose>
        <Button onClick={onConfirm}>Dream</Button>
      </DialogActions>
    </>
  );
}

function StartOllamaContent() {
  const {
    actions: { startOllama },
    state: { ollamaStart },
  } = useDream();
  const starting = ollamaStart.kind === "starting";
  const description =
    ollamaStart.kind === "failed" ? ollamaStart.message : ollamaDownDreamPrompt;
  const onStart = useCallback(() => {
    startOllama().catch(() => undefined);
  }, [startOllama]);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Local AI isn't running</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <DialogActions>
        <DialogClose render={<Button variant="secondary" />}>
          Cancel
        </DialogClose>
        <Button disabled={starting} onClick={onStart}>
          {starting ? <Spinner data-icon="inline-start" /> : null}
          {starting ? "Starting…" : "Start local AI"}
        </Button>
      </DialogActions>
    </>
  );
}

function useRelativeNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, ageTickMs);
    return () => {
      window.clearInterval(id);
    };
  }, []);
  return now;
}
