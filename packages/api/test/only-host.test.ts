import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { npcAccounts } from "../src/authentik/npc-accounts.ts";
import { loadConfig, type ApiConfig } from "../src/config.ts";
import type { PlayerRosterItem } from "../src/player-management/types.ts";
import { renderPlayerRosterRow } from "../src/routes/manager/players-page.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const env = { ...TEST_REQUIRED_SECRETS, ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN };

describe("a world where only the host logs in", () => {
  it("is asked for, and never stands beside a sign-in server", () => {
    expect(loadConfig(env).hasOnlyHost).toBe(false);
    expect(loadConfig({ ...env, HOST_LOGIN: "true" }).hasOnlyHost).toBe(true);
    const server = {
      AUTHENTIK_ADMIN_API_URL: "http://authentik-server:9000",
      AUTHENTIK_ADMIN_API_TOKEN: "test-authentik-admin-token-000000000001",
    };
    const email = { EMAIL_ACCOUNTS: "true", PRIVACY_NOTICE_FILE: "/notices/privacy.md" };
    for (const other of [server, email]) {
      expect(() => loadConfig({ ...env, ...other, HOST_LOGIN: "true" })).toThrow("HOST_LOGIN");
    }
  });

  it("gives its NPCs accounts of its own", async () => {
    const rows = [
      { uid: "npc:one", key: "robin" },
      { uid: "npc:two", key: "wren" },
    ];
    const db = { select: () => ({ from: () => ({ innerJoin: async () => rows }) }) } as never;
    expect(npcAccounts({} as ApiConfig, db)).toBeUndefined();
    const accounts = npcAccounts({ hasOnlyHost: true } as ApiConfig, db)!;
    const [robin, wren] = await accounts.listUsers();
    expect(robin).toMatchObject({ uid: "npc:one", username: "npc-robin", isActive: true });
    expect(robin!.pk).not.toBe(wren!.pk);
    expect((await accounts.getUser(wren!.pk)).uid).toBe("npc:two");
    await expect(accounts.getUser(-1)).rejects.toThrow("no such NPC");
  });

  it("says on the Players page who is the host and who a guest", () => {
    const row = (authentikSub: string, more: object = {}, onlyHost = true) =>
      renderPlayerRosterRow(
        {
          ...{ key: "p", displayName: "Tess", email: "", authentik: null, sourceConnections: [] },
          ...{ loginProvenance: "platform-only", lint: [], presence: { state: "unknown" } },
          platform: { authentikSub },
          ...more,
        } as unknown as PlayerRosterItem,
        {},
        { onlyHost },
      );
    expect(row("ada@example.com")).toContain(">host<");
    expect(row("npc:1", { isNpc: true })).toContain("no login");
    for (const onlyHost of [true, false]) {
      const guest = row("guest:https://play.city.example:abc", {}, onlyHost);
      expect(guest).toContain("from https://play.city.example");
      expect(guest).not.toContain("missing Authentik");
    }
    expect(row("somebody", {}, false)).toContain("missing Authentik");
  });

  it("takes away every part of the sign-in server, and asks the game who is there", () => {
    const read = (file: string) =>
      readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");
    const light = read("docker-compose.light.yml");
    const parts = new Set(
      read("docker-compose.yml")
        .split("\nvolumes:")[0]!
        .match(/^ {2}authentik-[a-z]+(?=:$)/gmu),
    );
    expect(parts.size).toBeGreaterThan(1);
    for (const part of parts) expect(light).toContain(`${part}: !reset null`);
    expect(light).toContain('forwardauth.address: "http://game:3000/host-check"');
  });
});
