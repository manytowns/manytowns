import type { FastifyInstance } from "fastify";
import { and, eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import type { PeopleRules } from "../game/people.ts";
import { loadSelectedCharacter } from "../character-selection.ts";
import { findOrCreatePlayer, identityFromHeaders } from "../identity.ts";

/**
 * Player-facing endpoints for the character/inventory viewer.
 * Sits behind Authentik forward-auth; identity comes from proxy headers.
 */
export function registerMeRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  { aboutMe, aboutCharacter }: PeopleRules,
) {
  app.addHook("preHandler", async (request, reply) => {
    const identity = identityFromHeaders(request, config.proxyAssertionToken);
    if (!identity) {
      return reply.code(401).send({ error: "unauthenticated" });
    }
    request.identity = identity;
  });

  app.get("/me", async (request) => {
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const selectedCharacter = await loadSelectedCharacter(db, player.id);
    return {
      id: player.id,
      displayName: player.displayName,
      email: player.email,
      isStaff: player.isStaff,
      isGm: player.isGm,
      ...(await aboutMe?.(player.id)),
      selectedCharacterId: selectedCharacter?.id ?? null,
    };
  });

  app.get("/me/characters", async (request) => {
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const selectedCharacter = await loadSelectedCharacter(db, player.id);
    const characters = await db.query.characters.findMany({
      where: eq(schema.characters.playerId, player.id),
    });
    return { characters, selectedCharacterId: selectedCharacter?.id ?? null };
  });

  app.get<{ Params: { id: string } }>("/me/characters/:id", async (request, reply) => {
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const character = await db.query.characters.findFirst({
      where: and(
        eq(schema.characters.id, request.params.id),
        eq(schema.characters.playerId, player.id),
      ),
    });
    if (!character) return reply.code(404).send({ error: "not_found" });

    return { character, ...(await aboutCharacter?.(character.id)) };
  });
}

declare module "fastify" {
  interface FastifyRequest {
    identity?: import("../identity.ts").Identity;
  }
}
