/**
 * "Play an NPC" in the game: the page behind the mask button, its data, and what its
 * buttons do. Who may do what is decided in npc-parts.ts and, for staff's buttons,
 * here; the page only shows what it is given.
 *
 * Like the rest of /chat, these are reached without the app session cookie, so each
 * path is listed in the forward-auth skip_path_regex and the data routes take only
 * the room token, a header no other site can make a browser send.
 */
import { readFileSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import type { NpcTurn } from "../chat/rp-npc.ts";
import type { GameParts, Session } from "../game/game.ts";
import { Refusal, type NpcAct } from "../game/town.ts";
import { NpcError } from "../npc-error.ts";
import { createFigures, placedForSession, placedNpcSources } from "../figures.ts";
import type { FigureOrderResult, PlacedFigure } from "../game/figures.ts";
import {
  assign,
  bodyToPlace,
  describePart,
  findPart,
  handBack,
  keepPerson,
  npcAnswer,
  npcHere,
  npcPictures,
  offerPerson,
  removeKept,
  restoreNote,
  runsGames,
  saveNote,
  stepIn,
  stepOut,
  unassign,
  type Spot,
} from "../npc-parts.ts";
import { characterAvatarUrl } from "../woka.ts";
import { FIGURE_LIMITS } from "../../../../rpgjs/src/shared/placed-figures.ts";
import { endPlays, observePlays, playTransaction } from "../npc-plays.ts";
import { roomAccessDecisionByPath } from "../registry/db-registry.ts";
import { classifyMapStorageRoomPathname } from "../registry/room-path.ts";
import { registerFigureReportPage } from "./figure-report.ts";
import { gameScreenHtml, SCREEN_LOOK } from "./game-screen.ts";
import { answerPreflight, forScript, ROOM_TOKEN_HEADER } from "./map-script.ts";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

type Body = Record<string, unknown>;
type Who = "anyone" | "staff" | "gm";

/** Somewhere on a map, from a browser. */
export function spotFrom(value: unknown): Spot | null {
  const { x, y } = (value ?? {}) as Partial<Spot>;
  const isPlace = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= 0 && n < 100_000;
  return isPlace(x) && isPlace(y) ? { x: Math.round(x), y: Math.round(y) } : null;
}

/** Where on this server to send the game so that it loads as somebody else. */
export function turnUrl({ name, roomPath }: NpcTurn, isBack: boolean): string {
  const asked = new URLSearchParams({ name, path: roomPath, ...(isBack ? { back: "1" } : {}) });
  return `/chat/npc/turn#${asked}`;
}

/** What the map script hears in a game without disguises. */
const NO_FACE = { id: null, wearing: null, ask: null, canDisguise: false };

/** An id from a body. A page never sends anything else. */
function id(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !UUID.test(value)) throw new NpcError("That didn't go through.");
  return value.toLowerCase();
}

const text = (body: Body, key: string): string => {
  const value = body[key];
  return typeof value === "string" ? value.trim() : "";
};

export function registerNpcRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  deps: {
    resolveSession: (request: FastifyRequest) => Promise<Session | null>;
    game: Pick<GameParts, "npcs" | "stillHere">;
  },
): void {
  const { game } = deps;
  registerFigureReportPage(app, config.playUrl);
  observePlays(db, game.npcs?.played);
  const pictures = npcPictures(db, config);
  const walkingPictures = npcPictures(db, config, characterAvatarUrl);
  const figures = createFigures(config, db);
  const transitions = new Map<string, Promise<void>>();
  const npcChanges = new Map<string, Promise<void>>();
  const transitionPaths = new Set(["/in", "/figure/in", "/out", "/back", "/place"]);
  function queued<T>(
    pending: Map<string, Promise<void>>,
    key: string,
    act: () => Promise<T>,
  ): Promise<T> {
    const result = (pending.get(key) ?? Promise.resolve()).then(act);
    const tail = result.then(
      () => {},
      () => {},
    );
    pending.set(key, tail);
    void tail.then(() => {
      if (pending.get(key) === tail) pending.delete(key);
    });
    return result;
  }
  /** A heartbeat's snapshot and cleanup must wait for this player's current change. */
  function inTurn<T>(playerId: string, act: () => Promise<T>): Promise<T> {
    return queued(transitions, playerId, act);
  }
  const page = gameScreenHtml(config.playUrl, {
    title: "Play an NPC",
    module: game.npcs?.page?.browserModule ?? "rp-npcs",
    css: `${game.npcs?.page?.css ?? ""}${NPC_CSS}`,
    body: NPC_BODY,
  });
  app.get("/chat/npc", async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(page),
  );
  app.get("/chat/npc/turn", async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(turnHtml(config.playUrl)),
  );
  // With the dot while somebody says an NPC died and staff haven't answered.
  for (const name of ["mask", "mask-dot"]) {
    const png = readFileSync(new URL(`../assets/npc/${name}.png`, import.meta.url));
    app.get(`/chat/npc/${name}.png`, async (_request, reply) =>
      reply.type("image/png").header("cache-control", "public, max-age=3600").send(png),
    );
  }

  async function signedIn(request: FastifyRequest, reply: FastifyReply): Promise<Session | null> {
    reply.header("cache-control", "private, no-store");
    const session = await deps.resolveSession(request);
    if (!session) await reply.code(401).send({ error: "unauthenticated" });
    return session;
  }

  // The map runs at the play origin. Both routes still require a staff room token.
  const playOrigin = new URL(config.playUrl).origin;
  function forFigures(request: FastifyRequest, reply: FastifyReply): boolean {
    reply
      .header("cache-control", "private, no-store")
      .header("vary", `Origin, ${ROOM_TOKEN_HEADER}`);
    if (playOrigin === "null" || request.headers.origin !== playOrigin) return false;
    reply.header("access-control-allow-origin", playOrigin);
    return true;
  }
  for (const [path, method] of [
    ["/chat/npc/figures.json", "GET"],
    ["/chat/npc/figures", "POST"],
  ] as const) {
    app.options(path, async (request, reply) => {
      if (forFigures(request, reply)) {
        reply
          .header("access-control-allow-methods", method)
          .header(
            "access-control-allow-headers",
            method === "POST" ? `${ROOM_TOKEN_HEADER}, content-type` : ROOM_TOKEN_HEADER,
          )
          .header("access-control-max-age", "600");
      }
      return reply.code(204).send();
    });
  }

  app.get("/chat/npc.json", async (request, reply) => {
    const session = await signedIn(request, reply);
    if (!session) return reply;
    return reply.send(await npcAnswer(db, game, pictures, session.player));
  });

  async function placed(session: Session, command: object): Promise<FigureOrderResult> {
    if (!config.gameAdmin) throw new NpcError("The game server is not here.");
    const result = await placedForSession(config, db, session, command);
    if (!result.ok) throw new NpcError(result.why ?? "That didn't go through.");
    return result;
  }

  app.get("/chat/npc/figures.json", async (request, reply) => {
    forFigures(request, reply);
    const session = await signedIn(request, reply);
    if (!session) return reply;
    if (!runsGames(session.player)) return reply.code(403).send({ error: "staff_only" });
    const result = config.gameAdmin ? await placed(session, { do: "list" }) : { figures: [] };
    return reply.send({
      limits: FIGURE_LIMITS,
      figures: result.figures.map((figure) => ({
        ...figure,
        isMine: figure.ownerId === session.player.id,
      })),
      playingPlaced:
        result.figures.find(({ steppedInBy }) => steppedInBy === session.player.id)?.id ?? null,
    });
  });

  /** The game server supplies this position, never the page's remembered one. */
  async function stands(session: Session): Promise<Spot | null> {
    const here = (await figures.in(session.roomUrl)).find(
      ({ playerId }) => playerId === session.player.id,
    );
    return here ? { x: here.x, y: here.y } : null;
  }

  /**
   * The placed figures, for what has to go on without them. Null while the game server is away or
   * refuses. A figure nobody plays any more is left standing at the next word that gets through.
   */
  async function placedIfKnown(session: Session): Promise<PlacedFigure[] | null> {
    try {
      return (await placed(session, { do: "list" })).figures;
    } catch (error) {
      app.log.warn({ err: error }, "The game server did not list the placed figures");
      return null;
    }
  }

  async function leavePlaced(
    session: Session,
    leave = true,
    known?: PlacedFigure[],
  ): Promise<PlacedFigure | null> {
    if (!config.gameAdmin || !runsGames(session.player)) return null;
    const figures = known ?? (await placed(session, { do: "list" })).figures;
    const figure = figures.find(({ steppedInBy }) => steppedInBy === session.player.id);
    if (!figure) return null;
    const at = await stands(session);
    if (leave && !at) throw new NpcError("Wait for your figure to arrive, then try again.");
    const restored = await placed(session, {
      do: "step out",
      ids: [figure.id],
      revisions: { [figure.id]: figure.revision },
      at: at ?? figure.at,
      leave,
    });
    return restored.figures.find(({ id }) => id === figure.id) ?? null;
  }

  function selection(body: Body): { ids: string[]; revisions: Record<string, number> } {
    if (
      !Array.isArray(body.ids) ||
      body.ids.length === 0 ||
      body.ids.length > FIGURE_LIMITS.room ||
      !body.ids.every((id) => typeof id === "string" && id.startsWith("placed:") && id.length < 100)
    ) {
      throw new NpcError("Pick a figure first.");
    }
    const ids = [...new Set(body.ids)] as string[];
    const revisions = body.revisions as Record<string, unknown> | undefined;
    if (
      !revisions ||
      ids.some((id) => !Number.isSafeInteger(revisions[id]) || Number(revisions[id]) < 0)
    ) {
      throw new NpcError("The figures changed. Open the list again.");
    }
    return { ids, revisions: Object.fromEntries(ids.map((id) => [id, revisions[id] as number])) };
  }

  // The map script says this every half minute, for everybody in a room.
  answerPreflight(app, ["/chat/npc/here"]);
  app.post<{ Body: Body | null }>("/chat/npc/here", async (request, reply) => {
    forScript(request, reply);
    const session = await deps.resolveSession(request);
    if (!session) return reply.code(401).send({ error: "unauthenticated" });
    return inTurn(session.player.id, async () => {
      const body = request.body ?? {};
      const { shown } = body;
      const isNew = shown !== null && typeof shown !== "string";
      const here = await npcHere(
        db,
        game,
        session.player,
        new URL(session.roomUrl).pathname,
        isNew ? undefined : shown,
      );
      const { turn: npc } = here;
      const said = { isNew: shown === undefined, isTurning: npc !== null, body };
      const { more, told, arrive, turn } = (await game.stillHere?.(session, said)) ?? {};
      let playingPlaced: string | null = null;
      if (config.gameAdmin && runsGames(session.player)) {
        // `npcHere` gave away the spot to arrive at, so nothing here may keep the answer back.
        const list = await placedIfKnown(session);
        const held = list?.find(({ steppedInBy }) => steppedInBy === session.player.id);
        playingPlaced = held?.id ?? null;
        if (held && !here.playing) {
          try {
            await leavePlaced(session, true, list!);
          } catch (error) {
            app.log.warn({ err: error, figureId: held.id }, "A figure could not be left yet");
          }
        }
      }
      return reply.send({
        face: NO_FACE,
        ...more,
        ...here,
        playingPlaced: here.playing ? playingPlaced : null,
        told: here.told ?? told ?? null,
        arrive: here.arrive ?? arrive ?? null,
        go: npc ? turnUrl(npc, !here.playing) : turn ? turnUrl(turn, turn.isBack) : null,
      });
    });
  });

  /** One of the page's buttons. `act` says what came of it. */
  function on(
    path: string,
    who: Who,
    act: (
      session: Session,
      body: Body,
    ) => Promise<{ done?: string; go?: string; offer?: unknown; createdIds?: string[] } | void>,
  ): void {
    app.post<{ Body: Body | null }>(`/chat/npc${path}`, async (request, reply) => {
      if (path === "/figures") forFigures(request, reply);
      const session = await signedIn(request, reply);
      if (!session) return reply;
      const { player } = session;
      if (who === "gm" ? !player.isGm : who === "staff" && !runsGames(player)) {
        return reply.code(403).send({
          error: "staff_only",
          message: who === "gm" ? "Only GMs can do that." : "Only staff can do that.",
        });
      }
      try {
        const perform = async () => {
          const body = request.body ?? {};
          const invoke = () => act(session, body);
          // Always take the player queue first and the NPC queue second. The handler
          // reads the figure again after discovery, once it holds the NPC queue.
          if (path === "/in" || path === "/place")
            return queued(npcChanges, id(body, "npc"), invoke);
          if (path === "/figure/in") {
            const list = await placed(session, { do: "list" });
            const figure = list.figures.find(({ id }) => id === text(body, "id"));
            if (!figure?.npcId) throw new NpcError("That figure cannot be played.");
            return queued(npcChanges, figure.npcId.toLowerCase(), invoke);
          }
          return invoke();
        };
        const came =
          (await (transitionPaths.has(path) ? inTurn(player.id, perform) : perform())) ?? {};
        request.log.info({ playerId: player.id, act: path, npc: request.body?.npc }, "npc");
        if (came.go || "offer" in came) return reply.send(came);
        return reply.send({ ...came, answer: await npcAnswer(db, game, pictures, player) });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        return reply.code(409).send({ error: "refused", message: error.message });
      }
    });
  }

  on("/in", "anyone", async (session, body) => {
    const { player, roomUrl } = session;
    const roomPath = new URL(roomUrl).pathname;
    if (config.gameAdmin) {
      const { part } = await findPart(db, game, player, id(body, "npc"), new Date());
      if (part.places === 1) {
        const sources = await placedNpcSources(config);
        if (
          sources.npcIds.has(part.id) ||
          (part.runtimeId && part.characterId && sources.characterIds.has(part.characterId))
        ) {
          throw new NpcError("That NPC is busy. Choose another.");
        }
      }
    }
    if (!runsGames(player)) {
      // A locked room lets characters in, not players: the NPC would be left outside.
      const room = classifyMapStorageRoomPathname(roomPath);
      const access =
        room.kind === "local" ? await roomAccessDecisionByPath(db, room.roomPath) : null;
      if (access?.kind === "door") throw new NpcError("Go outside first, then step in.");
    }
    if (
      config.gameAdmin &&
      runsGames(player) &&
      (await placed(session, { do: "list" })).figures.some(
        ({ steppedInBy }) => steppedInBy === player.id,
      )
    )
      throw new NpcError("Step out of your placed figure first.");
    const turn = await stepIn(db, game, player, {
      npc: id(body, "npc"),
      ...(body.character === undefined ? {} : { character: id(body, "character") }),
      own: spotFrom(body.own),
      at: spotFrom(body.at),
      roomPath,
    });
    return { go: turnUrl(turn, false) };
  });

  on("/place", "staff", async (session, body) => {
    const at = spotFrom(body.at);
    if (!at) throw new NpcError("Pick a spot first.");
    const count = body.count === undefined ? 1 : body.count;
    if (!Number.isSafeInteger(count) || Number(count) < 1)
      throw new NpcError("Choose how many figures.");
    if (Number(count) > FIGURE_LIMITS.owner)
      throw new NpcError(`You can have ${FIGURE_LIMITS.owner} figures at once.`);
    const who = await bodyToPlace(
      db,
      game,
      session.player,
      id(body, "npc"),
      body.character === undefined ? undefined : id(body, "character"),
    );
    if (who.single && count !== 1) throw new NpcError("There is only one of this NPC.");
    const picture = (await walkingPictures([who.characterId])).get(who.characterId);
    if (!picture) throw new NpcError("Their look is not ready yet.");
    const result = await placed(session, { do: "place", ...who, picture, at, count });
    return { done: "Figures placed.", createdIds: result.createdIds };
  });

  on("/figures", "staff", async (session, body) => {
    const selected = selection(body);
    const action = text(body, "do");
    const command: Record<string, unknown> = { do: action, ...selected };
    if (action === "walk" || action === "face") {
      // A figure's middle may be just above the room's top edge; its feet stay inside.
      const middle = (body.at ?? {}) as Partial<Spot> & { z?: unknown };
      if (middle.z !== undefined && middle.z !== 0) throw new NpcError("Pick a spot in this room.");
      const at = spotFrom({
        x: middle.x,
        y: typeof middle.y === "number" ? middle.y + 16 : NaN,
      });
      if (!at) throw new NpcError("Pick a spot first.");
      command.at = { x: at.x, y: at.y - 16 };
    } else if (action === "turn") {
      if (!["up", "down", "left", "right"].includes(text(body, "to")))
        throw new NpcError("Choose a way to face.");
      command.to = text(body, "to");
    } else if (action === "say") {
      const line = text(body, "text");
      if (!line || line.length > 200) throw new NpcError("Keep the line to 200 characters.");
      command.text = line;
    } else if (!["stop", "remove", "take"].includes(action))
      throw new NpcError("Choose what to do.");
    const before =
      action === "remove" || action === "take" ? await placed(session, { do: "list" }) : null;
    const players = (before?.figures ?? []).flatMap(({ id, steppedInBy }) =>
      steppedInBy && selected.ids.includes(id) ? [steppedInBy] : [],
    );
    if (players.length) {
      // A refusal leaves every play as it was.
      await playTransaction(db, async (tx) => {
        await endPlays(tx, players, "staff", game.npcs?.played);
        await placed(session, command);
      });
    } else await placed(session, command);
    const done: Record<string, string> = {
      walk: "Walking to the spot.",
      stop: "Stopped.",
      turn: "Turned.",
      face: "Facing the spot.",
      say: "Line sent.",
      take: "You now run these figures.",
      remove: "Figures taken out.",
    };
    return { done: done[action] };
  });

  on("/figure/in", "staff", async (session, body) => {
    const figureId = text(body, "id");
    const selected = selection({ ids: [figureId], revisions: { [figureId]: body.revision } });
    const list = await placed(session, { do: "list" });
    const figure = list.figures.find(({ id }) => id === figureId);
    if (!figure?.npcId || !figure.characterId) throw new NpcError("That figure cannot be played.");
    const own = await stands(session);
    if (!own) throw new NpcError("Wait for your figure to arrive, then try again.");
    if (list.figures.some(({ steppedInBy }) => steppedInBy === session.player.id))
      throw new NpcError("Step out of your placed figure first.");
    const held = await placed(session, { do: "step in", ...selected });
    const suspended = held.figures.find(({ id }) => id === figureId)!;
    let entered: Awaited<ReturnType<typeof stepIn>> | null = null;
    try {
      entered = await stepIn(db, game, session.player, {
        npc: figure.npcId,
        own,
        at: suspended.at,
        roomPath: new URL(session.roomUrl).pathname,
        placed: { id: figure.id, characterId: figure.characterId, name: figure.name },
      });
      const checked = await placed(session, { do: "list" });
      const current = checked.figures.find(({ id }) => id === figureId);
      if (current?.steppedInBy !== session.player.id || current.ownerId !== session.player.id)
        throw new NpcError("That figure was taken or removed. Choose another.");
      return { go: turnUrl(entered, false) };
    } catch (error) {
      if (entered) {
        const playId = entered.playId;
        await playTransaction(db, (tx) =>
          endPlays(tx, [session.player.id], "staff", game.npcs?.played, playId),
        );
      }
      const checked = await placedForSession(config, db, session, { do: "list" });
      const current = checked.figures.find(({ id }) => id === figureId);
      if (
        checked.ok &&
        current?.steppedInBy === session.player.id &&
        current.ownerId === session.player.id
      )
        await placedForSession(config, db, session, {
          do: "step out",
          ids: [figureId],
          revisions: { [figureId]: current.revision },
          at: current.at,
          leave: true,
        });
      throw error;
    }
  });

  on("/out", "anyone", async (session, body) => {
    const { player, roomUrl } = session;
    if (body.leavePlaced === false) {
      const list =
        config.gameAdmin && runsGames(player) ? await placed(session, { do: "list" }) : null;
      const figure = list?.figures.find(({ steppedInBy }) => steppedInBy === player.id);
      const turn = await stepOut(db, player.id, game);
      if (figure) {
        // Removal cannot be undone, so the play must have committed first. The revision
        // and actor checks leave any figure taken over in the meantime alone.
        const result = await placedForSession(config, db, session, {
          do: "step out",
          ids: [figure.id],
          revisions: { [figure.id]: figure.revision },
          at: figure.at,
          leave: false,
        });
        if (!result.ok)
          app.log.info(
            { figureId: figure.id, why: result.why },
            "A figure changed while its player stepped out",
          );
      }
      const here = { name: "your character", roomPath: new URL(roomUrl).pathname };
      return { go: turnUrl(turn ?? here, true) };
    }
    let restored: PlacedFigure | null = null;
    let turn;
    // The page names a choice only for a placed figure. Anybody else can always step out.
    const isPlaced = body.leavePlaced !== undefined;
    try {
      turn = await stepOut(db, player.id, game, async () => {
        if (!config.gameAdmin || !runsGames(player)) return;
        const known = isPlaced ? undefined : await placedIfKnown(session);
        if (known !== null) restored = await leavePlaced(session, true, known);
      });
    } catch (error) {
      const undone = restored as PlacedFigure | null;
      if (undone)
        await placed(session, {
          do: "step in",
          ids: [undone.id],
          revisions: { [undone.id]: undone.revision },
        });
      throw error;
    }
    const here = { name: "your character", roomPath: new URL(roomUrl).pathname };
    return { go: turnUrl(turn ?? here, true) };
  });

  on("/back", "anyone", async ({ player }, body) => {
    const { message, turn } = await handBack(db, game, player, id(body, "npc"));
    return turn ? { go: turnUrl(turn, true) } : { done: message };
  });

  on("/note", "anyone", async ({ player }, body) =>
    saveNote(db, game, player, id(body, "npc"), text(body, "body")),
  );

  on("/note/restore", "staff", async ({ player }, body) => {
    await restoreNote(db, player, id(body, "npc"), id(body, "note"));
    return { done: "The earlier version is back." };
  });

  on("/someone", "staff", async (_session, body) => ({
    offer: await offerPerson(db, pictures, text(body, "not")),
  }));

  for (const [path, change] of [
    ["/assign", assign],
    ["/unassign", unassign],
  ] as const) {
    on(path, "staff", async ({ player }, body) => ({
      done: await change(db, game, player, {
        npc: id(body, "npc"),
        player: id(body, "player"),
        everyGame: body.everyGame === true,
      }),
    }));
  }

  on("/keep", "gm", async ({ player }) => ({ done: await keepPerson(db, game, player) }));

  on("/edit", "gm", async (_session, body) => {
    await describePart(db, id(body, "npc"), {
      line: text(body, "line"),
      howToPlay: text(body, "howToPlay"),
    });
    return { done: "Saved." };
  });

  on("/remove", "gm", async (_session, body) => ({
    done: await removeKept(db, id(body, "npc"), game),
  }));

  const add = (who: Who, acts: Readonly<Record<string, NpcAct>> = {}) => {
    for (const [name, act] of Object.entries(acts)) {
      on(`/${name}`, who, async (session, body) => {
        const done = await act(id(body, "npc"), body, session);
        return done ? { done } : undefined;
      });
    }
  };
  add("anyone", game.npcs?.acts);
  add("staff", game.npcs?.staffActs);
}

const turnHtml = (playUrl: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>One moment</title>
<style>
${SCREEN_LOOK}  body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;
  background:var(--well);color:var(--ink);font:22px/1.3 var(--heading);text-align:center}</style></head>
<body data-play="${new URL(playUrl).origin}"><p id="turn" role="status"></p>
<script type="module" src="/chat/mod/rp-npc.js"></script></body></html>`;

const NPC_CSS = `  #title:focus{outline:none}
  h3{font:400 17px/1.2 var(--heading);color:var(--amber);margin-bottom:6px}
  p,h1,h3,b,.has span{overflow-wrap:anywhere}
  .dim{color:var(--dim)}
  .ok{color:var(--ok)}
  .small{font-size:13px}
  .play{white-space:pre-line}
  #npc-screen{height:100%;display:flex;flex-direction:column}
  body:not([data-state=ok]) :is(#say,#body){display:none}
  header{align-items:center;gap:8px}
  #back{width:44px;height:44px;flex:none;border:1px solid var(--line-2);border-radius:4px;background:none;
    color:var(--dim);font-size:18px}
  #back:hover{border-color:var(--amber);color:var(--ink)}
  #say{padding:9px 14px;background:var(--note);border-bottom:1px solid var(--line-2)}
  #body{flex:1;overflow-y:auto;padding:14px;display:grid;gap:16px;align-content:start;
    scrollbar-color:var(--line-2) transparent}
  [aria-busy] #body{opacity:.6;pointer-events:none}
  .shelves{display:grid;gap:16px}
  input,select,textarea{background:var(--well);border:1px solid var(--line-2);border-radius:4px;padding:8px 10px;
    min-height:44px;font:inherit;font-size:16px;color:inherit;width:100%}
  textarea{resize:vertical}
  .npc{display:grid;grid-template-columns:52px 1fr;gap:10px;align-items:center;text-align:left;width:100%;
    background:none;border:0;border-top:1px solid var(--line);padding:6px 4px;min-height:62px}
  .npc:hover{background:var(--panel-2)}
  .npc b{display:block;font:400 17px/1.25 var(--heading)}
  .npc span span{display:block;font-size:14px}
  .pic{display:block;width:52px;height:52px;overflow:hidden}
  .pic img{width:100%;height:100%;object-fit:contain;image-rendering:pixelated;display:block}
  .top{display:flex;gap:14px;align-items:center}
  .top .pic{width:96px;height:96px;flex:none;background:var(--well);border:1px solid var(--line-2);border-radius:4px}
  .box{background:var(--bg);border:1px solid var(--line-2);border-radius:4px;padding:12px;display:grid;gap:10px}
  .box h3{margin:0}
  form{display:grid;gap:8px}
  form label{display:grid;gap:4px}
  .go,.btn{border-radius:4px;min-height:44px;padding:8px 16px}
  .go{background:var(--amber);border:1px solid var(--amber);color:var(--on-amber);font-weight:700}
  .go:hover{background:var(--amber-hover)}
  .btn{border:1px solid var(--line-2);background:var(--panel-2);color:var(--amber)}
  .btn:hover{border-color:var(--amber)}
  .link{background:none;border:0;padding:8px 0;color:var(--amber);text-decoration:underline}
  .acts{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  form .tick{display:flex;gap:10px;align-items:center;min-height:44px}
  .tick input{width:20px;min-height:20px;flex:none;margin:0;accent-color:var(--amber)}
  .has{display:flex;gap:10px;align-items:center;justify-content:space-between}
  .has .small{display:block}
  .has .btn{flex:none}
  summary{cursor:pointer;min-height:44px;display:flex;align-items:center;color:var(--dim)}
  details .has{border-top:1px solid var(--line);padding:8px 0}
  /* As in the runner's kit: beside the game, its close button sits outside. */
  @media(min-device-width:768px){header{min-height:55px;padding:6px 12px}}
`;

const NPC_BODY = `<div id="npc-screen">
  <header><button id="back" type="button" aria-label="Back to the list" hidden>&larr;</button>
    <h1 id="title" tabindex="-1">Play an NPC</h1></header>
  <div id="say" role="status" hidden></div>
  <main id="body"></main>
  <div id="message" role="status"><h2>One moment</h2></div>
</div>`;
