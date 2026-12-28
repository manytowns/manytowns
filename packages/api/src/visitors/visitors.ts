/**
 * People who try the game without an account (game/visitors.ts). The game's server shows them the page
 * and remembers who is in which browser (rpgjs/src/server/visitors.ts); here they are made and deleted.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull, or, schema, sql, type Db } from "@manytowns/db";
import { emptyCharacters, emptyPictures } from "../accounts/delete-account.ts";
import { loadAvatarRegistryRecords } from "../asset-registry/repository.ts";
import type { ApiConfig } from "../config.ts";
import { plainName } from "../crossing/guests.ts";
import type { GameParts } from "../game/game.ts";
import type { DeletionTx as Tx } from "../game/people.ts";
import {
  AUTHENTIK_SUB_RECONCILIATION_PROTOCOL,
  AUTHENTIK_SUB_RECONCILIATION_PROTOCOL_SETTING,
  isHeldByAnotherRow,
  isVisitor,
  VISITOR,
} from "../identity.ts";
import { materializeGeneratedAppearance } from "../routes/viewer/creator-input.ts";
import { theme } from "../theme.ts";
import { moduleDoorOf } from "../world-registry.ts";
import { copiesOf, copyFor, isOwnDoor } from "./copies.ts";
import { createVisitorLimits } from "./limits.ts";

/** How long they are kept after they were last here. */
const KEPT_FOR = sql`interval '24 hours'`;
const FULL = "Too many people came in just now. Come back in an hour.";
const DEADLINE_MS = 5_000;

const {
  characters,
  chatMessages,
  doors,
  doorSecrets,
  papers,
  playerBans,
  playerRoomPresence,
  players,
} = schema;

type Parts = Pick<GameParts, "visitors" | "characters" | "accountDeleted">;

export type LetIn = { who: string } | { refused: string; title: string };

/** A mistake in the game's own words stops the start, not the first visitor. */
export function assertVisitors({ visitors }: Parts): void {
  const { pick, limits = {} } = visitors ?? {};
  const ids = pick?.choices.map(({ id }) => id) ?? [];
  if (pick && !ids.length) throw new Error("visitors.pick has nothing to pick from");
  if (new Set(ids).size !== ids.length) throw new Error("visitors.pick has the same id twice");
  for (const { id, picture } of pick?.choices ?? []) {
    if (picture !== undefined && !theme.file(picture)?.type.startsWith("image/"))
      throw new Error(`visitors.pick: ${id} has a picture that is not in the look: ${picture}`);
  }
  for (const [name, most] of Object.entries(limits)) {
    if (most !== undefined && !(Number.isInteger(most) && most > 0))
      throw new Error(`visitors.limits.${name} is a whole number above 0`);
  }
}

export function createVisitors(
  db: Db,
  config: Pick<ApiConfig, "gameAdmin" | "adminApiToken">,
  game: Parts,
  {
    warn = () => {},
    isHere = () => false,
    fetchImpl = (...asked) => fetch(...asked),
  }: {
    warn?: (error: unknown, message: string) => void;
    /** Whether their game is running now, however long ago they came in. */
    isHere?: (playerId: string) => boolean;
    fetchImpl?: typeof fetch;
  } = {},
) {
  const rules = game.visitors;
  const limits = createVisitorLimits(rules?.limits ?? {});

  const suggestedName = (): string =>
    rules?.names?.length
      ? rules.names[randomInt(rules.names.length)]!
      : `Visitor ${randomInt(100, 1000)}`;

  /** Where this player is sent when they go to this room. Module rooms are for everybody in the module. */
  const roomFor = (player: { id: string; authentikSub: string }, roomPath: string): string =>
    rules?.haveTownAlone && isVisitor(player) && !moduleDoorOf(roomPath)
      ? copyFor(player.id, roomPath)
      : roomPath;

  async function isBanned(ids: string[]): Promise<boolean> {
    if (!ids.length) return false;
    const [ban] = await db
      .select({ id: playerBans.id })
      .from(playerBans)
      .where(
        and(
          inArray(playerBans.playerId, ids),
          isNull(playerBans.liftedAt),
          or(isNull(playerBans.expiresAt), gt(playerBans.expiresAt, sql`now()`)),
        ),
      )
      .limit(1);
    return ban !== undefined;
  }

  /** The doors stand as staff made them, all shut. */
  async function copyDoors(tx: Tx, playerId: string): Promise<void> {
    const rows = await tx
      .select({ door: doors, secret: doorSecrets })
      .from(doors)
      .leftJoin(doorSecrets, eq(doorSecrets.doorId, doors.id))
      .where(isOwnDoor);
    const copies = rows.map(({ door, secret }) => ({ door, secret, id: randomUUID() }));
    if (!copies.length) return;
    await tx.insert(doors).values(
      copies.map(({ door, id }) => ({
        ...door,
        ...{ id, roomPath: copyFor(playerId, door.roomPath), openedAt: null },
        ...{ mapPlanId: null, planKey: null },
      })),
    );
    const secrets = copies.flatMap(({ id, secret }) =>
      secret
        ? [{ ...secret, doorId: id, lightsOut: [], touchedBy: null, touched: 0, touchedAt: null }]
        : [],
    );
    if (secrets.length) await tx.insert(doorSecrets).values(secrets);
  }

  async function make(name: string, choice: string | null): Promise<{ who: string; id: string }> {
    const who = VISITOR + randomBytes(24).toString("base64url");
    const registryRows = await loadAvatarRegistryRecords(db);
    return db.transaction(async (tx) => {
      const [player] = await tx
        .insert(players)
        .values({ authentikSub: who, email: "", gameUserUuid: randomUUID(), displayName: name })
        .returning();
      const playerId = player!.id;
      const [character] = await tx
        .insert(characters)
        .values({ playerId, name })
        .returning({ id: characters.id });
      const characterId = character!.id;
      await tx.insert(schema.playerCharacterSelections).values({ playerId, characterId });
      if (rules?.haveTownAlone) await copyDoors(tx, playerId);
      const roomOf = (roomPath: string) => roomFor(player!, roomPath);
      await rules?.made?.(tx, { playerId, characterId, choice, roomOf });
      const lookGuide = (await game.characters?.lookGuide?.(characterId, tx)) ?? undefined;
      const look = materializeGeneratedAppearance({
        ...{ seed: who, policy: "starter", registryRows, authority: "public", lookGuide },
        bodyType: randomInt(2) ? "male" : "female",
      });
      await tx.insert(schema.characterAppearance).values({ characterId, ...look });
      return { who, id: playerId };
    });
  }

  async function remove(playerId: string): Promise<boolean> {
    return db.transaction(async (tx) => {
      const [now] = await tx.select().from(players).where(eq(players.id, playerId)).for("update");
      if (!now || !isVisitor(now)) return false;
      const theirs = await tx
        .select({ id: characters.id })
        .from(characters)
        .where(eq(characters.playerId, playerId));
      const characterIds = theirs.map(({ id }) => id);
      await game.accountDeleted?.(tx, { playerId, characterIds });
      await emptyPictures(tx, playerId);
      // Here, and not with the row below, which may have to stay.
      await tx.delete(chatMessages).where(eq(chatMessages.playerId, playerId));
      const copies = copiesOf(playerId);
      await tx.delete(doors).where(sql`starts_with(${doors.roomPath}, ${copies})`);
      await tx
        .delete(papers)
        .where(
          or(
            sql`starts_with(${papers.roomPath}, ${copies})`,
            and(eq(papers.writerPlayerId, playerId), eq(papers.place, "ground")),
            characterIds.length ? inArray(papers.holderId, characterIds) : undefined,
          ),
        );
      try {
        await tx.transaction(async (inner) => {
          await inner.delete(characters).where(eq(characters.playerId, playerId));
          await inner.delete(players).where(eq(players.id, playerId));
        });
      } catch (error) {
        if (!isHeldByAnotherRow(error)) throw error;
        // A report, a ban or a whisper points at them: an empty row stays for it.
        await emptyCharacters(tx, playerId);
        await tx.execute(
          sql`SELECT set_config(${AUTHENTIK_SUB_RECONCILIATION_PROTOCOL_SETTING}, ${AUTHENTIK_SUB_RECONCILIATION_PROTOCOL}, true)`,
        );
        await tx
          .update(players)
          .set({
            authentikSub: `deleted:${playerId}`,
            displayName: "Deleted visitor",
            identityActive: false,
            roomTokenVersion: now.roomTokenVersion + 1,
            updatedAt: new Date(),
          })
          .where(eq(players.id, playerId));
      }
      return true;
    });
  }

  /** What their rooms remember is the game server's to forget. */
  async function forgetRooms(playerIds: string[]): Promise<void> {
    if (!rules?.haveTownAlone || !config.gameAdmin || !playerIds.length) return;
    try {
      const answer = await fetchImpl(new URL("/forget-rooms", config.gameAdmin.httpUrl), {
        method: "POST",
        headers: { Authorization: config.adminApiToken, "Content-Type": "application/json" },
        body: JSON.stringify({ under: playerIds.map(copiesOf) }),
        signal: AbortSignal.timeout(DEADLINE_MS),
      });
      if (!answer.ok) throw new Error(`the game answered ${answer.status}`);
    } catch (error) {
      warn(error, "the game still remembers the rooms of visitors who are gone");
    }
  }

  return {
    isOn: rules !== undefined,
    haveTownAlone: rules?.haveTownAlone === true,
    roomFor,

    /** What the page they start from says. `who`: whom this browser came in as before. */
    async page(address: string | null, who?: string) {
      if (!rules) return null;
      const known = who?.startsWith(VISITOR)
        ? await db.query.players.findFirst({
            columns: { displayName: true },
            where: and(eq(players.authentikSub, who), eq(players.identityActive, true)),
          })
        : undefined;
      const { welcome = null, pick = null, whenFull = FULL } = rules;
      return {
        ...{ welcome, pick, name: suggestedName(), me: known?.displayName ?? null },
        full: limits.isFull(address) ? whenFull : null,
      };
    },

    async letIn(asked: {
      address: string | null;
      name: string;
      choice?: string;
    }): Promise<LetIn | null> {
      if (!rules) return null;
      const { address } = asked;
      if (await isBanned(limits.from(address))) {
        return {
          title: "You can't come in",
          refused:
            "Somebody who came in from your internet address was banned. Try again tomorrow.",
        };
      }
      const place = limits.take(address);
      if (!place) return { title: "It's full right now", refused: rules.whenFull ?? FULL };
      const choices = rules.pick?.choices ?? [];
      const choice = choices.find(({ id }) => id === asked.choice) ?? choices[0];
      try {
        const { who, id } = await make(
          plainName(asked.name) || suggestedName(),
          choice?.id ?? null,
        );
        place.is(id);
        return { who };
      } catch (error) {
        place.giveBack();
        throw error;
      }
    },

    /** Deletes whoever was last here a day ago or longer. Says how many. */
    async sweep(): Promise<number> {
      const lastHere = sql`greatest(${players.createdAt}, coalesce(${playerRoomPresence.lastAccessAt}, ${players.createdAt}))`;
      const over = await db
        .select({ id: players.id })
        .from(players)
        .leftJoin(playerRoomPresence, eq(playerRoomPresence.playerId, players.id))
        .where(
          and(
            sql`starts_with(${players.authentikSub}, ${VISITOR})`,
            sql`${lastHere} < now() - ${KEPT_FOR}`,
            // Staff may have made one of them staff to try something.
            eq(players.isStaff, false),
            eq(players.isGm, false),
          ),
        );
      const gone: string[] = [];
      for (const { id } of over) {
        if (isHere(id)) continue;
        // One that can't be deleted now must not keep the others.
        try {
          if (await remove(id)) gone.push(id);
        } catch (error) {
          warn(error, "a visitor could not be deleted; trying again in an hour");
        }
      }
      await forgetRooms(gone);
      return gone.length;
    },
  };
}
export type Visitors = ReturnType<typeof createVisitors>;
