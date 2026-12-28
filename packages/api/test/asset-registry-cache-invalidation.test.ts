import { describe, expect, it, vi } from "vitest";
import { invalidateAvatarPolicyCache } from "../src/asset-registry/cache-invalidation.ts";

describe("avatar policy cache invalidation", () => {
  it("uses only the dedicated avatar authority and treats origin failure as best effort", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('{"ok":true}'));
    const config = {
      avatarDeriveUrl: "http://avatar.test/",
      avatarInternalToken: "avatar-cache-test-token",
    };

    await expect(invalidateAvatarPolicyCache(config, fetchImpl)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://avatar.test/invalidate-policy",
      expect.objectContaining({
        method: "POST",
        headers: { authorization: config.avatarInternalToken },
      }),
    );

    const unavailable = vi.fn<typeof fetch>(async () => {
      throw new Error("unavailable");
    });
    await expect(invalidateAvatarPolicyCache(config, unavailable)).resolves.toBe(false);
  });
});
