import type { PeopleRules } from "../game/people.ts";
import { and, eq, schema, sql, type Db } from "@manytowns/db";
import { fitted } from "../routes/viewer/creator-fit.ts";
import { normalizeAdminReason } from "./admin-reason.ts";
import { lockModerationPlayerRows } from "./moderation.ts";
import type { PlayerMutationError } from "./types.ts";

export const STAFF_APPEARANCE_AUDIT_ACTION = "character.appearance.staff_change";

export interface CharacterAppearanceValues {
  bodyBase: typeof schema.characterAppearance.$inferSelect.bodyBase;
  bodyType: string;
  skinTint: string;
  layers: unknown;
  paletteClass: string;
  matchesPhysrep: boolean;
  markerBody: string | null;
}

export type CharacterAppearanceRow = typeof schema.characterAppearance.$inferSelect;

export type StaffAppearanceChange =
  | {
      kind: "edit";
      values: CharacterAppearanceValues;
      expectedAppearanceUpdatedAt: string | null;
    }
  | { kind: "reset" };

export interface ChangeStaffCharacterAppearanceInput {
  actorPlayerId: string;
  characterId: string;
  expectedTargetPlayerId: string;
  reason: string;
  change: StaffAppearanceChange;
  /** What a reset goes back to, when the game has a say. */
  lookGuide?: NonNullable<PeopleRules["characters"]>["lookGuide"];
  now?: () => Date;
}

export type StaffAppearanceMutationResult =
  { ok: true; notice: string; appearance: CharacterAppearanceRow } | PlayerMutationError;

type AppearanceTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

function failure(
  statusCode: PlayerMutationError["statusCode"],
  title: string,
  message: string,
): PlayerMutationError {
  return { ok: false, statusCode, title, message };
}

function appearanceValues(row: CharacterAppearanceRow): CharacterAppearanceValues {
  return {
    bodyBase: row.bodyBase,
    bodyType: row.bodyType,
    skinTint: row.skinTint,
    layers: row.layers,
    paletteClass: row.paletteClass,
    matchesPhysrep: row.matchesPhysrep,
    markerBody: row.markerBody,
  };
}

function auditSnapshot(
  characterId: string,
  changeKind: StaffAppearanceChange["kind"],
  row: CharacterAppearanceRow | undefined,
) {
  return {
    characterId,
    changeKind,
    appearanceUpdatedAt: row?.updatedAt.toISOString() ?? null,
    appearance: row ? appearanceValues(row) : null,
  };
}

async function lockedAppearance(
  tx: AppearanceTransaction,
  characterId: string,
): Promise<CharacterAppearanceRow | undefined> {
  const [appearance] = await tx
    .select()
    .from(schema.characterAppearance)
    .where(eq(schema.characterAppearance.characterId, characterId))
    .for("update");
  return appearance;
}

/**
 * Apply a GM-authored appearance edit or reset with the authority check, write,
 * and player-visible audit source committed atomically.
 */
export async function changeStaffCharacterAppearance(
  db: Db,
  input: ChangeStaffCharacterAppearanceInput,
): Promise<StaffAppearanceMutationResult> {
  const reason = normalizeAdminReason(input.reason);
  if (!reason) return failure(400, "Reason required", "Enter a valid audit reason.");

  const expectedRevision =
    input.change.kind === "edit" && input.change.expectedAppearanceUpdatedAt !== null
      ? new Date(input.change.expectedAppearanceUpdatedAt)
      : null;
  if (expectedRevision && !Number.isFinite(expectedRevision.getTime())) {
    return failure(
      400,
      "Invalid appearance change",
      "A valid current appearance revision is required.",
    );
  }

  try {
    return await db.transaction(async (tx) => {
      // A game's own sync also locks the player before changing their characters. Match
      // that global order so a staff mutation cannot hold the character while
      // waiting for a sync that already holds the player.
      await lockModerationPlayerRows(tx, [input.actorPlayerId, input.expectedTargetPlayerId]);
      const actor = await tx.query.players.findFirst({
        where: eq(schema.players.id, input.actorPlayerId),
      });
      if (!actor?.isGm) throw new Error("gm_required");
      const target =
        actor.id === input.expectedTargetPlayerId
          ? actor
          : await tx.query.players.findFirst({
              where: eq(schema.players.id, input.expectedTargetPlayerId),
            });
      if (!target) throw new Error("character_not_found");

      const [character] = await tx
        .select({
          id: schema.characters.id,
        })
        .from(schema.characters)
        .where(
          and(
            eq(schema.characters.id, input.characterId),
            eq(schema.characters.playerId, input.expectedTargetPlayerId),
          ),
        )
        // Stabilize all character fields used below while remaining compatible
        // with the KEY SHARE lock taken by an owner's first appearance insert.
        .for("no key update");
      if (!character) throw new Error("character_not_found");

      let before = await lockedAppearance(tx, character.id);
      if (input.change.kind === "edit") {
        const currentRevision = before?.updatedAt.toISOString() ?? null;
        const requestedRevision = expectedRevision?.toISOString() ?? null;
        if (currentRevision !== requestedRevision) throw new Error("stale_appearance_revision");
      }

      const changedAt = input.now?.() ?? new Date();
      const nextAppearanceUpdatedAt = (row: CharacterAppearanceRow | undefined) =>
        row && changedAt.getTime() <= row.updatedAt.getTime()
          ? new Date(row.updatedAt.getTime() + 1)
          : changedAt;
      let appearanceUpdatedAt = nextAppearanceUpdatedAt(before);
      let appearance: CharacterAppearanceRow | undefined;
      if (input.change.kind === "edit") {
        if (before) {
          [appearance] = await tx
            .update(schema.characterAppearance)
            .set({ ...input.change.values, updatedAt: appearanceUpdatedAt })
            .where(eq(schema.characterAppearance.characterId, character.id))
            .returning();
        } else {
          [appearance] = await tx
            .insert(schema.characterAppearance)
            .values({
              characterId: character.id,
              ...input.change.values,
              updatedAt: appearanceUpdatedAt,
            })
            .onConflictDoNothing({ target: schema.characterAppearance.characterId })
            .returning();
          if (!appearance) throw new Error("stale_appearance_revision");
        }
      } else {
        const lookGuide = await input.lookGuide?.(character.id, tx);
        const plain = {
          bodyBase: lookGuide?.bodyBase ?? "human",
          bodyType: "male",
          skinTint: lookGuide?.defaultTint ?? "amber",
          layers: {},
          paletteClass: lookGuide?.paletteClass ?? "wasteland_grime",
          matchesPhysrep: true,
          markerBody: null,
        };
        const defaults: CharacterAppearanceValues = fitted(plain, lookGuide ?? undefined, {
          isSelectable: () => true,
        });
        if (before) {
          [appearance] = await tx
            .update(schema.characterAppearance)
            .set({ ...defaults, updatedAt: appearanceUpdatedAt })
            .where(eq(schema.characterAppearance.characterId, character.id))
            .returning();
        } else {
          [appearance] = await tx
            .insert(schema.characterAppearance)
            .values({ characterId: character.id, ...defaults, updatedAt: appearanceUpdatedAt })
            .onConflictDoNothing({ target: schema.characterAppearance.characterId })
            .returning();
          if (!appearance) {
            // A first owner save can commit after the SELECT observed no row.
            // Wait for and lock that winner, then preserve it as the true audit
            // before-state instead of hiding the replacement behind an upsert.
            before = await lockedAppearance(tx, character.id);
            if (!before) throw new Error("stale_appearance_revision");
            appearanceUpdatedAt = nextAppearanceUpdatedAt(before);
            [appearance] = await tx
              .update(schema.characterAppearance)
              .set({ ...defaults, updatedAt: appearanceUpdatedAt })
              .where(eq(schema.characterAppearance.characterId, character.id))
              .returning();
          }
        }
      }
      if (!appearance) throw new Error("appearance_write_failed");
      // An NPC in the world is wearing the look it came in with. A changed row
      // makes the supervisor bring it back in wearing the new one.
      await tx
        .update(schema.npcRuntimes)
        .set({ updatedAt: sql`now()` })
        .where(eq(schema.npcRuntimes.characterId, character.id));

      await tx.insert(schema.playerAdminAudit).values({
        actorPlayerId: actor.id,
        targetPlayerId: target.id,
        targetAuthentikSub: target.authentikSub,
        action: STAFF_APPEARANCE_AUDIT_ACTION,
        outcome: "succeeded",
        before: auditSnapshot(character.id, input.change.kind, before),
        after: auditSnapshot(character.id, input.change.kind, appearance),
        reason,
        createdAt: changedAt,
      });

      return {
        ok: true,
        notice:
          input.change.kind === "reset"
            ? "Appearance reset to default."
            : "Appearance changed by staff.",
        appearance,
      };
    });
  } catch (error) {
    if (error instanceof Error && error.message === "gm_required") {
      return failure(403, "GM required", "Only a GM can change character appearances.");
    }
    if (error instanceof Error && error.message === "character_not_found") {
      return failure(404, "Character not found", "No such character exists for this player.");
    }
    if (error instanceof Error && error.message === "stale_appearance_revision") {
      return failure(
        409,
        "Appearance changed",
        "The appearance changed while the editor was open. Reload before saving.",
      );
    }
    return failure(409, "Appearance not changed", "The character appearance was not changed.");
  }
}
