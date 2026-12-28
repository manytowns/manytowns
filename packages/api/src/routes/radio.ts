/**
 * What the radios in a room play (src/radio-schedule.ts). The game client asks on its own origin,
 * so these paths are in the Traefik rules in docker-compose.yml. Only somebody signed in
 * gets an answer: the station is for people in the game, not for the web.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import { findPlayerByIdentifier } from "../identity.ts";
import { clipAudio, loadProgramme } from "../radio.ts";
import { playingAt } from "../radio-schedule.ts";
import { roomTokenMatchesPlayer, verifyRoomToken } from "../room-token.ts";
import { ROOM_TOKEN_HEADER } from "./map-script.ts";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

export function registerRadioRoutes(app: FastifyInstance, config: ApiConfig, db: Db): void {
  async function isSignedIn(request: FastifyRequest): Promise<boolean> {
    const token = request.headers[ROOM_TOKEN_HEADER];
    const payload = verifyRoomToken(token, config.roomTokenSecret, Date.now());
    const player = payload ? await findPlayerByIdentifier(db, payload.uid) : null;
    return Boolean(payload && player && roomTokenMatchesPlayer(payload, player));
  }

  app.get("/editor-assets/radio.json", async (request, reply) => {
    reply.header("cache-control", "private, no-store").header("vary", ROOM_TOKEN_HEADER);
    if (!(await isSignedIn(request))) return reply.code(401).send({ error: "unauthorized" });
    const programme = await loadProgramme(db);
    const playing = programme?.onAir ? playingAt(programme.clips, programme, Date.now()) : [];
    return reply.send({ static: programme?.static, playing });
  });

  app.get<{ Params: { id: string } }>("/editor-assets/radio/:id", async (request, reply) => {
    reply.header("cache-control", "private, no-store").header("vary", ROOM_TOKEN_HEADER);
    if (!(await isSignedIn(request))) return reply.code(401).send({ error: "unauthorized" });
    const { id } = request.params;
    const audio = UUID.test(id) ? await clipAudio(db, id) : null;
    if (!audio) return reply.code(404).send({ error: "not_found" });
    return reply.type("audio/mpeg").header("x-content-type-options", "nosniff").send(audio);
  });
}
