import type { LockStatus } from "@/bridge";

export function shouldKeepLockScreen(
  status: Pick<LockStatus, "unlocked"> | null,
  statusError: string | null
): boolean {
  // `enabled` does not matter here. An encrypted journal stays locked even
  // when its password and Touch ID settings are gone.
  return statusError !== null || (status !== null && !status.unlocked);
}

/**
 * Whether Settings shows the encryption controls. Turning encryption on needs a
 * password or Touch ID. An encrypted journal can have neither: its lock settings
 * went missing, and the recovery key opened it.
 */
export function showsEncryptionControls(
  status: Pick<LockStatus, "encrypted" | "passwordSet" | "touchIdEnabled">
): boolean {
  return status.passwordSet || status.touchIdEnabled || status.encrypted;
}
