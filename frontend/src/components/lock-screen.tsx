import { FingerprintIcon, LeafIcon } from "lucide-react";
import {
  type ChangeEvent,
  type CSSProperties,
  type FormEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useId,
  useState,
} from "react";

import { type LockStatus, startWindowDrag } from "@/bridge";
import { useLock } from "@/components/lock-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useWindowFullscreen } from "@/hooks/use-window-fullscreen";
import {
  noWayInMessage,
  passwordUnlockMessage,
  recoveryUnlockMessage,
} from "@/lib/lock-errors";
import { waitSecondsFromMs } from "@/lib/lock-wait";
import { normalizeRecoveryKey } from "@/lib/recovery-key";

export function LockScreen() {
  const {
    actions: { refresh, tryPassword, tryTouchId },
    state: { status, statusError, touchIdBusy, touchIdError },
  } = useLock();
  const fullscreen = useWindowFullscreen();
  const passwordId = useId();
  const [password, setPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [passwordFailed, setPasswordFailed] = useState(false);
  const [statusRetryBusy, setStatusRetryBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [waitSeconds, setWaitSeconds] = useState(0);

  // The wait belongs to Zig and outlives the page, so read how much of it is
  // left whenever the status is read: after a failed guess, and after a reload
  // that mounts this screen again.
  useEffect(() => {
    setWaitSeconds(waitSecondsFromMs(status?.waitRemainingMs ?? 0));
  }, [status]);

  // Zig refuses a guess inside its own wait, so this only keeps the button
  // honest while a retry would be turned away.
  useEffect(() => {
    if (waitSeconds <= 0) {
      return;
    }
    const timer = setTimeout(() => setWaitSeconds(waitSeconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [waitSeconds]);

  const submit = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      if (passwordBusy || waitSeconds > 0 || password.length === 0) {
        return;
      }
      setPasswordBusy(true);
      setError(null);
      try {
        await waitForPaintedFrame();
        const outcome = await tryPassword(password);
        if (outcome.unlocked) {
          return;
        }
        setPasswordFailed(true);
        setPassword("");
        if (outcome.tooManyAttempts) {
          setError(null);
        } else {
          setError(passwordUnlockMessage(outcome.error, status));
        }
      } catch {
        // LockProvider keeps the lock screen mounted if status cannot be read.
      } finally {
        setPasswordBusy(false);
      }
    },
    [password, passwordBusy, status, waitSeconds, tryPassword]
  );

  const handleShowRecovery = useCallback(() => {
    setError(null);
    setRecoveryMode(true);
  }, []);

  const handleHideRecovery = useCallback(() => {
    setError(null);
    setRecoveryMode(false);
  }, []);

  const handlePasswordChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      setPassword(event.target.value);
    },
    []
  );

  const handleTouchIdClick = useCallback(async () => {
    setError(null);
    setError(await tryTouchId());
  }, [tryTouchId]);

  const retryLockStatus = useCallback(async () => {
    setStatusRetryBusy(true);
    setError(null);
    try {
      await refresh();
    } catch {
      // refresh keeps the status error visible and the journal unmounted.
    } finally {
      setStatusRetryBusy(false);
    }
  }, [refresh]);

  // The recovery key is for a journal whose Keychain copy is lost or whose
  // password is forgotten, so it only shows when one was saved. The button
  // waits for a failed attempt: a wrong password, a Touch ID that did not
  // open the journal, or a wrong-guess wait left over from before a reload. It
  // shows at once when there is no password and no Touch ID to try first.
  const canUseRecoveryKey = Boolean(status?.encrypted && status.recoveryKeySet);
  const problem = unlockProblem(status, touchIdError);
  const failedAttempt = passwordFailed || problem !== null || waitSeconds > 0;
  const showRecovery = recoveryMode && canUseRecoveryKey;

  const message = lockScreenMessage(
    statusError,
    waitSeconds,
    error,
    showRecovery ? null : problem
  );

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-(image:--sky)"
      style={
        {
          "--titlebar-leading": fullscreen ? "0.5rem" : "5.375rem",
        } as CSSProperties
      }
    >
      <header
        className="absolute inset-x-0 top-0 z-10 flex h-(--titlebar-height) shrink-0 flex-col"
        data-slot="window-titlebar"
        onPointerDown={onTitlebarPointerDown}
      >
        <div className="flex h-(--titlebar-height) shrink-0 items-center pl-[calc(var(--titlebar-leading)+0.5rem)]" />
      </header>
      {/* The same room above and below, so the card sits in the middle of the
          window and still scrolls when the window is short. */}
      <main className="flex min-h-0 flex-1 overflow-y-auto px-4 py-(--titlebar-height)">
        <div className="bg-card text-card-foreground m-auto flex w-full max-w-[360px] flex-col items-center gap-6 rounded-2xl p-8 text-center shadow-(--card-shadow)">
          <div className="flex flex-col items-center gap-4">
            <LeafIcon className="text-muted-foreground size-8" />
            <div className="flex flex-col gap-1">
              <h1 className="text-xl font-semibold">Sage is locked</h1>
              <p className="text-muted-foreground text-sm text-balance">
                Unlock Sage to read and write entries.
              </p>
            </div>
          </div>
          <div className="flex w-full flex-col gap-2">
            {showRecovery ? (
              <RecoveryKeyForm
                onBack={handleHideRecovery}
                onError={setError}
                waitSeconds={waitSeconds}
              />
            ) : null}
            {!showRecovery && status?.passwordSet ? (
              <form className="flex flex-col gap-3 text-left" onSubmit={submit}>
                <div className="flex flex-col gap-2">
                  <Label htmlFor={passwordId}>Password</Label>
                  <Input
                    autoFocus
                    className="h-9"
                    disabled={passwordBusy || waitSeconds > 0}
                    id={passwordId}
                    onChange={handlePasswordChange}
                    type="password"
                    value={password}
                  />
                </div>
                <Button
                  disabled={
                    passwordBusy || waitSeconds > 0 || password.length === 0
                  }
                  size="lg"
                  type="submit"
                >
                  {passwordBusy ? <Spinner data-icon="inline-start" /> : null}
                  {passwordBusy ? "Unlocking..." : "Unlock"}
                </Button>
              </form>
            ) : null}
            {!showRecovery && status?.touchIdEnabled ? (
              <TouchIdButton
                biometrics={status.touchIdBiometrics}
                busy={touchIdBusy}
                onClick={handleTouchIdClick}
              />
            ) : null}
            {!showRecovery && canUseRecoveryKey && failedAttempt ? (
              <Button
                className="w-full"
                onClick={handleShowRecovery}
                size="lg"
                type="button"
                variant="ghost"
              >
                Use recovery key
              </Button>
            ) : null}
            {statusError ? (
              <LockStatusError
                busy={statusRetryBusy}
                message={statusError}
                onRetry={retryLockStatus}
              />
            ) : null}
            {message ? (
              <p className="text-destructive text-sm" role="alert">
                {message}
              </p>
            ) : null}
          </div>
        </div>
      </main>
    </div>
  );
}

function TouchIdButton({
  biometrics,
  busy,
  onClick,
}: {
  biometrics: boolean;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      className="w-full"
      disabled={busy}
      onClick={onClick}
      size="lg"
      variant="secondary"
    >
      {busy ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <FingerprintIcon data-icon="inline-start" />
      )}
      {biometrics ? "Use Touch ID" : "Use Mac login password"}
    </Button>
  );
}

// For a journal whose Keychain copy is lost or whose password is forgotten.
// The recovery key shares the password's wrong-guess wait, so `waitSeconds`
// disables this form the same way.
function RecoveryKeyForm({
  onBack,
  onError,
  waitSeconds,
}: {
  onBack: () => void;
  onError: (message: string | null) => void;
  waitSeconds: number;
}) {
  const {
    actions: { tryRecoveryKey },
  } = useLock();
  const recoveryId = useId();
  const [recoveryKey, setRecoveryKey] = useState("");
  const [busy, setBusy] = useState(false);
  const valid = normalizeRecoveryKey(recoveryKey) !== null;

  const handleChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setRecoveryKey(event.target.value);
  }, []);

  const submit = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      if (busy || waitSeconds > 0 || !valid) {
        return;
      }
      setBusy(true);
      onError(null);
      try {
        await waitForPaintedFrame();
        const outcome = await tryRecoveryKey(recoveryKey);
        if (outcome.unlocked) {
          return;
        }
        setRecoveryKey("");
        onError(
          outcome.tooManyAttempts ? null : recoveryUnlockMessage(outcome.error)
        );
      } catch {
        // LockProvider keeps the lock screen mounted if status cannot be read.
      } finally {
        setBusy(false);
      }
    },
    [busy, onError, recoveryKey, tryRecoveryKey, valid, waitSeconds]
  );

  return (
    <form className="flex w-full flex-col gap-3 text-left" onSubmit={submit}>
      <div className="flex flex-col gap-2">
        <Label htmlFor={recoveryId}>Recovery key</Label>
        <Input
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          autoFocus
          className="h-9 font-mono tracking-wider"
          disabled={busy || waitSeconds > 0}
          id={recoveryId}
          onChange={handleChange}
          placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
          spellCheck={false}
          value={recoveryKey}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Button
          disabled={busy || waitSeconds > 0 || !valid}
          size="lg"
          type="submit"
        >
          {busy ? <Spinner data-icon="inline-start" /> : null}
          {busy ? "Unlocking..." : "Unlock"}
        </Button>
        <Button
          disabled={busy}
          onClick={onBack}
          size="lg"
          type="button"
          variant="ghost"
        >
          Back
        </Button>
      </div>
    </form>
  );
}

function LockStatusError({
  busy,
  message,
  onRetry,
}: {
  busy: boolean;
  message: string;
  onRetry: () => Promise<void>;
}) {
  return (
    <div className="flex w-full flex-col gap-2">
      <p className="text-destructive text-sm" role="alert">
        {message}
      </p>
      <Button disabled={busy} onClick={onRetry} size="lg" variant="secondary">
        {busy ? <Spinner data-icon="inline-start" /> : null}
        {busy ? "Checking..." : "Retry"}
      </Button>
    </div>
  );
}

// What is wrong before the password box is used: Touch ID did not unlock, or
// the journal has neither a password nor Touch ID left.
function unlockProblem(
  status: LockStatus | null,
  touchIdError: string | null
): string | null {
  return touchIdError ?? noWayInMessage(status);
}

function lockScreenMessage(
  statusError: string | null,
  waitSeconds: number,
  error: string | null,
  problem: string | null
): string | null {
  if (statusError !== null) {
    return null;
  }
  if (waitSeconds > 0) {
    return waitMessage(waitSeconds);
  }
  return error ?? problem;
}

// Let the browser paint the busy label before starting the native unlock.
function waitForPaintedFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => resolve());
    });
  });
}

// `retry_wait_ms` in `src/lock.zig` is the wait Zig enforces; the screen only
// reports the seconds that are left.
function waitMessage(seconds: number): string {
  const unit = seconds === 1 ? "second" : "seconds";
  return `Too many attempts. Try again in ${seconds} ${unit}.`;
}

function onTitlebarPointerDown(event: PointerEvent<HTMLElement>) {
  if (event.button !== 0) {
    return;
  }
  const { target } = event;
  if (!(target instanceof Element)) {
    return;
  }
  if (
    target.closest(
      "button, a, input, textarea, [role='button'], [data-slot='toggle']"
    )
  ) {
    return;
  }
  startWindowDrag();
}
