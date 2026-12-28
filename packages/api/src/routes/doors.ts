/**
 * Locked doors in the game: trying one, knocking, answering a knock, and keys.
 *
 * Like the rest of /chat, each path is listed in the forward-auth skip_path_regex,
 * and every data route takes only the room token. The token carries the room the
 * server saw the player enter, so nobody can try a door from somewhere else.
 *
 * The map script calls all but the key routes. The game runs it in a sandboxed
 * frame whose origin is "null", so those answer that origin and no other.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import { and, eq, isNotNull, not, schema } from "@manytowns/db";
import { loadPlayedCharacter, loadSelectedCharacter } from "../character-selection.ts";
import type { ApiConfig } from "../config.ts";
import {
  answerKnock,
  createDoorService,
  doorAt,
  giveKey,
  heldDoors,
  indoorDoors,
  isBehindDoor,
  isHidden,
  isInRoom,
  keyHolder,
  knocksAt,
  ownsDoor,
  removeDoorPerson,
  shutDoor,
  type Door,
  type DoorRules,
} from "../doors.ts";
import type { Session } from "../game/game.ts";
import type { PeopleRules } from "../game/people.ts";
import { createHiddenDoorService, touchables } from "../hidden-doors.ts";
import { findCharacterInRoom, othersInRoom } from "../room-characters.ts";
import { bagTabs } from "./bag-tabs.ts";
import { gameScreenHtml } from "./game-screen.ts";
import { answerPreflight, forScript } from "./map-script.ts";
import { DESK_CSS, PIXELS } from "./papers-page.ts";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

const GIVE_REFUSED = {
  unknown_target: "Nobody by that name is in this room.",
  ambiguous_target: "Two people here have that name, so no key was handed over.",
};

function text(body: unknown, key: string): string | null {
  const value = (body as Record<string, unknown> | null)?.[key];
  return typeof value === "string" && value.trim() && value.length <= 200 ? value.trim() : null;
}

export function registerDoorRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  deps: {
    resolveSession: (request: FastifyRequest) => Promise<Session | null>;
    game: DoorRules & Pick<PeopleRules, "disguises">;
  },
): void {
  const { doorWork } = deps.game;
  const service = createDoorService(db, deps.game);
  const hidden = createHiddenDoorService(db, deps.game);
  const keysPage = gameScreenHtml(config.playUrl, {
    title: "Keys",
    module: "rp-door",
    css: KEYS_CSS,
    body: KEYS_BODY,
  });
  app.get("/chat/keys", async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(keysPage),
  );

  answerPreflight(app, [
    ...[".json", "/try", "/knock", "/wait", "/answer", "/shut", "/keys.json", "/give"].map(
      (end) => `/chat/doors${end}`,
    ),
    "/chat/touch.json",
    "/chat/touch",
  ]);

  /** The signed-in session, or null once the refusal has been sent. */
  async function signedIn(request: FastifyRequest, reply: FastifyReply): Promise<Session | null> {
    reply.header("cache-control", "private, no-store");
    const session = await deps.resolveSession(request);
    if (!session) await reply.code(401).send({ error: "unauthenticated" });
    return session;
  }

  /** The door the body names in the room the player is in. */
  async function atDoor(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ session: Session; door: Door } | null> {
    const session = await signedIn(request, reply);
    if (!session) return null;
    const area = text(request.body, "area");
    const door = area ? await doorAt(db, session.roomId, area) : undefined;
    if (door) return { session, door };
    await reply.code(404).send({ error: "no_door" });
    return null;
  }

  /** A door inside the map changes for everybody there, so its visitor must be there too. */
  async function reaches(
    { session, door }: { session: Session; door: Door },
    reply: FastifyReply,
  ): Promise<boolean> {
    if (door.targetPath || (await isInRoom(db, session.player.id, session.roomUrl))) return true;
    await reply.code(403).send({ error: "not_here" });
    return false;
  }

  // What the room script needs on arrival, and again while it listens for knocks.
  app.get("/chat/doors.json", async (request, reply) => {
    forScript(request, reply);
    const session = await signedIn(request, reply);
    if (!session) return reply;
    const [doors, inside, indoor] = await Promise.all([
      db
        .select({ area: schema.doors.areaName, sound: schema.doors.sound })
        .from(schema.doors)
        .where(
          and(
            eq(schema.doors.roomPath, session.roomId),
            isNotNull(schema.doors.targetPath),
            not(isHidden),
          ),
        ),
      isBehindDoor(db, session.roomId),
      indoorDoors(db, session.roomId),
    ]);
    const listening = inside || indoor.length > 0;
    return reply.send({
      areas: doors.map(({ area }) => area),
      sounds: Object.fromEntries(doors.map(({ area, sound }) => [area, sound])),
      indoor,
      inside,
      knocks: listening ? await knocksAt(db, session.roomId, session.player.id, deps.game) : [],
    });
  });

  app.post("/chat/doors/try", async (request, reply) => {
    forScript(request, reply);
    const at = await atDoor(request, reply);
    if (!at) return reply;
    if (!(await reaches(at, reply))) return reply;
    const { player, roomUrl } = at.session;
    const { inside, go } = request.body as { inside?: unknown; go?: unknown };
    const how = { inside: inside === true, go: go === true };
    let answer = await service.open(player, at.door, how);
    if (answer.state === "trapped") {
      const isOff = (await doorWork?.spring(player.id, at.door.id, roomUrl)) ?? false;
      // A doorway swings open all the same. At a door to another room they stand there, hit.
      const door = (await doorAt(db, at.session.roomId, at.door.areaName)) ?? at.door;
      if (isOff === "foreseen") answer = await service.open(player, door, { ...how, go: false });
      else if (!isOff || !door.targetPath) answer = await service.open(player, door, how);
      else answer = { state: "ajar" };
      return reply.send({ ...answer, ...(isOff && { sprung: true }) });
    }
    request.log.info(
      { playerId: at.session.player.id, door: at.door.id, state: answer.state },
      "door tried",
    );
    if (answer.state !== "locked" || !at.door.targetPath) return reply.send(answer);
    return reply.send({ ...answer, ...(await doorWork?.otherWay?.(at.session, at.door.areaName)) });
  });

  app.post("/chat/doors/shut", async (request, reply) => {
    forScript(request, reply);
    const at = await atDoor(request, reply);
    if (!at || !(await reaches(at, reply))) return reply;
    if (!at.door.targetPath) await shutDoor(db, at.door.id);
    return reply.send({ state: "locked" });
  });

  app.post("/chat/doors/knock", async (request, reply) => {
    forScript(request, reply);
    const at = await atDoor(request, reply);
    if (!at) return reply;
    await service.knock(at.session.player, at.door);
    return reply.send({ state: "locked" });
  });

  app.post("/chat/doors/wait", async (request, reply) => {
    forScript(request, reply);
    const at = await atDoor(request, reply);
    return at ? reply.send(await service.waiting(at.session.player, at.door)) : reply;
  });

  app.post("/chat/doors/answer", async (request, reply) => {
    forScript(request, reply);
    const session = await signedIn(request, reply);
    if (!session) return reply;
    const knock = text(request.body, "knock");
    if (!knock || !UUID.test(knock)) return reply.code(400).send({ error: "bad_knock" });
    if (!(await isInRoom(db, session.player.id, session.roomUrl))) {
      return reply.code(403).send({ error: "not_inside" });
    }
    const { player } = session;
    const door = await answerKnock(db, player, session.roomId, knock);
    // Whoever opens it from inside is the one it goes off on.
    const isOff =
      door &&
      !player.isStaff &&
      !player.isGm &&
      (await doorWork?.spring(player.id, door.id, session.roomUrl));
    return reply.send({ opened: door !== null, ...(isOff && { sprung: true }) });
  });

  // The lights and panels in the room. Said the same way in every room, and nothing in
  // it or in an answer below tells a try that was right from one that was not.
  app.get("/chat/touch.json", async (request, reply) => {
    forScript(request, reply);
    const session = await signedIn(request, reply);
    if (!session) return reply;
    const isHere = await isInRoom(db, session.player.id, session.roomUrl);
    return reply.send(await touchables(db, session.roomId, isHere));
  });

  app.post("/chat/touch", async (request, reply) => {
    forScript(request, reply);
    const session = await signedIn(request, reply);
    if (!session) return reply;
    if (!(await isInRoom(db, session.player.id, session.roomUrl))) {
      return reply.code(403).send({ error: "not_here" });
    }
    const area = text(request.body, "area");
    const answer = area && (await hidden.touch(session.player, session.roomId, area));
    return answer ? reply.send(answer) : reply.code(404).send({ error: "nothing_there" });
  });

  app.get("/chat/doors/keys.json", async (request, reply) => {
    forScript(request, reply);
    const session = await signedIn(request, reply);
    if (!session) return reply;
    const played = await loadPlayedCharacter(db, session.player.id);
    return reply.send({
      doors: played ? await heldDoors(db, played.id) : [],
      here: await othersInRoom(db, session.roomUrl, session.player.id),
    });
  });

  /** The owner's character and door, for handing out and taking back keys. */
  async function owner(request: FastifyRequest, reply: FastifyReply) {
    const session = await signedIn(request, reply);
    if (!session) return null;
    const door = text(request.body, "door");
    const played = await loadPlayedCharacter(db, session.player.id);
    if (door && UUID.test(door) && played && (await ownsDoor(db, played.id, door))) {
      return { session, door, character: played.id };
    }
    await reply.code(403).send({ error: "not_owner", message: "This isn't your door any more." });
    return null;
  }

  app.post("/chat/doors/give", async (request, reply) => {
    forScript(request, reply);
    const mine = await owner(request, reply);
    if (!mine) return reply;
    const name = text(request.body, "target");
    if (!name)
      return reply.code(400).send({ error: "bad_target", message: "Pick somebody first." });
    const target = await findCharacterInRoom(
      db,
      mine.session.roomUrl,
      name,
      mine.session.player.id,
      text(request.body, "uuid"),
    );
    if ("error" in target) {
      return reply.code(404).send({ error: target.error, message: GIVE_REFUSED[target.error] });
    }
    // The character that was named, even while a GM has stepped into an NPC.
    const holder = await loadSelectedCharacter(db, target.playerId);
    if (!holder)
      return reply
        .code(404)
        .send({ error: "unknown_target", message: GIVE_REFUSED.unknown_target });
    await giveKey(db, mine.session.player.id, mine.door, {
      characterId: holder.id,
      name: holder.name,
      shownAs: target.name,
    });
    request.log.info(
      { playerId: mine.session.player.id, toPlayerId: target.playerId, door: mine.door },
      "door key given",
    );
    return reply.send({ doors: await heldDoors(db, mine.character) });
  });

  app.post("/chat/doors/take", async (request, reply) => {
    const mine = await owner(request, reply);
    if (!mine) return reply;
    const name = text(request.body, "name");
    if (!name) return reply.code(400).send({ error: "bad_target", message: "Pick a key first." });
    const character = await keyHolder(db, mine.door, name);
    if (character) await removeDoorPerson(db, mine.door, character, "key");
    return reply.send({ doors: await heldDoors(db, mine.character) });
  });
}

const KEYS_CSS = `${DESK_CSS}  main{flex:1;overflow-y:auto;padding:18px 14px;scrollbar-color:var(--desk-picked-edge) transparent}
  #keys{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:18px;align-items:start}
  #say{margin:0 0 12px}
  #say:empty{display:none}
  .key{display:grid;grid-template-columns:44px 1fr;gap:10px;align-items:start}
  .key>i{width:42px;height:90px;background:url("/chat/papers/k-brass.png") 0 0/100% 100%;image-rendering:${PIXELS};
    filter:drop-shadow(3px 3px 0 #0008);transform-origin:50% 8px;rotate:6deg}
  .key.k-iron>i{background-image:url("/chat/papers/k-iron.png");rotate:-4deg}
  .key.k-rust>i{background-image:url("/chat/papers/k-rust.png")}
  .tag{background:var(--desk-tag);color:var(--on-desk-tag);border:3px solid var(--desk-tag-edge);padding:10px 12px 10px 20px;display:grid;gap:8px;
    text-shadow:none;clip-path:polygon(14px 0,100% 0,100% 100%,14px 100%,0 calc(100% - 14px),0 14px)}
  .tag h2{overflow-wrap:anywhere;color:inherit}
  .tag .dim{color:color-mix(in srgb,var(--on-desk-tag) 85%,var(--desk-tag))}
  .tag :is(button,select){color:var(--ink)}
  ul{list-style:none;padding:0;display:grid;gap:6px}
  li{display:flex;align-items:center;justify-content:space-between;gap:10px}
  li span{overflow-wrap:anywhere}
  .row{display:flex;flex-wrap:wrap;gap:8px}
  .row select{flex:1 1 180px;background:var(--desk-well);border:1px solid var(--line-2);border-radius:4px;min-height:44px;
    padding:4px 10px;font-size:16px}
`;

const KEYS_BODY = `<div id="held-keys" class="desk">
  <header><h1>Keys</h1></header>
  ${bagTabs("keys")}
  <main>
    <p id="say" role="status"></p>
    <div id="keys"></div>
  </main>
  <div id="message" role="status"></div>
  <footer>A door's owner or staff can give you a key.</footer>
</div>`;
