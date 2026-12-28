import type { FastifyInstance } from "fastify";
import { eq, schema, type Db } from "@manytowns/db";
import {
  avatarAuthorityTier,
  projectEffectiveAvatarLayers,
  type StoredAvatarLayers,
} from "../asset-registry/index.ts";
import { loadAvatarRegistryRecords } from "../asset-registry/repository.ts";
import { appearanceForDerive, appearancePredicateTags } from "../appearance.ts";
import type { ApiConfig } from "../config.ts";
import { getCatalog } from "../lpc-catalog.ts";
import { matchesSecret } from "../secret-equality.ts";

function storedAvatarLayers(value: unknown): StoredAvatarLayers {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const layers: StoredAvatarLayers = {};
  for (const [slot, selection] of Object.entries(value)) {
    if (!selection || typeof selection !== "object" || Array.isArray(selection)) continue;
    const stem = (selection as Record<string, unknown>).stem;
    const color = (selection as Record<string, unknown>).color;
    if (typeof stem === "string" && typeof color === "string") {
      layers[slot] = { stem, color };
    }
  }
  return layers;
}

/** API<->avatar contract, deliberately separate from the game's Admin API token. */
export function registerAvatarInternalRoutes(app: FastifyInstance, config: ApiConfig, db: Db) {
  app.addHook("preHandler", async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    if (!matchesSecret(request.headers.authorization, config.avatarInternalToken)) {
      return reply.code(403).send({ error: "forbidden" });
    }
  });

  app.get<{ Params: { id: string } }>("/internal/appearance/:id", async (request, reply) => {
    const [row] = await db
      .select({
        characterId: schema.characterAppearance.characterId,
        bodyType: schema.characterAppearance.bodyType,
        bodyBase: schema.characterAppearance.bodyBase,
        skinTint: schema.characterAppearance.skinTint,
        layers: schema.characterAppearance.layers,
        markerBody: schema.characterAppearance.markerBody,
        isStaff: schema.players.isStaff,
        isGm: schema.players.isGm,
      })
      .from(schema.characterAppearance)
      .innerJoin(
        schema.characters,
        eq(schema.characterAppearance.characterId, schema.characters.id),
      )
      .innerJoin(schema.players, eq(schema.characters.playerId, schema.players.id))
      .where(eq(schema.characterAppearance.characterId, request.params.id));
    if (!row) {
      return reply.code(404).send({
        status: "error",
        type: "error",
        code: "NOT_FOUND",
        title: "ERROR",
        subtitle: "",
        details: "No appearance for character",
      });
    }
    const registryRows = await loadAvatarRegistryRecords(db);
    const effectiveLayers = projectEffectiveAvatarLayers({
      catalog: getCatalog(),
      registryRows,
      authority: avatarAuthorityTier(row),
      storedLayers: storedAvatarLayers(row.layers),
      bodyType: row.bodyType,
      skinTint: row.skinTint,
      baseTags: appearancePredicateTags(row.bodyBase),
    }).layers;
    return reply.send({
      characterId: row.characterId,
      appearance: appearanceForDerive({ ...row, layers: effectiveLayers }),
    });
  });
}
