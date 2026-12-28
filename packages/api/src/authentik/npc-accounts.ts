/**
 * Every NPC has an account with the sign-in server, though nobody ever signs in with it. Where there
 * is no such server (`config.hasOnlyHost`), their own rows in our database stand in for it.
 */
import { createHash, randomUUID } from "node:crypto";
import { eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import type { NpcRuntimeIdentityAdmin } from "../routes/manager/npc-runtimes.ts";
import { createAuthentikAdminClient, type AuthentikUser } from "./admin-client.ts";

const NPC = "npc:";

/** The sign-in server's numbers for people are its own; these only have to stay the same. */
const numberOf = (uid: string): number =>
  createHash("sha256").update(uid).digest().readUIntBE(0, 6) + 1;

const accountOf = (uid: string, username: string): AuthentikUser => ({
  ...{ pk: numberOf(uid), uid, uuid: uid.slice(NPC.length), username, name: username, email: "" },
  ...{ isActive: true, isSuperuser: false, type: "service_account", managedNpcMarker: "present" },
  ...{ path: "", lastLogin: null, lastUpdated: null, dateJoined: new Date(0).toISOString() },
});

export function accountsWithoutServer(db: Db): NpcRuntimeIdentityAdmin {
  const { npcRuntimes, players } = schema;
  const listUsers = async () =>
    (
      await db
        .select({ uid: players.authentikSub, key: npcRuntimes.key })
        .from(npcRuntimes)
        .innerJoin(players, eq(players.id, npcRuntimes.playerId))
    ).map(({ uid, key }) => accountOf(uid, `npc-${key}`));
  return {
    listUsers,
    // Whoever asks for one writes it down with the NPC, and takes it away with them.
    createNpcIdentity: async ({ username }) => accountOf(`${NPC}${randomUUID()}`, username),
    deleteUser: async () => {},
    getUser: async (pk) => {
      const user = (await listUsers()).find((one) => one.pk === pk);
      if (!user) throw new Error("There is no such NPC");
      return user;
    },
    listSourceConnections: async () => [],
    listAllSessions: async () => [],
    listSessions: async () => [],
    revokeUserSessions: async () => 0,
  };
}

/** Undefined where neither is there: then no NPC can be made. */
export function npcAccounts(config: ApiConfig, db: Db): NpcRuntimeIdentityAdmin | undefined {
  const { authentikAdmin, hasOnlyHost } = config;
  if (authentikAdmin) {
    const { apiUrl, token } = authentikAdmin;
    return createAuthentikAdminClient({ apiUrl, apiToken: token });
  }
  return hasOnlyHost ? accountsWithoutServer(db) : undefined;
}
