/** People who came in with a pass from another world. They have no account here, only a player. */
import { eq, schema, type Db } from "@manytowns/db";
import { appearancePredicateTags } from "../appearance.ts";
import { overlayAvatarCatalog } from "../asset-registry/index.ts";
import { loadAvatarRegistryRecords } from "../asset-registry/repository.ts";
import type { ApiConfig } from "../config.ts";
import { findOrCreatePlayerByIdentifier, GUEST } from "../identity.ts";
import { getCatalog, validateAppearanceLayers } from "../lpc-catalog.ts";
import type { CharacterAppearanceValues } from "../player-management/appearance.ts";
import { isOffered } from "../routes/viewer/creator-fit.ts";
import {
  appearanceInputFromForm,
  creatorSelectionPolicy,
  materializeGeneratedAppearance,
} from "../routes/viewer/creator-input.ts";
import { normalizeFrameType } from "../routes/viewer/appearance-values.ts";
import type { Look, Pass } from "./pass.ts";

const NAME_LENGTH = 80;
/** Nobody arrives bare: a game's own clothes aren't known here, and a world can leave them out. */
const NEEDED = ["clothes", "legs"] as const;

export const guestName = ({ from, id }: Pick<Pass, "from" | "id">): string =>
  `${GUEST}${from}:${id}`;

/** As a new character's name is read (accounts/plain-characters.ts). */
export const plainName = (name: string): string =>
  name
    .replace(/\p{Cf}/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim()
    .slice(0, NAME_LENGTH)
    .trim();

/** Their look, from the parts this world has and lets anybody wear. */
async function lookHere(db: Db, seed: string, look: Look): Promise<CharacterAppearanceValues> {
  const registryRows = await loadAvatarRegistryRecords(db);
  const policy = creatorSelectionPolicy(overlayAvatarCatalog(getCatalog(), registryRows, "public"));
  const { bodyType, skinTint, bodyBase } = appearanceInputFromForm(
    { bodyType: normalizeFrameType(look.bodyType) ?? "male", skinTint: look.skinTint, layers: {} },
    undefined,
  );
  // Another world wrote this, so it can be anything at all.
  const worn = (look.layers && typeof look.layers === "object" ? look.layers : {}) as Record<
    string,
    { stem?: unknown; color?: unknown } | null
  >;
  const { items } = getCatalog();
  const raw = Object.values(worn)
    .map((part) => ({ stem: String(part?.stem), color: String(part?.color) }))
    // This game can't say yet whether a part it keeps for some characters fits this one.
    .filter(({ stem }) => Object.hasOwn(items, stem) && isOffered(stem, items[stem]!));
  const layers: Record<string, unknown> = validateAppearanceLayers(
    raw,
    bodyType,
    skinTint,
    policy,
    appearancePredicateTags(bodyBase),
  );
  const lost = NEEDED.filter((slot) => !layers[slot] && !layers.dress);
  if (lost.length) {
    const others = materializeGeneratedAppearance({
      ...{ seed, policy: "starter", bodyType, skinTint, registryRows, authority: "public" },
    }).layers as Record<string, unknown>;
    for (const slot of lost) if (others[slot]) layers[slot] = others[slot];
  }
  return {
    ...{ bodyBase, bodyType, skinTint, layers },
    ...{ paletteClass: "wasteland_grime", matchesPhysrep: true, markerBody: null },
  };
}

/** Makes or updates the player and the one character of somebody with a good pass. */
export async function letGuestIn(
  db: Db,
  config: ApiConfig,
  pass: Pass,
): Promise<{ who: string; playerId: string }> {
  const who = guestName(pass);
  const name = plainName(pass.name) || "A guest";
  const look = await lookHere(db, who, pass.look);
  const { id: playerId } = await findOrCreatePlayerByIdentifier(db, who, config);
  await db.transaction(async (tx) => {
    // Two tabs at once must not make two characters.
    await tx
      .select({ id: schema.players.id })
      .from(schema.players)
      .where(eq(schema.players.id, playerId))
      .for("update");
    await tx
      .update(schema.players)
      .set({ displayName: name, updatedAt: new Date() })
      .where(eq(schema.players.id, playerId));
    const had = await tx.query.characters.findFirst({
      where: eq(schema.characters.playerId, playerId),
    });
    const [character] = had
      ? await tx
          .update(schema.characters)
          .set({ name, updatedAt: new Date() })
          .where(eq(schema.characters.id, had.id))
          .returning({ id: schema.characters.id })
      : await tx
          .insert(schema.characters)
          .values({ playerId, name })
          .returning({ id: schema.characters.id });
    const characterId = character!.id;
    await tx
      .insert(schema.characterAppearance)
      .values({ characterId, ...look })
      .onConflictDoUpdate({
        target: schema.characterAppearance.characterId,
        set: { ...look, updatedAt: new Date() },
      });
    await tx
      .insert(schema.playerCharacterSelections)
      .values({ playerId, characterId })
      .onConflictDoNothing();
  });
  return { who, playerId };
}
