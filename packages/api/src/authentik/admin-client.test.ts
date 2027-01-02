import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  AuthentikAdminError,
  createAuthentikAdminClient,
  isProtectedAuthentikUser,
  PLAYER_MANAGEMENT_SERVICE_ACCOUNT,
} from "./admin-client.ts";
import { setOutsideIdentity } from "../outside-identity.ts";
import { guildIdentity } from "../../test/support/outside-identity.ts";

setOutsideIdentity(guildIdentity);

async function fixture(name: string): Promise<string> {
  return readFile(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");
}

function response(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function serviceAccountResponse(overrides: Record<string, unknown> = {}): Response {
  return response(
    JSON.stringify({
      user: {
        pk: 99,
        username: PLAYER_MANAGEMENT_SERVICE_ACCOUNT,
        name: "Manytowns player management",
        is_active: true,
        is_superuser: false,
        email: "",
        uid: "service-account-uid",
        type: "service_account",
        ...overrides,
      },
      original: null,
    }),
  );
}

function npcServiceAccountUser(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    pk: 72,
    username: "npc-market-crier",
    name: "npc-market-crier",
    is_active: true,
    last_login: null,
    date_joined: "2026-08-17T12:00:00Z",
    is_superuser: false,
    email: "",
    uid: "npc-authentik-uid",
    path: "goauthentik.io/service-accounts",
    type: "service_account",
    uuid: "f15db98d-9442-44cc-9a1b-739459cabd0b",
    last_updated: "2026-08-17T12:00:01Z",
    attributes: {},
    ...overrides,
  };
}

function npcCreationReceipt(): Response {
  return response(
    JSON.stringify({
      username: "npc-market-crier",
      token: "one-time-key-not-for-output",
      user_uid: "npc-authentik-uid",
      user_pk: 72,
    }),
  );
}

describe("Authentik 2026.5 admin client contracts", () => {
  it("decodes user and source-connection fixtures without treating user type as provenance", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(response(await fixture("users-page-2026.5.json")))
      .mockResolvedValueOnce(response(await fixture("source-connections-page-2026.5.json")));
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test/api/v3/",
      apiToken: "credential-not-for-output",
      fetchImpl,
    });

    const users = await client.listUsers();
    const connections = await client.listSourceConnections({
      sourceSlug: guildIdentity.source.slug,
    });

    expect(users[0]).toMatchObject({
      pk: 17,
      type: "internal",
      uid: "ak-user-uid-17",
      email: "Traveller@Example.COM",
      sourceEmail: "Guild.Source@Example.COM",
    });
    expect(connections[0]).toMatchObject({
      userPk: 17,
      sourceSlug: guildIdentity.source.slug,
      identifier: "guild:42",
    });
    expect(users[1]?.sourceEmail).toBeNull();
    expect(isProtectedAuthentikUser(users[1]!)).toBe(true);
    expect(fetchImpl.mock.calls[2]?.[0]).toBe(
      "https://auth.example.test/api/v3/sources/user_connections/all/?source__slug=guild-accounts&page=1&page_size=100",
    );
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://auth.example.test/api/v3/core/users/me/");
    for (const [, init] of fetchImpl.mock.calls) {
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer credential-not-for-output",
      );
    }
  });

  it("decodes sessions and uses the 2026.5 bulk user-session revoke contract", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(response(await fixture("sessions-page-2026.5.json")))
      .mockResolvedValueOnce(response('{"deleted":1}'));
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl,
    });

    expect(await client.listSessions(17)).toEqual([
      expect.objectContaining({
        uuid: "b93f4e7c-01e9-4f1b-a6a2-2e521c20dba5",
        userPk: 17,
      }),
    ]);
    expect(await client.revokeUserSessions(17)).toBe(1);
    expect(fetchImpl.mock.calls[2]?.[0]).toBe(
      "https://auth.example.test/api/v3/core/authenticated_sessions/bulk_delete/?user_pks=17",
    );
    expect(fetchImpl.mock.calls[2]?.[1]?.method).toBe("DELETE");
  });

  it("sends only the supported PATCH fields and uses generic source-connection deletion", async () => {
    const userFixture = JSON.parse(await fixture("users-page-2026.5.json")) as {
      results: Array<Record<string, unknown>>;
    };
    const updatedUser = {
      ...userFixture.results[0],
      email: "traveller@example.com",
      name: "New Name",
      is_active: false,
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(response(JSON.stringify(updatedUser)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test/api/v3",
      apiToken: "token",
      fetchImpl,
    });

    await client.patchUser(17, {
      email: "traveller@example.com",
      name: "New Name",
      isActive: false,
    });
    await client.deleteSourceConnection(31);

    expect(fetchImpl.mock.calls[1]?.[0]).toBe("https://auth.example.test/api/v3/core/users/17/");
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({
      method: "PATCH",
      body: JSON.stringify({
        email: "traveller@example.com",
        name: "New Name",
        is_active: false,
      }),
    });
    expect(fetchImpl.mock.calls[2]?.[0]).toBe(
      "https://auth.example.test/api/v3/sources/user_connections/all/31/",
    );
  });

  it("creates an active internal staff user without accepting password material", async () => {
    const userFixture = JSON.parse(await fixture("users-page-2026.5.json")) as {
      results: Array<Record<string, unknown>>;
    };
    const createdUser = {
      ...userFixture.results[0],
      username: "new.staff",
      email: "new.staff@example.test",
      name: "New Staff",
      is_active: true,
      type: "internal",
      path: "users/staff",
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(response(JSON.stringify(createdUser), 201));
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl,
    });

    await client.createUser({
      username: "new.staff",
      email: "new.staff@example.test",
      name: "New Staff",
    });

    expect(fetchImpl.mock.calls[1]?.[0]).toBe("https://auth.example.test/api/v3/core/users/");
    const init = fetchImpl.mock.calls[1]?.[1];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      username: "new.staff",
      email: "new.staff@example.test",
      name: "New Staff",
      is_active: true,
      type: "internal",
      path: "users/staff",
    });
    expect(String(init?.body)).not.toContain("password");
  });

  it("refuses an NPC name that is not a runtime key before any request", () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl,
    });
    for (const invalid of ["", "Market-Crier", "market--crier", "-market", "market-"]) {
      expect(() => client.createNpcIdentity({ username: `npc-${invalid}` })).toThrow(
        "NPC runtime key",
      );
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([{}, { "goauthentik.io/user/token-expires": false }])(
    "creates exactly one non-expiring NPC with preserved defaults (HTTP fixture: %j)",
    async (attributes) => {
      const oneTimePassword = "one-time-app-password-never-returned";
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(serviceAccountResponse())
        .mockResolvedValueOnce(
          response(
            JSON.stringify({
              username: "npc-market-crier",
              token: oneTimePassword,
              user_uid: "npc-authentik-uid",
              user_pk: 72,
            }),
          ),
        )
        .mockResolvedValueOnce(response(JSON.stringify(npcServiceAccountUser({ attributes }))))
        .mockResolvedValueOnce(response(JSON.stringify(npcServiceAccountUser({ attributes }))))
        .mockResolvedValueOnce(
          response(
            JSON.stringify(
              npcServiceAccountUser({ attributes: { ...attributes, manytowns_npc: true } }),
            ),
          ),
        );
      const client = createAuthentikAdminClient({
        apiUrl: "https://auth.example.test",
        apiToken: "token",
        fetchImpl,
      });

      const created = await client.createNpcIdentity({ username: "npc-market-crier" });

      expect(created).toMatchObject({
        pk: 72,
        uid: "npc-authentik-uid",
        username: "npc-market-crier",
        type: "service_account",
        path: "goauthentik.io/service-accounts",
        managedNpcMarker: "present",
      });
      expect(JSON.stringify(created)).not.toContain(oneTimePassword);
      expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([
        "https://auth.example.test/api/v3/core/users/me/",
        "https://auth.example.test/api/v3/core/users/service_account/",
        "https://auth.example.test/api/v3/core/users/72/",
        "https://auth.example.test/api/v3/core/users/72/",
        "https://auth.example.test/api/v3/core/users/72/",
      ]);
      expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({
        method: "POST",
        body: JSON.stringify({
          name: "npc-market-crier",
          create_group: false,
          expiring: false,
        }),
      });
      expect(fetchImpl.mock.calls[4]?.[1]).toMatchObject({
        method: "PATCH",
        body: JSON.stringify({ attributes: { ...attributes, manytowns_npc: true } }),
      });
      // A receipt is usable only within its creation, never to mark an old account later.
      await expect(client.markNewManagedNpc(72)).rejects.toThrow("fresh NPC creation");
      expect(fetchImpl).toHaveBeenCalledTimes(5);
    },
  );

  it.each([
    { pk: 73 },
    { uid: "another-subject" },
    { uuid: "another-uuid" },
    { username: "npc-another" },
    { name: "Another account" },
    { email: "person@example.com" },
    { type: "internal" },
    { path: "users" },
    { is_active: false },
    { is_superuser: true },
  ])("rejects identity drift before and after marking (HTTP fixture: %j)", async (drift) => {
    for (const phase of ["before", "after"]) {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(serviceAccountResponse())
        .mockResolvedValueOnce(npcCreationReceipt())
        .mockResolvedValueOnce(response(JSON.stringify(npcServiceAccountUser())))
        .mockResolvedValueOnce(
          response(JSON.stringify(npcServiceAccountUser(phase === "before" ? drift : {}))),
        )
        .mockResolvedValueOnce(
          response(
            JSON.stringify(
              npcServiceAccountUser({
                attributes: { manytowns_npc: true },
                ...(phase === "after" ? drift : {}),
              }),
            ),
          ),
        );
      const client = createAuthentikAdminClient({
        apiUrl: "https://auth.example.test",
        apiToken: "token",
        fetchImpl,
      });
      await expect(
        client.createNpcIdentity({ username: "npc-market-crier" }),
      ).rejects.toMatchObject({ operation: "create NPC identity", statusCode: null });
      expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(
        phase === "before" ? 0 : 1,
      );
      await expect(client.markNewManagedNpc(72)).rejects.toThrow("fresh NPC creation");
      expect(fetchImpl.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    }
  });

  it.each([
    { mt_email: "person@example.com" },
    { manytowns_npc: true },
    { manytowns_npc: "true" },
    { "goauthentik.io/user/token-expires": false },
  ])("refuses attributes acquired before marking (HTTP fixture: %j)", async (attributes) => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(npcCreationReceipt())
      .mockResolvedValueOnce(response(JSON.stringify(npcServiceAccountUser())))
      .mockResolvedValueOnce(response(JSON.stringify(npcServiceAccountUser({ attributes }))));
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl,
    });
    await expect(client.createNpcIdentity({ username: "npc-market-crier" })).rejects.toMatchObject({
      operation: "create NPC identity",
      statusCode: null,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it.each([
    { "goauthentik.io/user/token-expires": true },
    { "goauthentik.io/user/token-expires": "false" },
    { "goauthentik.io/user/token-expires": 0 },
    { "goauthentik.io/user/token-expires": null },
    { "goauthentik.io/user/token-expires": {} },
    { "goauthentik.io/user/token-expires": false, unknown: false },
    { manytowns_npc: true },
    { mt_email: "person@example.com" },
  ])("rejects unapproved first-response attributes (HTTP fixture: %j)", async (attributes) => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(npcCreationReceipt())
      .mockResolvedValueOnce(response(JSON.stringify(npcServiceAccountUser({ attributes }))));
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl,
    });
    await expect(client.createNpcIdentity({ username: "npc-market-crier" })).rejects.toMatchObject({
      operation: "create NPC identity",
      statusCode: null,
    });
    await expect(client.markNewManagedNpc(72)).rejects.toThrow("fresh NPC creation");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each([
    {},
    { "goauthentik.io/user/token-expires": true },
    { "goauthentik.io/user/token-expires": "false" },
    { "goauthentik.io/user/token-expires": false, unknown: false },
  ])(
    "rejects default snapshot drift before and after PATCH (HTTP fixture: %j)",
    async (attributes) => {
      const original = { "goauthentik.io/user/token-expires": false };
      for (const phase of ["before", "after"]) {
        const fetchImpl = vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(serviceAccountResponse())
          .mockResolvedValueOnce(npcCreationReceipt())
          .mockResolvedValueOnce(
            response(JSON.stringify(npcServiceAccountUser({ attributes: original }))),
          )
          .mockResolvedValueOnce(
            response(
              JSON.stringify(
                npcServiceAccountUser({ attributes: phase === "before" ? attributes : original }),
              ),
            ),
          )
          .mockResolvedValueOnce(
            response(
              JSON.stringify(
                npcServiceAccountUser({ attributes: { ...attributes, manytowns_npc: true } }),
              ),
            ),
          );
        const client = createAuthentikAdminClient({
          apiUrl: "https://auth.example.test",
          apiToken: "token",
          fetchImpl,
        });
        await expect(
          client.createNpcIdentity({ username: "npc-market-crier" }),
        ).rejects.toMatchObject({ operation: "create NPC identity", statusCode: null });
        await expect(client.markNewManagedNpc(72)).rejects.toThrow("fresh NPC creation");
        const patches = fetchImpl.mock.calls.filter(([, init]) => init?.method === "PATCH");
        expect(patches).toHaveLength(phase === "before" ? 0 : 1);
        if (phase === "after")
          expect(JSON.parse(String(patches[0]?.[1]?.body))).toEqual({
            attributes: { ...original, manytowns_npc: true },
          });
        expect(fetchImpl.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
      }
    },
  );

  it.each(["denied", "timeout", "gateway", "network", "json", "absent", "invalid"])(
    "keeps marker failure commit-ambiguous and consumes marking authority (HTTP fixture: %s)",
    async (failure) => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(serviceAccountResponse())
        .mockResolvedValueOnce(npcCreationReceipt())
        .mockResolvedValueOnce(response(JSON.stringify(npcServiceAccountUser())))
        .mockResolvedValueOnce(response(JSON.stringify(npcServiceAccountUser())))
        .mockImplementationOnce(async () => {
          if (failure === "network") throw new Error("injected network failure");
          if (failure === "json") return response("invalid JSON");
          if (["denied", "timeout", "gateway"].includes(failure))
            return response("{}", failure === "denied" ? 403 : failure === "timeout" ? 408 : 503);
          return response(
            JSON.stringify(
              npcServiceAccountUser({
                attributes: failure === "absent" ? {} : { manytowns_npc: "true" },
              }),
            ),
          );
        });
      const client = createAuthentikAdminClient({
        apiUrl: "https://auth.example.test",
        apiToken: "token",
        fetchImpl,
      });
      await expect(
        client.createNpcIdentity({ username: "npc-market-crier" }),
      ).rejects.toMatchObject({ operation: "create NPC identity", statusCode: null });
      await expect(client.markNewManagedNpc(72)).rejects.toThrow("fresh NPC creation");
      expect(fetchImpl).toHaveBeenCalledTimes(5);
    },
  );

  it("never marks an arbitrary pre-existing account (HTTP fixture)", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl,
    });
    await expect(client.markNewManagedNpc(72)).rejects.toThrow("fresh NPC creation");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("treats malformed NPC creation receipts and user drift as ambiguous without exposing the key", async () => {
    const oneTimePassword = "one-time-secret-that-must-not-leak";
    const malformedFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(
        response(
          JSON.stringify({
            username: "npc-market-crier",
            token: oneTimePassword,
            user_uid: "npc-authentik-uid",
            user_pk: 72,
            group_pk: "unexpected-group",
          }),
        ),
      );
    const malformedClient = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl: malformedFetch,
    });

    const malformedError = await malformedClient
      .createNpcIdentity({ username: "npc-market-crier" })
      .catch((error: unknown) => error);
    expect(malformedError).toMatchObject({
      operation: "create NPC identity",
      statusCode: null,
    });
    expect(String(malformedError)).not.toContain(oneTimePassword);

    const driftFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(
        response(
          JSON.stringify({
            username: "npc-market-crier",
            token: oneTimePassword,
            user_uid: "npc-authentik-uid",
            user_pk: 72,
          }),
        ),
      )
      .mockResolvedValueOnce(
        response(JSON.stringify(npcServiceAccountUser({ path: "users/service-accounts" }))),
      );
    const driftClient = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl: driftFetch,
    });
    await expect(
      driftClient.createNpcIdentity({ username: "npc-market-crier" }),
    ).rejects.toMatchObject({
      operation: "create NPC identity",
      statusCode: null,
    });
  });

  it("rejects fixture drift and never includes the token in upstream errors", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response('{"detail":"permission denied"}', 403));
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "super-secret-token",
      fetchImpl,
    });

    const error = await client.listUsers().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AuthentikAdminError);
    expect(String(error)).toContain("permission denied");
    expect(String(error)).not.toContain("super-secret-token");

    const driftFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(
        response(
          '{"pagination":{"current":1,"total_pages":1},"results":[{"pk":17,"type":"internal"}]}',
        ),
      );
    const driftClient = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl: driftFetch,
    });
    await expect(driftClient.listUsers()).rejects.toThrow("missing username");

    const missingTypeUser = JSON.parse(await fixture("users-page-2026.5.json")) as {
      results: Array<Record<string, unknown>>;
    };
    delete missingTypeUser.results[0]!.type;
    const missingTypeFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(response(JSON.stringify(missingTypeUser)));
    const missingTypeClient = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl: missingTypeFetch,
    });
    await expect(missingTypeClient.listUsers()).rejects.toThrow("missing type");

    const missingActiveUser = JSON.parse(await fixture("users-page-2026.5.json")) as {
      results: Array<Record<string, unknown>>;
    };
    delete missingActiveUser.results[0]!.is_active;
    const missingActiveFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(response(JSON.stringify(missingActiveUser)));
    const missingActiveClient = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl: missingActiveFetch,
    });
    await expect(missingActiveClient.listUsers()).rejects.toThrow("invalid is_active");

    const invalidSourceEmailUser = JSON.parse(await fixture("users-page-2026.5.json")) as {
      results: Array<Record<string, unknown>>;
    };
    invalidSourceEmailUser.results[0]!.attributes = { guild_email: 42 };
    const invalidSourceEmailFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(response(JSON.stringify(invalidSourceEmailUser)));
    const invalidSourceEmailClient = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl: invalidSourceEmailFetch,
    });
    await expect(invalidSourceEmailClient.listUsers()).rejects.toThrow(
      "invalid attributes.guild_email",
    );
  });

  it.each([
    {
      label: "create",
      expectedOperation: "create user",
      expectedStatus: 201,
      invoke: (client: ReturnType<typeof createAuthentikAdminClient>) =>
        client.createUser({
          username: "new.staff",
          email: "new.staff@example.test",
          name: "New Staff",
        }),
    },
    {
      label: "update",
      expectedOperation: "update user",
      expectedStatus: 200,
      invoke: (client: ReturnType<typeof createAuthentikAdminClient>) =>
        client.patchUser(17, { name: "Changed Name" }),
    },
    {
      label: "session revoke",
      expectedOperation: "revoke sessions",
      expectedStatus: 200,
      invoke: (client: ReturnType<typeof createAuthentikAdminClient>) =>
        client.revokeUserSessions(17),
    },
  ])(
    "classifies a successful $label response with invalid result data as an ambiguous mutation",
    async ({ expectedOperation, expectedStatus, invoke }) => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(serviceAccountResponse())
        .mockResolvedValueOnce(response("{}", expectedStatus));
      const client = createAuthentikAdminClient({
        apiUrl: "https://auth.example.test",
        apiToken: "token",
        fetchImpl,
      });

      const error = await invoke(client).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(AuthentikAdminError);
      expect(error).toMatchObject({
        operation: expectedOperation,
        statusCode: null,
      });
      expect(String(error)).toContain("accepted the mutation");
    },
  );

  it("treats mismatched create and update responses as ambiguous mutations", async () => {
    const fixturePage = JSON.parse(await fixture("users-page-2026.5.json")) as {
      results: Array<Record<string, unknown>>;
    };
    const base = fixturePage.results[0]!;
    const createFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(
        response(
          JSON.stringify({
            ...base,
            username: "different.staff",
            email: "new.staff@example.test",
            name: "New Staff",
            is_active: true,
            type: "internal",
            path: "users/staff",
          }),
          201,
        ),
      );
    const createClient = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl: createFetch,
    });
    await expect(
      createClient.createUser({
        username: "new.staff",
        email: "new.staff@example.test",
        name: "New Staff",
      }),
    ).rejects.toMatchObject({ operation: "create user", statusCode: null });

    const updateFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(response(JSON.stringify({ ...base, pk: 18, name: "Changed Name" })));
    const updateClient = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl: updateFetch,
    });
    await expect(updateClient.patchUser(17, { name: "Changed Name" })).rejects.toMatchObject({
      operation: "update user",
      statusCode: null,
    });
  });

  it("treats unexpected successful status codes and invalid revoke counts as ambiguous", async () => {
    const deleteFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(response("{}", 200));
    const deleteClient = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl: deleteFetch,
    });
    await expect(deleteClient.deleteUser(17)).rejects.toMatchObject({
      operation: "delete user",
      statusCode: null,
    });

    const revokeFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(response('{"deleted":-1}'));
    const revokeClient = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl: revokeFetch,
    });
    await expect(revokeClient.revokeUserSessions(17)).rejects.toMatchObject({
      operation: "revoke sessions",
      statusCode: null,
    });
  });

  it.each([
    [409, 409],
    [408, null],
    [500, null],
    [503, null],
  ])(
    "classifies mutation HTTP %i with commit-safe status %s",
    async (upstreamStatus, expectedStatus) => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(serviceAccountResponse())
        .mockResolvedValueOnce(response('{"detail":"upstream response"}', upstreamStatus));
      const client = createAuthentikAdminClient({
        apiUrl: "https://auth.example.test",
        apiToken: "token",
        fetchImpl,
      });

      await expect(client.deleteUser(17)).rejects.toMatchObject({
        operation: "delete user",
        statusCode: expectedStatus,
      });
    },
  );

  it("rejects human, superuser, and impersonated token identities before an admin request", async () => {
    for (const invalid of [{ username: "human-gm" }, { is_superuser: true }]) {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(serviceAccountResponse(invalid));
      const client = createAuthentikAdminClient({
        apiUrl: "https://auth.example.test",
        apiToken: "token",
        fetchImpl,
      });
      await expect(client.listUsers()).rejects.toThrow("non-superuser");
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }

    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      response(
        JSON.stringify({
          user: {
            username: PLAYER_MANAGEMENT_SERVICE_ACCOUNT,
            type: "service_account",
            is_superuser: false,
          },
          original: { username: "operator" },
        }),
      ),
    );
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl,
    });
    await expect(client.listUsers()).rejects.toThrow("impersonation");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries service-account verification after a transient first-call failure", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("temporary network failure"))
      .mockResolvedValueOnce(serviceAccountResponse())
      .mockResolvedValueOnce(response(await fixture("users-page-2026.5.json")));
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl,
    });

    await expect(client.listUsers()).rejects.toThrow("network request failed");
    await expect(client.listUsers()).resolves.toHaveLength(2);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("keeps the request timeout active while reading a stalled JSON body", async () => {
    let bodyAbortObserved = false;
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith("/core/users/me/")) return serviceAccountResponse();

      const signal = init?.signal;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const abort = () => {
            bodyAbortObserved = true;
            controller.error(signal?.reason ?? new DOMException("Aborted", "AbortError"));
          };
          if (signal?.aborted) abort();
          else signal?.addEventListener("abort", abort, { once: true });
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const client = createAuthentikAdminClient({
      apiUrl: "https://auth.example.test",
      apiToken: "token",
      fetchImpl,
      requestTimeoutMs: 250,
    });

    const error = await client.listUsers().catch((caught: unknown) => caught);

    expect(bodyAbortObserved).toBe(true);
    expect(error).toBeInstanceOf(AuthentikAdminError);
    expect(error).toMatchObject({
      operation: "list users",
      statusCode: null,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
