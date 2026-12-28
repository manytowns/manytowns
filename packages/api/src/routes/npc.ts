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
import {
  assign,
  describePart,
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
import { roomAccessDecisionByPath } from "../registry/db-registry.ts";
import { classifyMapStorageRoomPathname } from "../registry/room-path.ts";
import { gameScreenHtml, SCREEN_LOOK } from "./game-screen.ts";
import { answerPreflight, forScript } from "./map-script.ts";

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
  return value;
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
  const pictures = npcPictures(db, config);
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

  app.get("/chat/npc.json", async (request, reply) => {
    const session = await signedIn(request, reply);
    if (!session) return reply;
    return reply.send(await npcAnswer(db, game, pictures, session.player));
  });

  // The map script says this every half minute, for everybody in a room.
  answerPreflight(app, ["/chat/npc/here"]);
  app.post<{ Body: Body | null }>("/chat/npc/here", async (request, reply) => {
    forScript(request, reply);
    const session = await deps.resolveSession(request);
    if (!session) return reply.code(401).send({ error: "unauthenticated" });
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
    return reply.send({
      face: NO_FACE,
      ...more,
      ...here,
      told: here.told ?? told ?? null,
      arrive: here.arrive ?? arrive ?? null,
      go: npc ? turnUrl(npc, !here.playing) : turn ? turnUrl(turn, turn.isBack) : null,
    });
  });

  /** One of the page's buttons. `act` says what came of it. */
  function on(
    path: string,
    who: Who,
    act: (
      session: Session,
      body: Body,
    ) => Promise<{ done?: string; go?: string; offer?: unknown } | void>,
  ): void {
    app.post<{ Body: Body | null }>(`/chat/npc${path}`, async (request, reply) => {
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
        const came = (await act(session, request.body ?? {})) ?? {};
        request.log.info({ playerId: player.id, act: path, npc: request.body?.npc }, "npc");
        if (came.go || "offer" in came) return reply.send(came);
        return reply.send({ ...came, answer: await npcAnswer(db, game, pictures, player) });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        return reply.code(409).send({ error: "refused", message: error.message });
      }
    });
  }

  on("/in", "anyone", async ({ player, roomUrl }, body) => {
    const roomPath = new URL(roomUrl).pathname;
    if (!runsGames(player)) {
      // A locked room lets characters in, not players: the NPC would be left outside.
      const room = classifyMapStorageRoomPathname(roomPath);
      const access =
        room.kind === "local" ? await roomAccessDecisionByPath(db, room.roomPath) : null;
      if (access?.kind === "door") throw new NpcError("Go outside first, then step in.");
    }
    const turn = await stepIn(db, game, player, {
      npc: id(body, "npc"),
      ...(body.character === undefined ? {} : { character: id(body, "character") }),
      own: spotFrom(body.own),
      at: spotFrom(body.at),
      roomPath,
    });
    return { go: turnUrl(turn, false) };
  });

  on("/out", "anyone", async ({ player, roomUrl }) => {
    const turn = await stepOut(db, player.id);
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

  on("/remove", "gm", async (_session, body) => ({ done: await removeKept(db, id(body, "npc")) }));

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
