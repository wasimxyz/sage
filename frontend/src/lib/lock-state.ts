import type { LockStatus } from "@/bridge";

export function shouldKeepLockScreen(
  status: Pick<LockStatus, "unlocked"> | null,
  statusError: string | null
): boolean {
  // `enabled` does not matter here. An encrypted journal stays locked even
  // when its password and Touch ID settings are gone.
  return statusError !== null || (status !== null && !status.unlocked);
}
