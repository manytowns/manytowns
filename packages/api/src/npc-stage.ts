import { eq, schema, type Db } from "@manytowns/db";
import { getCatalog } from "./lpc-catalog.ts";
import {
  avatarAuthorityTier,
  avatarEffectiveCacheComponent,
  avatarPolicyCacheComponent,
} from "./asset-registry/index.ts";
import { loadAvatarRegistryRecords } from "./asset-registry/repository.ts";
import { setSelectedCharacter } from "./character-selection.ts";
import { createIcLog, type IcLog } from "./chat/ic-log.ts";
import { parseWire, type RpWireMessage } from "./chat/rp-events.ts";
import type { ApiConfig } from "./config.ts";
import { activeBanForPlayer, recordRoomAccess } from "./player-management/moderation.ts";
import { roomStoragePathFromUrl } from "./registry/room-path.ts";
import { createEmitSigningAuthority } from "./routes/chat.ts";
import { wordFor } from "./town-word.ts";
import { characterWokaTexture, hasWheelchair } from "./woka.ts";

export interface NpcPresence {
  name: string;
  userUuid: string;
  textures: { id: string; url: string }[];
  roomUrl: string;
  playUrl: string;
  wamUrl: string;
  publicMapStorageUrl: string;
  internalMapStorageUrl: string;
}

export type NpcStageRefusal =
  | "runtime_not_found"
  | "launch_superseded"
  | "runtime_not_eligible"
  | "npc_banned"
  | "room_not_found"
  | "character_appearance_required"
  | "invalid_speech";

export type NpcStageResult<T> = { ok: T } | { refused: NpcStageRefusal };

/**
 * What a player gets from room access and the chat panel, for an NPC that comes
 * in without an account: who it appears as, and signed lines of speech.
 */
export interface NpcStageService {
  /** What it calls out in place of its usual round, while a game has it calling the news. */
  news(key: string): Promise<NpcStageResult<{ calls: { news: string[]; usual: string[] } | null }>>;
  presence(key: string, launchId: string): Promise<NpcStageResult<NpcPresence>>;
  speak(
    key: string,
    launchId: string,
    line: { message: unknown; x: unknown; y: unknown },
  ): Promise<NpcStageResult<{ wire: RpWireMessage; persisted: boolean }>>;
}

export type NpcStageConfig = Pick<
  ApiConfig,
  | "playUrl"
  | "publicMapStorageUrl"
  | "internalMapStorageUrl"
  | "avatarPublicUrl"
  | "avatarInternalToken"
  | "roomTokenSecret"
>;

interface OnStage {
  player: typeof schema.players.$inferSelect;
  character: typeof schema.characters.$inferSelect;
  roomUrl: string;
  /** The room's map-storage path, which speech proofs are bound to. */
  roomId: string;
}

export function createNpcStageService(
  db: Db,
  config: NpcStageConfig,
  options: {
    onWarning?: (error: unknown, message: string) => void;
    icLog?: Pick<IcLog, "keep">;
  } = {},
): NpcStageService {
  const icLog = options.icLog ?? createIcLog(db);
  const signer = createEmitSigningAuthority(config.roomTokenSecret);

  /** The runtime, if this launch still owns it and it may be on stage. */
  const onStage = async (key: string, launchId: string): Promise<NpcStageResult<OnStage>> => {
    const [row] = await db
      .select({
        runtime: schema.npcRuntimes,
        player: schema.players,
        character: schema.characters,
      })
      .from(schema.npcRuntimes)
      .innerJoin(schema.players, eq(schema.npcRuntimes.playerId, schema.players.id))
      .innerJoin(schema.characters, eq(schema.npcRuntimes.characterId, schema.characters.id))
      .where(eq(schema.npcRuntimes.key, key))
      .limit(1);
    if (!row) return { refused: "runtime_not_found" };
    const { runtime, player, character } = row;
    if (runtime.supervisorLaunchId !== launchId) return { refused: "launch_superseded" };
    if (
      !runtime.enabled ||
      runtime.possessedByPlayerId !== null ||
      !player.isNpc ||
      !player.identityActive ||
      character.playerId !== player.id
    ) {
      return { refused: "runtime_not_eligible" };
    }
    const roomUrl = new URL(runtime.roomPath, config.playUrl).toString();
    const roomId = roomStoragePathFromUrl(roomUrl, config);
    if (!roomId) return { refused: "room_not_found" };
    if ((await activeBanForPlayer(db, player.id, roomUrl)).banned) {
      return { refused: "npc_banned" };
    }
    return { ok: { player, character, roomUrl, roomId } };
  };

  return {
    news: async (key) => ({ ok: { calls: await wordFor(db, key) } }),

    async presence(key, launchId) {
      const stage = await onStage(key, launchId);
      if ("refused" in stage) return stage;
      const { player, character, roomUrl, roomId } = stage.ok;
      const appearance = await db.query.characterAppearance.findFirst({
        columns: { updatedAt: true, layers: true },
        where: eq(schema.characterAppearance.characterId, character.id),
      });
      if (!appearance) return { refused: "character_appearance_required" };

      const avatarVersion = avatarEffectiveCacheComponent(
        appearance.updatedAt,
        avatarPolicyCacheComponent(getCatalog(), await loadAvatarRegistryRecords(db)),
        avatarAuthorityTier(player),
      );
      // The nameplate and portrait lookups go by the player's selected character.
      await setSelectedCharacter(db, player.id, character.id);
      await recordRoomAccess(db, player.id, roomUrl).catch((error: unknown) =>
        options.onWarning?.(error, "npc room-access observation failed"),
      );
      return {
        ok: {
          name: character.name,
          userUuid: player.gameUserUuid,
          textures: [
            characterWokaTexture(
              character.id,
              {
                playUrl: config.playUrl,
                publicMapStorageUrl: config.publicMapStorageUrl,
                avatarPublicUrl: config.avatarPublicUrl,
                avatarCacheSigningKey: config.avatarInternalToken,
              },
              avatarVersion,
              hasWheelchair(appearance),
            ),
          ],
          roomUrl,
          playUrl: config.playUrl,
          wamUrl: new URL(
            roomId,
            `${config.internalMapStorageUrl.replace(/\/+$/, "")}/`,
          ).toString(),
          publicMapStorageUrl: config.publicMapStorageUrl,
          internalMapStorageUrl: config.internalMapStorageUrl,
        },
      };
    },

    async speak(key, launchId, line) {
      const stage = await onStage(key, launchId);
      if ("refused" in stage) return stage;
      const { player, character, roomId } = stage.ok;
      const now = Date.now();
      const candidate = parseWire({
        v: 1,
        verb: "say",
        reach: "say",
        body: line.message,
        persona: { name: character.name },
        x: line.x,
        y: line.y,
        ts: now,
      });
      if (!candidate || candidate.body.trim().length === 0) return { refused: "invalid_speech" };
      const wire = signer.attest(candidate, roomId, now);
      // As on /chat/ic/send: losing the transcript must not lose the line.
      let persisted = true;
      try {
        await icLog.keep(player.id, roomId, {
          persona: wire.persona,
          verb: "say",
          body: wire.body,
          x: wire.x,
          y: wire.y,
          txn: wire.proof.proofId,
        });
      } catch (error) {
        persisted = false;
        options.onWarning?.(error, "npc line not kept (still said aloud)");
      }
      return { ok: { wire, persisted } };
    },
  };
}
