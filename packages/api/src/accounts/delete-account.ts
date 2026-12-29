import { and, eq, gt, inArray, isNull, ne, or, schema, sql, type Db } from "@manytowns/db";
import { AuthentikAdminError, type AuthentikAdminClient } from "../authentik/admin-client.ts";
import type { DeletionTx as Tx, PeopleRules } from "../game/people.ts";
import {
  AUTHENTIK_SUB_RECONCILIATION_PROTOCOL,
  AUTHENTIK_SUB_RECONCILIATION_PROTOCOL_SETTING,
  lockAuthentikIdentityKeys,
} from "../identity.ts";

/** Where the sign-up puts people (infra/authentik/email-accounts). */
export const EMAIL_USERS = "users/email";

export type Deletion =
  | "deleted"
  /** Nothing was changed: they are staff, are banned, have a home, or the sign-in didn't answer. */
  | "staff"
  | "banned"
  | "home"
  | "try-again"
  /** Whoever asked for it is no GM any more. */
  | "not-allowed";

/** Staff who delete it for somebody, and why. */
export interface DeletedBy {
  playerId: string;
  reason: string;
}

/** Its row is empty and stays only for what points at it. */
export const isDeleted = (player: { authentikSub: string }): boolean =>
  player.authentikSub.startsWith("deleted:");

type SignIns = Pick<AuthentikAdminClient, "listUsers" | "getUser" | "deleteUser">;

/**
 * Deletes somebody's account, for themselves or by a GM they asked: the sign-in, the email address, and what their characters were
 * called and looked like. The empty row stays, because reports, bans and staff's own record point
 * at it.
 *
 * The sign-in goes last, right before everything else is kept. If it fails nothing has changed and
 * they can try again. The audit row is what keeps an old browser from bringing the account back
 * (identity.ts); it has no email address in it, so they can sign up afresh with the same one.
 */
export async function deleteAccount(
  db: Db,
  signIns: SignIns,
  playerId: string,
  warn: (error: unknown, message: string) => void,
  { by, game = {} }: { by?: DeletedBy; game?: Pick<PeopleRules, "accountDeleted"> } = {},
): Promise<Deletion> {
  const player = await db.query.players.findFirst({ where: eq(schema.players.id, playerId) });
  if (!player || isDeleted(player)) return "try-again";

  let user: Awaited<ReturnType<SignIns["listUsers"]>>[number] | undefined;
  try {
    user = (await signIns.listUsers()).find(
      ({ uid, uuid }) => uid === player.authentikSub || uuid === player.authentikSub,
    );
  } catch (error) {
    warn(error, "An account could not be deleted: the sign-in didn't answer");
    return "try-again";
  }
  // Made by hand on the sign-in server: whoever runs it, or another service.
  if (user && user.path !== EMAIL_USERS) return "staff";

  try {
    return await db.transaction(async (tx) => {
      await lockAuthentikIdentityKeys(tx, [player]);
      if (by) {
        const [gm] = await tx
          .select({ isGm: schema.players.isGm, active: schema.players.identityActive })
          .from(schema.players)
          .where(eq(schema.players.id, by.playerId))
          .for("share");
        if (!gm?.isGm || !gm.active) return "not-allowed";
      }
      const [now] = await tx
        .select()
        .from(schema.players)
        .where(eq(schema.players.id, player.id))
        .for("update");
      if (!now || now.authentikSub !== player.authentikSub) return "try-again";
      if (now.isStaff || now.isGm || now.isNpc) return "staff";
      const ban = await tx.query.playerBans.findFirst({
        columns: { id: true },
        where: and(
          eq(schema.playerBans.playerId, now.id),
          isNull(schema.playerBans.liftedAt),
          or(isNull(schema.playerBans.expiresAt), gt(schema.playerBans.expiresAt, sql`now()`)),
        ),
      });
      if (ban) return "banned";
      const home = await tx.query.plotClaims.findFirst({
        columns: { id: true },
        where: and(eq(schema.plotClaims.playerId, now.id), isNull(schema.plotClaims.releasedAt)),
      });
      if (home) return "home";

      const characterIds = await emptyCharacters(tx, now.id);
      await emptyPictures(tx, now.id);
      await game.accountDeleted?.(tx, { playerId: now.id, characterIds });
      await tx.delete(schema.worldCrossings).where(eq(schema.worldCrossings.playerId, now.id));
      await tx.insert(schema.playerAdminAudit).values({
        actorPlayerId: by?.playerId ?? now.id,
        targetPlayerId: now.id,
        targetAuthentikSub: now.authentikSub,
        action: "authentik.user.delete",
        reason: by?.reason ?? "Deleted by the player",
      });
      // The database only lets the subject change for code that knows the other id beside it.
      await tx.execute(
        sql`SELECT set_config(${AUTHENTIK_SUB_RECONCILIATION_PROTOCOL_SETTING}, ${AUTHENTIK_SUB_RECONCILIATION_PROTOCOL}, true)`,
      );
      await tx
        .update(schema.players)
        .set({
          authentikSub: `deleted:${now.id}`,
          email: "",
          displayName: "Deleted player",
          identityActive: false,
          roomTokenVersion: now.roomTokenVersion + 1,
          updatedAt: new Date(),
        })
        .where(eq(schema.players.id, now.id));

      if (user) await deleteSignIn(signIns, user.pk);
      return "deleted";
    });
  } catch (error) {
    warn(error, "An account could not be deleted");
    return "try-again";
  }
}

/** A lost answer doesn't mean it is still there, so ask. */
async function deleteSignIn(signIns: SignIns, pk: number): Promise<void> {
  try {
    await signIns.deleteUser(pk);
  } catch (error) {
    try {
      await signIns.getUser(pk);
    } catch (gone) {
      if (gone instanceof AuthentikAdminError && gone.statusCode === 404) return;
    }
    throw error;
  }
}

export async function emptyCharacters(tx: Tx, playerId: string): Promise<string[]> {
  const characters = await tx
    .select({ id: schema.characters.id })
    .from(schema.characters)
    .where(eq(schema.characters.playerId, playerId));
  const ids = characters.map(({ id }) => id);
  if (ids.length === 0) return ids;
  await tx
    .delete(schema.playerCharacterSelections)
    .where(eq(schema.playerCharacterSelections.playerId, playerId));
  await tx
    .delete(schema.characterAppearance)
    .where(inArray(schema.characterAppearance.characterId, ids));
  // Whoever is in a tournament stays in its list, so that the others keep their places.
  await tx
    .update(schema.tournamentPeople)
    .set({ name: "Somebody" })
    .where(eq(schema.tournamentPeople.playerId, playerId));
  // Names are only unique for each player, and the id keeps them so.
  await tx
    .update(schema.characters)
    .set({
      name: sql`'Deleted character ' || ${schema.characters.id}`,
      notes: null,
      status: "retired",
      updatedAt: new Date(),
    })
    .where(eq(schema.characters.playerId, playerId));
  return ids;
}

/** Pictures in use stay on the maps, without a name and without the photo they were made from. */
export async function emptyPictures(tx: Tx, playerId: string): Promise<void> {
  const theirs = eq(schema.playerArt.playerId, playerId);
  await tx.delete(schema.playerArt).where(and(theirs, ne(schema.playerArt.state, "approved")));
  await tx
    .update(schema.playerArt)
    .set({
      creditName: "Deleted player",
      artistName: null,
      picture: sql`${schema.playerArt.sprite}`,
      updatedAt: new Date(),
    })
    .where(theirs);
}
