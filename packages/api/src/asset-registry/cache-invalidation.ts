import type { ApiConfig } from "../config.ts";

/**
 * Clear the avatar origin's bounded validation state after a policy commit.
 * Existing PNGs remain on disk, but the next request must rebind them through
 * the API's effective appearance and fails closed if that authority is unavailable.
 */
export async function invalidateAvatarPolicyCache(
  config: Pick<ApiConfig, "avatarDeriveUrl" | "avatarInternalToken">,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(
      `${config.avatarDeriveUrl.replace(/\/$/u, "")}/invalidate-policy`,
      {
        method: "POST",
        headers: { authorization: config.avatarInternalToken },
        signal: AbortSignal.timeout(2_000),
      },
    );
    return response.ok;
  } catch {
    // Runtime policy is already fail-closed. The origin's normal bounded TTL
    // remains a self-heal path if this best-effort acceleration is unavailable.
    return false;
  }
}
