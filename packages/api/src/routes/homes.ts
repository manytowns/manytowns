/**
 * Homes and shops in the room a player stands in: the game's own list of them and claiming one
 * (/editor-assets/homes, on the game's own address like the props), and the panel of one place
 * (/chat/home) for its owner and for staff.
 *
 * Every /chat path is listed in the forward-auth skip_path_regex. The data routes take only the
 * room token, which carries the room the server saw the player enter.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import { loadSelectedCharacter } from "../character-selection.ts";
import type { HomePanel } from "../chat/rp-home.ts";
import type { ApiConfig } from "../config.ts";
import { heldDoors, isInRoom } from "../doors.ts";
import {
  createHomes,
  firstName,
  HomeRefusal,
  NAME_LENGTH,
  OFFERS_LENGTH,
  readHomeChanges,
  type HomePlayer,
} from "../homes.ts";
import {
  PlotClaimLifecycleError,
  type PlotClaimLifecycleService,
} from "../plot-claim-lifecycle.ts";
import { activeBanForPlayer } from "../player-management/moderation.ts";
import { findCharacterInRoom, othersInRoom } from "../room-characters.ts";
import { gameScreenHtml } from "./game-screen.ts";
import { ROOM_TOKEN_HEADER } from "./map-script.ts";

interface Session {
  player: HomePlayer;
  roomId: string;
  roomUrl: string;
}

const NOT_ANSWERING = "The room's map is not answering. Nothing was changed.";
const ENDED = "This place changed meanwhile. Close this and look again.";

function text(body: unknown, key: string, most = 200): string | null {
  const value = (body as Record<string, unknown> | null)?.[key];
  return typeof value === "string" && value.trim() && value.length <= most ? value.trim() : null;
}

export function registerHomeRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  deps: {
    resolveSession: (request: FastifyRequest) => Promise<Session | null>;
    plotClaims: Pick<PlotClaimLifecycleService, "releaseOwnClaim" | "revokeClaim">;
    fetchImpl?: typeof fetch;
  },
): void {
  const homes = createHomes(db, config, deps.fetchImpl);
  const page = gameScreenHtml(config.playUrl, {
    title: "Your place",
    module: "rp-home",
    css: CSS,
    body: BODY,
  });
  app.get("/chat/home", async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(page),
  );

  /** Answer as whoever is in the room, and turn what goes wrong into words. */
  async function as(
    request: FastifyRequest,
    reply: FastifyReply,
    answer: (session: Session) => Promise<unknown>,
  ) {
    reply.header("cache-control", "private, no-store").header("vary", ROOM_TOKEN_HEADER);
    const refuse = (code: number, message: string) => reply.code(code).send({ message });
    const session = await deps.resolveSession(request);
    if (!session) return refuse(401, "Sign in again to go on.");
    try {
      if (request.method !== "GET") {
        if ((await activeBanForPlayer(db, session.player.id, session.roomUrl)).banned)
          return refuse(403, "You are banned here.");
        if (!(await isInRoom(db, session.player.id, session.roomUrl)))
          return refuse(403, "You have to be there to do that.");
      }
      return await reply.send(await answer(session));
    } catch (error) {
      if (error instanceof HomeRefusal) return refuse(error.status, error.message);
      if (error instanceof PlotClaimLifecycleError && error.statusCode < 500)
        return refuse(error.statusCode, ENDED);
      request.log.error({ err: error }, "a home could not be read or changed");
      return refuse(503, NOT_ANSWERING);
    }
  }

  /** `isBare`: its map has nothing to claim, so only its doors are worth asking about. */
  const list = async ({ player, roomId }: Session, isBare = false) => {
    const [places, behind] = await Promise.all([
      isBare ? [] : homes.list(player, roomId),
      homes.behindDoors(player, roomId),
    ]);
    /** `isStaff`: they may open the panel of anybody's place. */
    return { places, behind, isStaff: player.isStaff || player.isGm };
  };

  app.get("/editor-assets/homes", (request, reply) =>
    as(request, reply, (session) => list(session, text(request.query, "only") === "doors")),
  );

  app.post("/editor-assets/homes", { bodyLimit: 1024 }, (request, reply) =>
    as(request, reply, async (session) => {
      const place = text(request.body, "place");
      if (!place) throw new HomeRefusal(400, "There is no home or shop here.");
      await homes.claim(session.player, session.roomId, place);
      request.log.info({ playerId: session.player.id, place }, "place claimed");
      return list(session);
    }),
  );

  async function panel(session: Session, areaId: string): Promise<HomePanel> {
    const { player, roomId, roomUrl } = session;
    const [place, character, here] = await Promise.all([
      homes.settings(player, roomId, areaId),
      loadSelectedCharacter(db, player.id),
      othersInRoom(db, roomUrl, player.id),
    ]);
    const { doorId, owner, ...shown } = place;
    const door =
      place.isMine && doorId && character
        ? (await heldDoors(db, character.id)).find(({ id }) => id === doorId)
        : undefined;
    return {
      ...shown,
      isStaff: player.isStaff || player.isGm,
      owner,
      plainName: owner && firstName(owner.character, place.kind),
      keys: door ? { door: door.id, holders: door.keys } : null,
      here,
      most: { name: NAME_LENGTH, offers: OFFERS_LENGTH },
    };
  }

  const placeOf = (request: FastifyRequest): string => {
    const place = text(request.query, "place");
    if (!place) throw new HomeRefusal(404, ENDED);
    return place;
  };

  app.get("/chat/home.json", (request, reply) =>
    as(request, reply, (session) => panel(session, placeOf(request))),
  );

  app.post("/chat/home/save", { bodyLimit: 4096 }, (request, reply) =>
    as(request, reply, async (session) => {
      const changes = readHomeChanges(request.body);
      if (!changes) throw new HomeRefusal(400, "Type a name first.");
      await homes.change(session.player, session.roomId, placeOf(request), changes);
      return panel(session, placeOf(request));
    }),
  );

  /** The owner gives it up, or staff take it away. What stands inside stays. */
  app.post("/chat/home/end", { bodyLimit: 4096 }, (request, reply) =>
    as(request, reply, async ({ player, roomId }) => {
      const { claimId, playerId } = await homes.claimToEnd(player, roomId, placeOf(request));
      if (playerId === player.id) await deps.plotClaims.releaseOwnClaim({ playerId, claimId });
      else {
        const reason = text(request.body, "reason", 500);
        if (!reason) throw new HomeRefusal(400, "Say why first. Only staff see it.");
        await deps.plotClaims.revokeClaim({
          ...{ actorPlayerId: player.id, targetPlayerId: playerId },
          ...{ claimId, reason, isStaffHere: player.isStaff || player.isGm },
        });
      }
      return { ended: true };
    }),
  );

  app.post("/chat/home/clear", { bodyLimit: 1024 }, (request, reply) =>
    as(request, reply, async (session) => {
      const { player, roomId } = session;
      await homes.takeDownWords(player, roomId, placeOf(request));
      request.log.info({ playerId: player.id, place: placeOf(request) }, "place's words cleared");
      return panel(session, placeOf(request));
    }),
  );

  app.post("/chat/home/hand", { bodyLimit: 1024 }, (request, reply) =>
    as(request, reply, async (session) => {
      const { player, roomId, roomUrl } = session;
      if (!player.isStaff && !player.isGm) throw new HomeRefusal(403, "Only staff can do that.");
      const name = text(request.body, "to");
      if (!name) throw new HomeRefusal(400, "Pick somebody first.");
      const to = await findCharacterInRoom(db, roomUrl, name, player.id);
      if ("error" in to) throw new HomeRefusal(404, "They aren't here any more.");
      await homes.handTo(to.playerId, roomId, placeOf(request));
      const place = placeOf(request);
      request.log.info({ playerId: player.id, toPlayerId: to.playerId, place }, "place handed out");
      return panel(session, place);
    }),
  );
}

const CSS = `  #home{height:100%;display:flex;flex-direction:column}
  body:not([data-state=ok]) main{display:none}
  main{flex:1;overflow-y:auto;padding:16px 14px;display:grid;gap:20px;align-content:start}
  h1{overflow-wrap:anywhere}
  h2{font-size:16px;margin-bottom:8px}
  section{display:grid;gap:8px}
  #say{color:var(--low)}
  #say:empty{display:none}
  .dim{color:var(--dim)}
  main button{background:var(--panel-2);border:1px solid var(--line-2);border-radius:4px;min-height:44px;padding:6px 14px}
  main button:hover:not(:disabled){border-color:var(--amber)}
  .pick{display:flex;border:1px solid var(--line-2);border-radius:4px;overflow:hidden}
  .pick button{flex:1;border:0;border-radius:0;background:none;padding:6px 8px}
  .pick button+button{border-left:1px solid var(--line-2)}
  .pick [aria-pressed=true]{background:var(--amber);color:var(--on-amber);font-weight:700}
  .row{display:flex;flex-wrap:wrap;gap:8px}
  .row :is(input,select){flex:1 1 180px;background:var(--well);border:1px solid var(--line-2);border-radius:4px;
    min-height:44px;padding:4px 10px;font-size:16px}
  ul{list-style:none;padding:0;display:grid;gap:6px}
  li{display:flex;align-items:center;justify-content:space-between;gap:10px}
  li span{overflow-wrap:anywhere}
  .end{border-top:1px solid var(--line);padding-top:14px;justify-items:start}
  .end .row{width:100%}
  .staff{border:1px solid var(--line-2);border-radius:4px;padding:12px}
`;

const BODY = `<div id="home">
  <header><h1 id="title">Your place</h1></header>
  <main>
    <p id="say" role="status"></p>
    <div id="place" style="display:grid;gap:20px"></div>
  </main>
  <div id="message" role="status"></div>
</div>`;
