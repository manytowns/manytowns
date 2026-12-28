const MAX_ADMIN_REASON_LENGTH = 2_000;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

/** Normalize the mandatory reason shared by governed player-admin mutations. */
export function normalizeAdminReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const reason = value.trim();
  if (!reason || reason.length > MAX_ADMIN_REASON_LENGTH || CONTROL_CHARACTERS.test(reason)) {
    return null;
  }
  return reason;
}
