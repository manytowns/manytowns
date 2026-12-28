import type { FastifyReply } from "fastify";
import { and, eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import { layout } from "../_layout.ts";

export async function loadOwnedCharacter(db: Db, playerId: string, characterId: string) {
  return db.query.characters.findFirst({
    where: and(eq(schema.characters.id, characterId), eq(schema.characters.playerId, playerId)),
  });
}

export function sendCharacterNotFound(
  reply: FastifyReply,
  config: ApiConfig,
  showStaffTools: boolean,
): FastifyReply {
  return reply
    .header("Cache-Control", "private, no-store")
    .code(404)
    .type("text/html")
    .send(
      layout(
        config,
        "Not found",
        `<p class="dim">No such character in your file.</p><p><a href="/characters">&larr; back</a></p>`,
        { showStaffTools },
      ),
    );
}
