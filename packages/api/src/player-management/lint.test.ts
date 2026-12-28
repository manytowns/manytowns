import { describe, expect, it } from "vitest";
import type { AuthentikSourceConnection, AuthentikUser } from "../authentik/admin-client.ts";
import { buildIdentityLint, loginProvenanceFor } from "./lint.ts";
import type { PlatformPlayerSummary } from "./types.ts";
import { setOutsideIdentity } from "../outside-identity.ts";
import { guildIdentity } from "../../test/support/outside-identity.ts";

setOutsideIdentity(guildIdentity);

const user = (overrides: Partial<AuthentikUser> = {}): AuthentikUser => ({
  pk: 1,
  username: "player@example.com",
  name: "Player",
  isActive: true,
  lastLogin: null,
  dateJoined: "2026-07-20T12:00:00.000Z",
  isSuperuser: false,
  email: "player@example.com",
  uid: "uid-1",
  path: "users",
  type: "internal",
  uuid: "00000000-0000-4000-8000-000000000001",
  lastUpdated: null,
  ...overrides,
});

const connection = (
  overrides: Partial<AuthentikSourceConnection> = {},
): AuthentikSourceConnection => ({
  pk: 10,
  userPk: 1,
  sourcePk: "source-1",
  sourceSlug: "guild-accounts",
  sourceName: "Guild accounts",
  sourceComponent: "ak-source-oauth-form",
  sourceModel: "authentik_sources_oauth.oauthsource",
  identifier: "guild:42",
  created: "2026-07-20T12:00:00.000Z",
  lastUpdated: "2026-07-20T12:00:00.000Z",
  ...overrides,
});

const player = (overrides: Partial<PlatformPlayerSummary> = {}): PlatformPlayerSummary => ({
  id: "10000000-0000-4000-8000-000000000001",
  authentikSub: "uid-1",
  gameUserUuid: "20000000-0000-4000-8000-000000000001",
  email: "player@example.com",
  displayName: "Player",
  isStaff: false,
  isGm: false,
  outsideId: "42",
  createdAt: "2026-07-20T12:00:00.000Z",
  updatedAt: "2026-07-20T12:00:00.000Z",
  ...overrides,
});

describe("player identity lint", () => {
  it("derives Guild provenance from source connections even when Authentik stores the user as internal", () => {
    expect(loginProvenanceFor([connection()])).toBe("game");
    expect(
      buildIdentityLint([user({ type: "internal" })], [connection()], [player()], {
        authentikComplete: true,
      }),
    ).toEqual([]);
  });

  it("expects no sign-in of a guest from another world", () => {
    const guest = player({ authentikSub: "guest:https://play.town.example:abc", email: "" });
    expect(buildIdentityLint([], [], [guest], { authentikComplete: true })).toEqual([]);
  });

  it("flags case-normalized duplicates and missing cross-store rows", () => {
    const findings = buildIdentityLint(
      [
        user({ email: "Player@Example.COM" }),
        user({ pk: 2, uid: "uid-2", uuid: "00000000-0000-4000-8000-000000000002" }),
      ],
      [connection()],
      [player()],
      { authentikComplete: true },
    );

    expect(findings.map((finding) => finding.code)).toEqual(
      expect.arrayContaining([
        "email-collision",
        "email-not-normalized",
        "authentik-without-platform",
      ]),
    );
  });

  it("does not manufacture missing-Authentik findings while the API sweep is unavailable", () => {
    expect(
      buildIdentityLint([], [], [player()], { authentikComplete: false }).map(
        (finding) => finding.code,
      ),
    ).not.toContain("platform-without-authentik");
  });

  it("flags a Guild source email that has drifted from the linked Authentik user", () => {
    const findings = buildIdentityLint(
      [user({ sourceEmail: "older-address@example.com" })],
      [connection()],
      [player()],
      { authentikComplete: true },
    );

    expect(findings).toEqual([
      expect.objectContaining({
        code: "connected-email-mismatch",
        repairKey: "ak-1",
        detail: expect.stringContaining("latest Guild source email"),
      }),
    ]);
  });

  it("flags Guild source email drift even before the Authentik identity has a platform row", () => {
    const findings = buildIdentityLint(
      [user({ sourceEmail: "older-address@example.com" })],
      [connection()],
      [],
      { authentikComplete: true },
    );

    expect(findings.map((finding) => finding.code)).toEqual(
      expect.arrayContaining(["authentik-without-platform", "connected-email-mismatch"]),
    );
    expect(findings.find((finding) => finding.code === "connected-email-mismatch")).toMatchObject({
      repairKey: "ak-1",
    });
  });

  it("excludes akadmin and service accounts from player lint", () => {
    const findings = buildIdentityLint(
      [
        user({ pk: 99, username: "akadmin", uid: "admin-uid" }),
        user({ pk: 100, username: "svc", uid: "svc-uid", type: "service_account" }),
      ],
      [connection({ pk: 101, userPk: 100 })],
      [],
      { authentikComplete: true },
    );
    expect(findings).toEqual([]);
  });
});
