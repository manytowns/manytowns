/**
 * The hosted game inside the world: what the room script asks for as people move
 * about, the screen at a module's table, and the screen staff run the game from.
 *
 * Like the rest of /chat, each path is listed in the forward-auth skip_path_regex,
 * and every data route takes only the room token. The token carries the room the
 * server saw the player enter.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import { stack } from "../../../theme/src/index.ts";
import type { TableView } from "../chat/rp-table.ts";
import type { RunView } from "../chat/rp-run-game.ts";
import type { ApiConfig } from "../config.ts";
import { isInRoom } from "../doors.ts";
import {
  doorUrl,
  isPlaying,
  loadHostedGame,
  moduleInRoom,
  openModuleFor,
  playersAtTable,
  type HostedGame,
  type HostedItem,
  type MeetingLists,
} from "../game-host.ts";
import { behindDoor, stateOf } from "../game-schedule.ts";
import { callPlayers, changeGame, endModule, runView } from "../game-run.ts";
import { OUTCOME_MAX, RunError } from "../run-error.ts";
import { whereWordGoes } from "../town-word.ts";
import type { EventAnswers } from "../game/events.ts";
import type { Session } from "../game/game.ts";
import type { WhosHere } from "../whos-here.ts";
import {
  mapStorageRoomUrl,
  MODULE_DOOR_COUNT,
  MODULE_DOORS_UNBOARDED,
  MODULE_LOBBY_PATH,
} from "../world-registry.ts";
import { theme, THEME_URL } from "../theme.ts";
import { gameScreenHtml } from "./game-screen.ts";
import { answerPreflight, forScript } from "./map-script.ts";

/** How long a call to the table stays on a player's screen. */
const CALL_MS = 3 * 60_000;

export function registerHostedGameRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  deps: {
    resolveSession: (request: FastifyRequest) => Promise<Session | null>;
    joinMeetings?: MeetingLists;
    /** What else the room script is told each time: the cards here, the calls for a Guide. */
    floor?: (session: Session) => Promise<object>;
    /** What the game knows of the event. */
    events?: EventAnswers;
    /** Where players see the event. */
    eventPage?: string;
    /** "maps/*.wam" of the town, where the way out of a module leads. */
    town: string;
    here: Pick<WhosHere, "heard" | "count">;
    /** Keeps who came, for the game report. */
    attend: (session: Session, game: HostedGame | null, now: Date) => Promise<void>;
  },
): void {
  const { events = {} } = deps;
  const town = mapStorageRoomUrl(deps.town);
  const pages = {
    "/chat/game/table": gameScreenHtml(config.playUrl, {
      title: "Your module",
      module: "rp-table",
      css: TABLE_CSS,
      body: TABLE_BODY,
    }),
    "/chat/game/run": gameScreenHtml(config.playUrl, {
      title: "Run the game",
      module: "rp-run-game",
      css: RUN_CSS,
      body: runBody(deps.eventPage),
    }),
    "/chat/game/signs": SIGNS_PAGE,
  };
  for (const [path, page] of Object.entries(pages)) {
    app.get(path, async (_request, reply) =>
      reply.type("text/html").header("cache-control", "no-store").send(page),
    );
  }
  answerPreflight(app, ["/chat/game/now.json"]);

  /** The signed-in session, or null once the refusal has been sent. */
  async function signedIn(request: FastifyRequest, reply: FastifyReply): Promise<Session | null> {
    reply.header("cache-control", "private, no-store");
    const session = await deps.resolveSession(request);
    if (!session) await reply.code(401).send({ error: "unauthenticated" });
    return session;
  }

  // Asked every half minute by the script of every room, so it says only what changes.
  app.get("/chat/game/now.json", async (request, reply) => {
    forScript(request, reply);
    const session = await signedIn(request, reply);
    if (!session) return reply;
    const now = new Date();
    const [game, floor] = await Promise.all([loadHostedGame(db, now), deps.floor?.(session)]);
    deps.here.heard(session, now);
    events.heard?.(session, game, now);
    await deps.attend(session, game, now);
    if (!game) return reply.send({ game: false, ...floor });
    const { player, roomId } = session;
    await deps.joinMeetings?.(game, player.id, now);
    const mine = openModuleFor(game, player.id, now);
    const called = mine?.players.find(({ playerId }) => playerId === player.id)?.calledAt;
    const isLobby = roomId === MODULE_LOBBY_PATH;
    return reply.send({
      ...floor,
      game: true,
      announcement: game.row.announcement
        ? { at: game.row.announcedAt?.toISOString() ?? "", text: game.row.announcement }
        : null,
      mine: mine
        ? {
            id: mine.id,
            name: mine.name,
            startsAt: mine.startsAt,
            url: doorUrl(mine.door!),
            calledAt:
              called && now.getTime() - called.getTime() < CALL_MS ? called.toISOString() : null,
          }
        : null,
      behind: moduleInRoom(game, roomId, now)?.id ?? null,
      town,
      ...(isLobby ? { doors: lobbyDoors(game, player, now) } : {}),
    });
  });

  /** The module at the table where this player sits, or null once a refusal has been sent. */
  async function atTable(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ game: HostedGame; item: HostedItem; session: Session; runs: boolean } | null> {
    const session = await signedIn(request, reply);
    if (!session) return null;
    const now = new Date();
    const game = await loadHostedGame(db, now);
    const item = moduleInRoom(game, session.roomId, now);
    const runs = session.player.isStaff || item?.runner?.id === session.player.id;
    // A token outlives the module, and the next one behind the door is somebody else's.
    if (game && item && (runs || isPlaying(item, session.player.id))) {
      return { game, item, session, runs };
    }
    await reply.code(404).send({ error: "no_module" });
    return null;
  }

  async function tableView(
    { game, item, session, runs }: NonNullable<Awaited<ReturnType<typeof atTable>>>,
    now = new Date(),
  ): Promise<TableView> {
    const here = await playersAtTable(db, config, item);
    return {
      id: item.id,
      name: item.name,
      text: item.row.description,
      state: stateOf(item, now),
      startsAt: item.startsAt!.toISOString(),
      endsAt: item.endsAt?.toISOString() ?? null,
      now: now.toISOString(),
      runner: item.runner?.name ?? null,
      players: item.players.map((player) => ({
        id: player.characterId,
        name: player.name,
        here: here.has(player.playerId),
        me: player.playerId === session.player.id,
      })),
      tabletop: events.tabletop?.(game, item) ?? null,
      runs,
      picturesUrl:
        session.player.isStaff || session.player.isGm
          ? new URL("/manager/map-pictures", config.appExternalUrl).href
          : null,
      townUrl: town,
      wordGoes: runs ? await whereWordGoes(db, game.row) : null,
    };
  }

  app.get("/chat/game/table.json", async (request, reply) => {
    const table = await atTable(request, reply);
    return table ? reply.send(await tableView(table)) : reply;
  });

  /** The same, for the runner and staff only, and only from inside the room. */
  async function atOwnTable(request: FastifyRequest, reply: FastifyReply) {
    const table = await atTable(request, reply);
    if (!table) return null;
    if (table.runs && (await isInRoom(db, table.session.player.id, table.session.roomUrl))) {
      return table;
    }
    await reply.code(403).send({ error: "not_runner", message: "Only the runner can do that." });
    return null;
  }

  app.post("/chat/game/table/call", async (request, reply) => {
    const table = await atOwnTable(request, reply);
    if (!table) return reply;
    const here = await playersAtTable(db, config, table.item);
    const missing = table.item.players.map(({ playerId }) => playerId);
    await callPlayers(
      db,
      table.item,
      missing.filter((id) => !here.has(id)),
    );
    return reply.send(await tableView(table));
  });

  app.post("/chat/game/table/end", async (request, reply) => {
    const table = await atOwnTable(request, reply);
    if (!table) return reply;
    const word = (request.body as { word?: unknown } | null)?.word;
    const outcome = typeof word === "string" ? word.trim() : "";
    if (outcome.length > OUTCOME_MAX) {
      return reply.code(400).send({ message: `Keep it to ${OUTCOME_MAX} characters.` });
    }
    try {
      const message = await endModule(db, table.item, outcome);
      request.log.info(
        { playerId: table.session.player.id, module: table.item.id },
        "module ended",
      );
      return await reply.send({ message });
    } catch (error) {
      if (!(error instanceof RunError)) throw error;
      return reply.code(409).send({ message: error.message });
    }
  });

  /** The session of somebody running the game, or null once a refusal has been sent. */
  async function staffer(request: FastifyRequest, reply: FastifyReply): Promise<Session | null> {
    const session = await signedIn(request, reply);
    if (!session || session.player.isStaff || session.player.isGm) return session;
    await reply.code(403).send({ error: "staff_only" });
    return null;
  }

  /** The schedule, with who is here and what the game adds to it. */
  async function screen(now = new Date(), loaded?: HostedGame | null): Promise<RunView> {
    const game = loaded === undefined ? await loadHostedGame(db, now) : loaded;
    const [view, here, own] = await Promise.all([
      runView(db, events, now, game),
      game ? deps.here.count(game, now) : undefined,
      game ? events.runPage?.(game) : undefined,
    ]);
    return { ...view, ...(game ? { here } : {}), ...(own ? { own } : {}) };
  }

  app.get("/chat/game/run.json", async (request, reply) => {
    if (!(await staffer(request, reply))) return reply;
    const now = new Date();
    const game = await loadHostedGame(db, now);
    const isRefreshed = game !== null && ((await events.refresh?.(game, now)) ?? false);
    return reply.send(await screen(now, isRefreshed ? undefined : game));
  });

  app.post("/chat/game/run", async (request, reply) => {
    const session = await staffer(request, reply);
    if (!session) return reply;
    const body = (request.body ?? {}) as Record<string, unknown>;
    try {
      const message = await changeGame(db, events, body);
      request.log.info(
        { playerId: session.player.id, change: body.do, item: body.item },
        "hosted game changed",
      );
      return await reply.send({ message, view: await screen() });
    } catch (error) {
      if (!(error instanceof RunError)) throw error;
      return reply.code(400).send({ message: error.message });
    }
  });
}

/** What stands over each lobby door, and which of them lets this player in now. */
function lobbyDoors(game: HostedGame, player: Session["player"], now: Date) {
  const mine = (item: HostedItem) => item.runner?.id === player.id || isPlaying(item, player.id);
  const doors = Array.from({ length: MODULE_DOOR_COUNT }, (_, index) => {
    const door = index + 1;
    const item = behindDoor(game.items, door, now);
    if (!item) return { door, name: null };
    const state = stateOf(item, now);
    // What a private meeting is stays with the people let in.
    const isSecret = item.kind === "meeting" && !player.isStaff && !mine(item);
    return {
      door,
      name: isSecret ? "Private" : item.name,
      ...(isSecret ? { secret: true } : {}),
      state,
      startsAt: item.startsAt,
      mine: mine(item),
      url:
        player.isStaff || item.runner?.id === player.id || (state !== "later" && mine(item))
          ? doorUrl(door)
          : null,
    };
  });
  // Spare doors lose their boards once something is booked behind them.
  const last = Math.max(...doors.map(({ door, name }) => (name === null ? 0 : door)));
  return { open: Math.max(MODULE_DOORS_UNBOARDED, last), list: doors };
}

const SHARED_CSS = `  h3{font-size:13px;font-weight:700;color:var(--amber);margin-bottom:6px}
  .dim{color:var(--dim)}
  .ok{color:var(--ok)}
  ul{list-style:none;padding:0}
  input,select,textarea{font:inherit;color:var(--ink);background:var(--well);border:1px solid var(--line-2);
    border-radius:4px;padding:6px 8px;min-height:36px;width:100%}
  textarea{resize:vertical}
  main button,a.go,a.other{background:var(--panel);border:1px solid var(--line-2);border-radius:4px;color:var(--amber);
    padding:6px 12px;min-height:36px;text-decoration:none}
  main button.go,a.go{background:var(--amber);color:var(--on-amber);border-color:var(--amber);font-weight:700}
  main button.sure{background:var(--low);color:var(--well);border-color:var(--low);font-weight:700}
  .acts{display:flex;flex-wrap:wrap;gap:8px;align-items:end}
  .note{padding:8px 12px;background:var(--panel-2);box-shadow:inset 3px 0 0 var(--ok)}
  .note.bad{box-shadow:inset 3px 0 0 var(--low)}
  label{display:grid;gap:3px;color:var(--dim);font-size:12px}
`;

const TABLE_CSS = `${SHARED_CSS}  main{height:100%;overflow-y:auto;padding:14px;display:grid;gap:14px;align-content:start}
  .table{height:100%;display:flex;flex-direction:column}
  .table main{flex:1;min-height:0}
  li{padding:4px 0;border-top:1px solid var(--line)}
  li:first-child{border-top:0}
  .off{color:var(--dim)}
  .text{white-space:pre-line;overflow-wrap:anywhere}
  .end{display:grid;gap:8px;justify-items:start}
  .end label{width:100%}
  h2{font-size:20px;overflow-wrap:anywhere}
  body:not([data-state=ok]) main{display:none}
`;

const TABLE_BODY = `<div class="table">
  <main id="table"></main>
  <div id="message" role="status"></div>
</div>`;

const RUN_CSS = `${SHARED_CSS}  .page{height:100%;display:flex;flex-direction:column}
  header a{margin-left:auto;color:var(--amber)}
  main{flex:1;min-height:0;overflow-y:auto;padding:14px;display:grid;gap:14px;align-content:start}
  h2{font-size:18px}
  .troubles{padding:8px 12px;background:var(--panel-2);box-shadow:inset 3px 0 0 var(--low);display:grid;gap:4px}
  .wide{flex:1 1 280px}
  .acts label:not(.wide){flex:0 1 170px}
  .acts .tick{display:flex;gap:6px;align-items:center;flex:0 1 auto;min-height:36px;font-size:13px}
  .tick input{width:auto;min-height:0}
  .check{display:flex;gap:9px;align-items:start;padding:7px 0;color:var(--ink);font-size:13px}
  .check input{width:18px;height:18px;min-height:0;flex:none;margin-top:1px}
  .check span{overflow-wrap:anywhere}
  .places{display:flex;flex-wrap:wrap;gap:0 22px}
  .line{display:flex;gap:14px;align-items:center;justify-content:space-between}
  .line p{overflow-wrap:anywhere}
  .line button{flex:none}
  .own{padding-left:27px;font-size:13px}
  .heard{display:grid;gap:4px;padding:8px 0;border-top:1px solid var(--line)}
  .heard:first-child{border-top:0;padding-top:0}
  .edit{display:grid;gap:8px}
  .edit textarea{width:100%;resize:vertical}
  .word{display:grid;gap:14px;margin:8px 0 0 4px;padding-left:14px;border-left:1px solid var(--line-2)}
  .srow{border-top:1px solid var(--line)}
  main .name{display:grid;grid-template-columns:176px minmax(0,1fr) 90px 100px;gap:10px;align-items:baseline;width:100%;
    text-align:left;background:none;border:0;border-radius:0;color:var(--ink);padding:9px 6px;min-height:40px}
  main .name:hover b,main .name[aria-expanded=true] b{color:var(--amber)}
  .name b{font-weight:400;overflow-wrap:anywhere}
  .name>:last-child{text-align:right}
  .more{display:grid;gap:12px;padding:6px 6px 16px}
  .who{display:flex;flex-wrap:wrap;gap:6px}
  main .who button{color:var(--ink)}
  main .who button.sure{color:var(--well)}
  summary{cursor:pointer;color:var(--amber);padding:6px 0}
  .games li{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;padding:8px 0;border-top:1px solid var(--line)}
  .games b{flex:1 1 200px;font-weight:400}
  body:not([data-state=ok]) main{display:none}
  @media(max-width:767px){
    main .name{grid-template-columns:minmax(0,1fr) auto;gap:2px 10px}
    main .name b{grid-column:1/-1;grid-row:1}
    main .name>:nth-child(3){text-align:right}
    main .name>:last-child:empty{display:none}
  }
`;

const runBody = (eventPage?: string) => `<div class="page">
  <header><h1>Run the game</h1>${eventPage ? `<a href="${eventPage}">What players see</a>` : ""}</header>
  <main id="run"></main>
  <div id="message" role="status"></div>
</div>`;

const { colors, fonts } = theme.values("screens");

/**
 * The names over the lobby's doors, laid over the map as one strip. The room script
 * passes them in the address after "#", so the page needs no account and no polling.
 * Each door takes three tiles, and the strip is one tile and a half high.
 */
const SIGNS_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Doors</title><style>
  ${theme.faces("screens", THEME_URL)}
  /* The game's own page is dark; a page of another scheme is given an opaque ground. */
  :root{color-scheme:dark}
  html,body{margin:0;height:100%;background:transparent;overflow:hidden}
  body{position:relative;font:700 9px/1.15 ${stack(fonts.body!)};color:${colors.ink}}
  div{position:absolute;bottom:1px;width:88px;margin-left:2px;padding:1px 3px;box-sizing:border-box;border-radius:3px;text-align:center;background:${colors.label}}
  b{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
  span{display:block;text-wrap:balance;font-weight:400;color:${colors.quiet}}
  .mine,.mine span{color:${colors.accent}}
</style></head><body><script>
  const draw = () => {
    let signs = [];
    try { signs = JSON.parse(decodeURIComponent(location.hash.slice(1))); } catch {}
    document.body.replaceChildren(...signs.map(({ x, name, when, mine }) => {
      const sign = document.createElement("div");
      if (mine) sign.className = "mine";
      sign.style.left = Number(x) + "px";
      const title = document.createElement("b");
      title.textContent = name;
      const line = document.createElement("span");
      line.textContent = when;
      sign.append(title, line);
      return sign;
    }));
  };
  addEventListener("hashchange", draw);
  draw();
</script></body></html>`;
