/**
 * The game table: the screen that opens from a table in a room, and the moves made
 * at it (game-tables/live-tables.ts).
 *
 * Like the rest of /chat, each path is listed in the forward-auth skip_path_regex,
 * and every data route takes only the room token. The token carries the room the
 * server saw the player enter, so nobody plays at a table in another room.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import { groundFor } from "../../../theme/src/readable.ts";
import { STAKES_TEXT_MAX, type Stakes } from "../chat/rp-game-table.ts";
import { gameKind, readSetup, seatsAt } from "../chat/rp-table-games.ts";
import { MAX_WHISPER_BODY, type WhisperEscrowService } from "../chat/whisper-escrow.ts";
import type { ApiConfig } from "../config.ts";
import type { GameParts } from "../game/game.ts";
import { Refusal } from "../game/town.ts";
import { isInRoom } from "../doors.ts";
import { saveHouse, type TablePlace } from "../game-tables/house.ts";
import { createLiveTables, type TablePlayer } from "../game-tables/live-tables.ts";
import { TableError, type TableAction } from "../game-tables/table-game.ts";
import { TABLE_LOOK } from "../table-look.ts";
import { theme } from "../theme.ts";
import { BAR_GAMES_CSS } from "./bar-games-css.ts";
import { gameScreenHtml } from "./game-screen.ts";
import { answerPreflight, forScript } from "./map-script.ts";
import { BACKGAMMON_CSS } from "./table-css-backgammon.ts";
import { POINTS_CSS } from "./table-css-points.ts";

/** What the area round a table is called; the map script listens for the same names. */
const AREA = /^game-table(?:-[2-4])?$/u;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const BODY_LIMIT = 4 * 1024;
/** How often what the game couldn't do at once is asked again. */
const SWEEP_MS = 60_000;

interface Session {
  player: TablePlayer;
  roomId: string;
  roomUrl: string;
}

type ChatSession = Session & { player: { authentikSub: string } };

function parseStakes(value: unknown): Stakes | null {
  const { kind, text } = (value ?? {}) as Record<string, unknown>;
  if (kind === "fun" || kind === "currency") return { kind, text: null };
  if (kind !== "own" || typeof text !== "string") return null;
  const words = text.replace(/\s+/gu, " ").trim();
  return words && words.length <= STAKES_TEXT_MAX ? { kind, text: words } : null;
}

function parseMove(value: unknown): TableAction | null {
  const move = value as Record<string, unknown> | null | undefined;
  return typeof move?.do === "string" ? (move as TableAction) : null;
}

export function registerGameTableRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  deps: {
    resolveSession: (request: FastifyRequest) => Promise<ChatSession | null>;
    game: Pick<GameParts, "tables" | "openSite">;
    whispers: WhisperEscrowService;
    /** Why this player may not whisper now, or null. Counts as one line. */
    mayNotWhisper(session: ChatSession): Promise<string | null>;
  },
): void {
  const tables = createLiveTables(
    db,
    config,
    deps.game,
    undefined,
    (error, message) => app.log.warn({ err: error }, message),
    deps.whispers,
  );
  let timer: NodeJS.Timeout | undefined;
  let isSweeping = false;
  const sweep = async (): Promise<void> => {
    if (isSweeping) return;
    isSweeping = true;
    await tables
      .sweep()
      .catch((error: unknown) => app.log.warn({ err: error }, "What tables left open failed"));
    isSweeping = false;
  };
  app.addHook("onReady", async () => {
    timer = setInterval(() => void sweep(), SWEEP_MS).unref();
  });
  app.addHook("onClose", async () => clearInterval(timer));
  const { skill, cost, of } = deps.game.tables?.bend ?? {};
  const inScript = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");
  const words = inScript(skill ? { skill, cost, of } : null);
  const page = gameScreenHtml(config.playUrl, {
    title: "Game table",
    module: "rp-game-table",
    css: `${TABLE_CSS}${POINTS_CSS}${BACKGAMMON_CSS}${BAR_GAMES_CSS}`,
    body: `${TABLE_BODY}<script>window.BEND=${words};window.TABLE_LOOK=${inScript(TABLE_LOOK)}</script>`,
  });
  app.get("/chat/game-table", async (_request, reply) =>
    reply.type("text/html").header("cache-control", "no-store").send(page),
  );

  /** The session and the table's place, or null once the refusal has been sent. */
  async function atTable(
    request: FastifyRequest,
    reply: FastifyReply,
    area: unknown,
  ): Promise<{ session: ChatSession; place: TablePlace } | null> {
    reply.header("cache-control", "private, no-store");
    const session = await deps.resolveSession(request);
    if (!session) {
      await reply.code(401).send({ error: "unauthenticated" });
      return null;
    }
    if (typeof area === "string" && AREA.test(area)) {
      return { session, place: { roomPath: session.roomId, area } };
    }
    await reply.code(404).send({ error: "no_table", message: "There's no table here." });
    return null;
  }

  app.get<{ Querystring: { area?: string } }>("/chat/game-table.json", async (request, reply) => {
    const at = await atTable(request, reply, request.query.area);
    return at ? reply.send(await tables.look(at.session.player, at.place)) : reply;
  });

  /** What to offer whoever comes to a table: sitting down, or who there is to watch. */
  answerPreflight(app, ["/chat/game-table/peek.json"]);
  app.get<{ Querystring: { area?: string } }>(
    "/chat/game-table/peek.json",
    async (request, reply) => {
      forScript(request, reply);
      const at = await atTable(request, reply, request.query.area);
      return at ? reply.send({ says: await tables.peek(at.session.player, at.place) }) : reply;
    },
  );

  /** Do something at the table, from inside the room, and answer with how it stands. */
  function onPost(
    path: string,
    work: (
      player: TablePlayer,
      place: TablePlace,
      body: Record<string, unknown>,
      session: ChatSession,
    ) => Promise<unknown>,
  ): void {
    app.post(path, { bodyLimit: BODY_LIMIT }, async (request, reply) => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const at = await atTable(request, reply, body.area);
      if (!at) return reply;
      const { player, roomUrl } = at.session;
      if (!(await isInRoom(db, player.id, roomUrl))) {
        return reply.code(403).send({ error: "not_here", message: "You're not in this room." });
      }
      try {
        return await reply.send(await work(player, at.place, body, at.session));
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        return reply.code(409).send({ error: "refused", message: error.message });
      }
    });
  }

  onPost("/chat/game-table/start", async (player, place, body) => {
    if (typeof body.match === "string" && UUID.test(body.match)) {
      await tables.startMatch(player, place, body.match);
      return tables.look(player, place);
    }
    const kind = gameKind(String(body.game));
    if (!kind) {
      throw new TableError("Nobody plays that here.");
    }
    const stakes = parseStakes(body.stakes);
    if (!stakes) {
      throw new TableError(`Say what you're playing for in ${STAKES_TEXT_MAX} characters.`);
    }
    if (stakes.kind === "currency" && !kind.forCurrency) {
      throw new TableError("This game isn't played for currency. Name what the loser owes.");
    }
    const setup = readSetup(kind, stakes.kind, body.setup, tables.hasHouse);
    if (!setup) throw new TableError("Look over what you picked and try again.");
    await tables.start(player, place, kind.id, stakes, setup);
    return tables.look(player, place);
  });

  onPost("/chat/game-table/whisper", async (player, place, body, session) => {
    const line = typeof body.line === "string" ? body.line.replace(/\s+/gu, " ").trim() : "";
    if (!line || line.length > MAX_WHISPER_BODY) {
      throw new TableError(`Write a line of up to ${MAX_WHISPER_BODY} letters.`);
    }
    const refused = await deps.mayNotWhisper(session);
    if (refused) throw new TableError(refused);
    await tables.whisper(player, place, String(body.table), line);
    return tables.look(player, place);
  });

  onPost("/chat/game-table/move", async (player, place, body) => {
    const move = parseMove(body.move);
    if (!move || typeof body.table !== "string" || !UUID.test(body.table)) {
      throw new TableError("The table has moved on. Look again.");
    }
    await tables.act(player, place, body.table, move);
    return tables.look(player, place);
  });

  onPost("/chat/game-table/stack", async (player, place, body) => {
    const { cards } = (body.move ?? {}) as Record<string, unknown>;
    if (typeof body.table !== "string" || !UUID.test(body.table)) {
      throw new TableError("The table has moved on. Look again.");
    }
    await tables.stack(player, place, body.table, cards);
    return tables.look(player, place);
  });

  onPost("/chat/game-table/bend", async (player, place, body) => {
    const move = parseMove({ ...(body.move as object), do: "bend" });
    if (!move || typeof body.table !== "string" || !UUID.test(body.table)) {
      throw new TableError("The table has moved on. Look again.");
    }
    const left = await tables.bend(player, place, body.table, move);
    return { mind: left, ...(await tables.look(player, place)) };
  });

  /** Staff set the house rules of this table. */
  onPost("/chat/game-table/house", async (player, place, body) => {
    if (!player.isStaff) throw new TableError("Only staff can set the rules of a table.");
    await saveHouse(db, place, body.house, player.id);
    return tables.look(player, place);
  });

  // Tournaments are the same at every table, and can be looked at from anywhere in town.
  const tournaments = async (player: TablePlayer) => {
    const me = await tables.whoSits(player).catch(() => null);
    return {
      isStaff: player.isStaff,
      ...(await tables.tournamentsFor(player.id, me?.id ?? null)),
    };
  };
  app.get("/chat/game-table/tournaments.json", async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const session = await deps.resolveSession(request);
    if (!session) return reply.code(401).send({ error: "unauthenticated" });
    return reply.send(await tournaments(session.player));
  });
  app.post("/chat/game-table/tournament", { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const session = await deps.resolveSession(request);
    if (!session) return reply.code(401).send({ error: "unauthenticated" });
    try {
      await actOnTournament(session.player, (request.body ?? {}) as Record<string, unknown>);
      return await reply.send(await tournaments(session.player));
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return reply.code(409).send({ error: "refused", message: error.message });
    }
  });

  async function actOnTournament(player: TablePlayer, body: Record<string, unknown>) {
    const { matches } = tables;
    const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
    if (body.do === "create" && player.isStaff) return matches.create(player.id, body, seatsAt);
    if (!isId(body.id)) throw new TableError("The tournament has moved on. Look again.");
    if (body.do === "join") {
      return matches.join(player.id, await tables.whoSits(player), body.id);
    }
    // Under whichever name they signed up; staff can take out anybody.
    if (body.do === "leave") return matches.takeOutPlayer(body.id, player.id);
    if (!player.isStaff) throw new TableError("Only staff can do that.");
    if (body.do === "out" && isId(body.who)) return matches.takeOut(body.id, body.who);
    if (body.do === "start") return matches.start(body.id);
    if (body.do === "stop") return matches.stop(body.id);
    throw new TableError("The tournament has moved on. Look again.");
  }

  // Named for what the first game that had it takes; the browser module reads it by this name.
  onPost("/chat/game-table/mind", async (player) => ({ mind: await tables.readBend(player) }));

  onPost("/chat/game-table/purse", async (player) => ({
    purse: await tables.readPurse(player.id),
  }));
}

const TABLE_BODY = `<header><h1 id="title">Game table</h1><span id="stakes"></span><button type="button" id="leave" hidden>Leave</button></header>
<main id="game"></main>
<div id="message" role="status"></div>`;

const { colors } = theme.values("screens");
/** A cloth that names, scores and hints can be read on, also in a light look. */
const cloth = (color: string) => groundFor(color, [colors.ink!, colors.quiet!, colors.accent!]);

const TABLE_CSS = `  body{display:flex;flex-direction:column}
  body:not([data-state=ok]) :is(header,#game){display:none}
  header{flex-wrap:wrap;gap:4px 14px;align-items:center}
  #stakes{flex:1 1 0;color:var(--dim);overflow-wrap:anywhere}
  #leave,.acts button{background:var(--panel-2);border:1px solid var(--line-2);border-radius:4px;padding:8px 16px;min-height:44px}
  #leave:hover,.acts button:hover:enabled{border-color:var(--amber)}
  .acts .main{background:var(--amber);border-color:var(--amber);color:var(--on-amber);font-weight:700}
  .acts .main:hover:enabled{background:var(--amber-hover)}
  .acts{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;min-height:44px}
  #game{flex:1;min-height:0;overflow-y:auto}
  #table{height:100%;display:grid;grid-template-columns:minmax(0,1fr) 250px}
  #felt{display:flex;flex-direction:column;overflow-y:auto;background:radial-gradient(ellipse at 50% 34%,var(--felt),var(--felt-edge) 75%)}
  #others{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;padding:12px 12px 0}
  .seat{flex:0 1 164px;display:grid;align-content:start;justify-items:center;text-align:center;gap:2px;padding:0 4px 6px;border:1px solid transparent;border-radius:6px}
  .seat.turn{border-color:var(--amber);background:color-mix(in srgb,var(--amber) 10%,transparent)}
  .seat.out{opacity:.55}
  .face{width:128px;height:92px;background:-128px 0/384px 512px no-repeat;image-rendering:pixelated}
  /* Whoever has no figure, such as a computer player: a dim shape of somebody. */
  .face:not([style])::before{content:"";display:block;height:100%;opacity:.3;background:radial-gradient(circle closest-side at 50% 40%,var(--ink) 58%,transparent 62%),radial-gradient(ellipse 34% 34% at 50% 100%,var(--ink) 96%,transparent)}
  .seat b{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .seat small{font-size:13px;min-height:19px}
  .chips{color:var(--amber-hover)}
  .hand{display:flex;justify-content:center;min-height:56px}
  .card{position:relative;flex:none;width:38px;height:54px;padding:6px 0 0 4px;border:1px solid var(--card-edge);border-radius:5px;
    background:var(--card);color:var(--card-ink);font:17px/1 var(--heading);text-align:left;box-shadow:0 2px 0 rgba(0,0,0,.4)}
  .card.red{color:var(--card-red)}
  .card.back{background:repeating-linear-gradient(45deg,var(--card-back) 0 4px,color-mix(in srgb,var(--card-back) 86%,#000) 4px 8px);
    box-shadow:inset 0 0 0 3px var(--card-back-edge),0 2px 0 rgba(0,0,0,.4)}
  .seat .card+.card{margin-left:-13px}
  .card i,.card em{font-style:normal}
  .seat .card{letter-spacing:-1.5px}
  .card i{display:block;font-size:.94em}
  .card.large>span{position:absolute;left:8%;top:8%;text-align:center}
  .card.large em{position:absolute;right:9%;bottom:4%;font-size:1.4em}
  #pot{flex:1;display:grid;place-content:center;justify-items:center;gap:4px;padding:10px 16px;text-align:center}
  #pot strong{font:400 28px/1.1 var(--heading);color:var(--amber-hover)}
  #me{padding:10px 12px 14px;background:color-mix(in srgb,var(--table-shade) 55%,transparent);border-top:1px solid rgba(0,0,0,.4)}
  #me .who{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 16px;max-width:560px;margin:0 auto 14px}
  #me>p:not(.who){text-align:center;padding:12px 0 8px;min-height:41px}
  #mine{gap:8px}
  #mine.folded{opacity:.4}
  #mine .card{width:min(84px,calc((100% - 32px)/5));height:auto;aspect-ratio:5/7;padding:0;font-size:clamp(20px,4vw,30px)}
  #mine .old{opacity:.45}
  #mine button.card:hover{transform:translateY(-4px)}
  #mine .card[aria-pressed=true]{transform:translateY(-12px);outline:3px solid var(--amber)}
  .note{color:var(--low)}
  aside{display:flex;flex-direction:column;min-height:0;overflow-y:auto;border-left:1px solid var(--line);background:var(--bg)}
  aside h2{font-size:16px;padding:10px 12px 6px}
  #log{flex:1 1 120px;min-height:120px;overflow-y:auto;padding:0 12px 12px;font-size:13px}
  #log p{padding:2px 0}
  #log b{color:var(--amber);font-weight:400}
  details{border-top:1px solid var(--line);font-size:13px}
  summary{padding:12px;min-height:44px;cursor:pointer}
  ol{padding:0 12px 12px 36px}
  .slip{background:var(--card);color:var(--card-ink);font-family:var(--heading);padding:14px;border-radius:2px}
  #play{display:grid;grid-template-rows:auto minmax(0,1fr) auto auto;min-height:0;background:radial-gradient(ellipse at 50% 34%,var(--felt),var(--felt-edge) 75%)}
  .player{display:flex;align-items:center;gap:10px;width:100%;max-width:560px;min-height:54px;margin:0 auto;padding:5px 12px}
  .player.empty{color:var(--dim)}
  .mug{flex:none;width:44px;height:44px;border-radius:50%;background:rgba(0,0,0,.25) -110px -18px/264px 352px no-repeat;image-rendering:pixelated}
  .player .piece{flex:none;width:20px;height:20px}
  .player b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .player em{flex:none;font-style:normal;font-size:13px;color:var(--dim)}
  .player span:not(.piece){flex:none;margin-left:auto;font-size:13px;color:var(--dim)}
  .player.empty span{margin:0}
  .player.turn :is(b,span){color:var(--amber-hover)}
  #hold{display:grid;place-items:center;container-type:size}
  #board{--w:8;--h:8;position:relative;display:grid;width:min(100cqw - 24px,(100cqh - 16px)*var(--w)/var(--h));aspect-ratio:var(--w)/var(--h);
    grid-template-columns:repeat(var(--w),minmax(0,1fr));outline:6px solid var(--board-edge);border-radius:1px;box-shadow:0 8px 18px 4px rgba(0,0,0,.45)}
  .sq{position:relative;display:grid;place-items:center;aspect-ratio:1;padding:0;border:0;background:var(--board-light);cursor:default;touch-action:manipulation}
  .sq.dark{background:var(--board-dark)}
  .sq.can{cursor:pointer}
  .sq .piece{position:relative;z-index:1;width:88%;height:88%;overflow:visible;pointer-events:none}
  .painted{background:center/contain no-repeat}
  .pixels{image-rendering:pixelated}
  .card.painted,.die.painted,#board.painted{background-size:100% 100%}
  /* On one line, and never lower than 30% of the card: a game draws its faces below that. */
  .card.painted{container-type:inline-size}
  .card.painted>span{display:flex;align-items:center;left:4%;top:3%;padding:0 3px;border-radius:3px;background:var(--card);font-size:min(1em,34cqw)}
  .card.painted em{display:none}
  .suit{display:inline-block;width:1em;height:1em;vertical-align:-.1em}
  #board.painted .sq{background:none}
  #board.painted u{display:none}
  svg.white{fill:var(--piece-light);stroke:var(--on-piece-light)}
  svg.black{fill:var(--piece-dark);stroke:var(--on-piece-dark)}
  svg.red{fill:var(--piece-red);stroke:var(--on-piece-red)}
  svg.piece{stroke-width:1.8;stroke-linejoin:round}
  svg .cut{fill:none}
  svg.white .cut{stroke:var(--on-piece-light)}
  svg.white :is(.rim,.mark){fill:var(--on-piece-light)}
  svg.red :is(.rim,.mark){fill:var(--on-piece-red)}
  .sq::before{position:absolute;inset:0}
  .sq.was::before{content:"";background:color-mix(in srgb,var(--table-picked) 38%,transparent)}
  .sq.sel::before{content:"";background:color-mix(in srgb,var(--table-picked) 75%,transparent)}
  .sq.must::before{content:"";box-shadow:inset 0 0 0 4px var(--table-picked)}
  .sq.bad::before{content:"";background:radial-gradient(circle,var(--table-bad) 25%,color-mix(in srgb,var(--table-bad) 25%,transparent) 75%)}
  .sq.to::after{content:"";position:absolute;z-index:2;width:30%;height:30%;border-radius:50%;background:var(--table-mark);opacity:.62;pointer-events:none}
  .sq.take::after{width:92%;height:92%;background:none;border:5px solid var(--table-mark);opacity:.7}
  .sq:focus-visible{z-index:3;outline:3px solid var(--table-focus);outline-offset:-3px}
  .sq small{position:absolute;z-index:1;font-size:clamp(9px,2.4cqw,12px);line-height:1;color:var(--board-edge);pointer-events:none}
  .sq.dark small{color:color-mix(in srgb,var(--board-light) 45%,#fff)}
  .file{right:4%;bottom:4%}
  .rank{left:4%;top:5%}
  #board.four-in-a-row{--w:7;--h:6;background-color:var(--drop-board);outline-color:var(--drop-board-edge)}
  .four-in-a-row .sq{background:none}
  .four-in-a-row u{position:absolute;inset:8%;border-radius:50%;background:var(--table-mark);box-shadow:inset 0 4px 6px rgba(0,0,0,.7)}
  .four-in-a-row .sq.on{background:rgba(255,235,190,.16)}
  .four-in-a-row .to::after{width:74%;height:74%;opacity:.4;background:none;border:3px dashed var(--table-focus)}
  .four-in-a-row .sq .piece{width:84%;height:84%}
  .four-in-a-row .was::before{content:none}
  .four-in-a-row .was .piece{filter:drop-shadow(0 0 3px var(--table-picked))}
  .four-in-a-row .win::before{content:"";inset:2%;border-radius:50%;background:var(--table-picked)}
  #play #me{padding:8px 12px 12px;text-align:center}
  #play #me>p{padding:0 0 8px;min-height:30px;font-size:15px;overflow-wrap:anywhere}
  #me strong{display:block;font:400 22px/1.2 var(--heading);color:var(--amber-hover)}
  details ul{padding:0 12px 12px 28px}
  details li{padding:2px 0}
  details .slip{margin:0 12px 12px}
  .slip p{display:flex;justify-content:space-between;gap:12px;padding:3px 0;white-space:nowrap}
  .slip span{white-space:normal}
  .slip hr{border:0;border-top:1px dashed color-mix(in srgb,var(--card-ink) 50%,transparent);margin:8px 0}
  .panel{display:grid;gap:14px;max-width:560px;margin:0 auto;padding:18px 14px}
  .panel h2,.start h2{font-size:21px}
  .panel .acts{justify-content:flex-end}
  .acts button:disabled{background:var(--panel-2);border-color:var(--line-2);color:var(--dim);font-weight:400}
  .quiet{color:var(--dim);font-size:13px}
  .start{display:flex;flex-direction:column;max-width:820px;min-height:100%;margin:0 auto;padding:14px 14px 0}
  .sides{flex:1;display:grid;grid-template-columns:350px minmax(0,1fr);gap:0 22px;padding-top:10px}
  /* The house rules stay in sight next to a long list of games. */
  .start .sides>div{position:sticky;top:0;align-self:start;padding-top:4px}
  .start fieldset{margin-bottom:12px}
  fieldset{border:0;padding:0}
  legend{color:var(--amber);padding:0;margin-bottom:4px}
  label{display:flex;gap:10px;align-items:center;min-height:44px}
  label small,.opt small{display:block;color:var(--dim);font-size:13px}
  input:is([type=radio],[type=checkbox]){accent-color:var(--amber);width:18px;height:18px;flex:none}
  input:is([type=text],[type=number]){width:100%;min-height:44px;padding:8px 10px;font-size:16px;background:var(--bg);border:1px solid var(--line-2);border-radius:4px}
  .each{padding-left:28px}
  .each input{width:90px}
  #games{border-right:1px solid var(--line);padding-right:16px}
  #games>div{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 6px}
  #games h3{grid-column:1/-1;font:400 13px/1.3 var(--mono);color:var(--dim);margin:12px 0 4px}
  #games h3:first-child{margin-top:0}
  #games label{border:1px solid transparent;border-radius:4px;padding:4px 8px;min-height:50px;cursor:pointer}
  #games label:hover{background:var(--panel-2)}
  #games label:has(:checked){border-color:var(--amber);background:var(--panel-2)}
  :is(#games,.opts) label{position:relative}
  :is(#games,.opts) input{position:absolute;opacity:0;width:1px;height:1px}
  :is(#games,.opts) label:has(:focus-visible){outline:2px solid var(--amber);outline-offset:2px}
  #games svg{flex:none;width:28px;height:28px;fill:none;stroke:var(--amber);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
  #games .over{fill:var(--panel)}
  #games .full{fill:var(--amber);stroke:none}
  .opt{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:2px 12px;padding:4px 0}
  .opts{display:flex;gap:4px}
  .opts label{background:var(--bg);border:1px solid var(--line-2);border-radius:4px;padding:4px 12px;cursor:pointer;color:var(--dim)}
  .opts label:has(:checked){color:var(--amber);border-color:var(--amber)}
  .opts.decks{flex-wrap:wrap;gap:8px}
  .decks label{display:grid;justify-items:center;gap:6px;min-width:88px;padding:8px}
  .sample{display:flex}
  .sample .card{width:40px;height:56px;padding:0;font-size:14px}
  .sample .card+.card{margin-left:-14px}
  .end{position:sticky;bottom:0;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px 14px;background:var(--panel);border-top:1px solid var(--line);padding:10px 0 14px}
  .end p{flex:1 1 260px}
  .farkle #others{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);flex-wrap:nowrap}
  .farkle .seat{padding:4px 4px 8px}
  .farkle .seat.turn{background:color-mix(in srgb,var(--amber) 12%,transparent)}
  .farkle .face{width:64px;height:60px;background-size:288px 384px;background-position:-112px -14px}
  .points{color:var(--amber-hover);font:400 20px/1.2 var(--heading);min-height:24px}
  .bar{width:100%;max-width:130px;height:5px;border-radius:3px;background:rgba(0,0,0,.45);overflow:hidden}
  .bar i{display:block;height:100%;background:var(--amber)}
  #dice{flex:1;display:grid;grid-template-rows:auto auto minmax(0,1fr);justify-items:center;padding:8px 12px}
  #last{min-height:29px;margin-bottom:6px;padding:4px 12px;border-radius:4px;background:var(--amber);color:var(--on-amber);font-weight:700;text-align:center}
  #last.none{visibility:hidden}
  .farkle #pot{flex:none;display:block;min-height:56px;padding:0}
  .farkle #pot strong{display:block;min-height:31px}
  #pot.low strong{color:var(--low)}
  .rows{align-self:center;display:grid;justify-items:center;gap:12px;width:100%}
  #thrown,#aside{display:flex;justify-content:center;align-items:center;width:100%}
  #thrown{--d:min(72px,calc((100% - 34px)/6));gap:clamp(6px,1.6vw,14px);max-width:520px;min-height:100px;padding-top:14px}
  #aside{--d:36px;gap:6px;min-height:40px}
  #aside span{color:var(--dim);font-size:13px;margin-right:4px}
  .die{flex:none;width:var(--d);aspect-ratio:1;padding:0;border:1px solid var(--card-edge);border-radius:18%;
    background:linear-gradient(150deg,var(--die),var(--die-shade));box-shadow:0 3px 0 var(--die-edge),0 6px 8px rgba(0,0,0,.45);touch-action:manipulation}
  .die svg{display:block;width:100%;height:100%;fill:var(--die-ink)}
  .die.no{opacity:.45}
  button.die:hover{transform:translateY(-3px)}
  .die[aria-pressed=true]{transform:translateY(-10px);outline:4px solid var(--table-picked);outline-offset:1px}
  .die:focus-visible{outline:3px solid var(--table-focus);outline-offset:3px}
  .farkle #me .who{align-items:center;justify-content:center;gap:2px 12px;margin-bottom:0}
  .farkle #me>p:not(.who){padding:4px 0 8px;min-height:34px;font-size:15px}
  #scores{border-top:0}
  #scores>div{display:grid;gap:8px;padding:0 12px 12px}
  #scores h3{font:400 13px/1.45 var(--mono);color:var(--dim);border-top:1px solid var(--line);padding-top:7px}
  #scores h3:first-child{border:0;padding:0}
  #scores dl{display:grid;grid-template-columns:auto auto;justify-content:space-between;gap:7px 6px;margin:0}
  #scores dl.wide{grid-template-columns:minmax(0,1fr) auto}
  #scores dl>div{display:flex;align-items:center;gap:6px}
  #scores dl.wide>div{display:contents}
  #scores dt{display:flex;gap:2px}
  #scores dd{margin:0;text-align:right;color:var(--amber-hover);white-space:nowrap}
  #scores .die{--d:22px;box-shadow:0 1px 0 var(--die-edge)}
  #scores .two .die{--d:19px}
  #scores+h2{border-top:1px solid var(--line)}
  .twenty-one .deal{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:space-evenly;gap:8px;padding:10px 12px}
  .twenty-one .deal>div{width:100%;text-align:center}
  .deal>div:not(#hands),#hands>div{display:grid;justify-items:center;gap:6px}
  #hands{display:flex;justify-content:center;gap:16px}
  #hands>div{flex:1 1 0;max-width:440px;border:1px solid transparent;border-radius:6px}
  #hands>div:not(:only-child){padding:8px 6px 4px}
  #hands>.on{border-color:var(--amber);background:color-mix(in srgb,var(--amber) 12%,transparent)}
  .big{--w:56px;--g:8px;display:flex;justify-content:center;gap:var(--g);width:100%;max-width:440px}
  #hands .big{--w:68px}
  .big .card{width:min(var(--w),calc((100% - (var(--n) - 1)*var(--g))/var(--n)));height:auto;aspect-ratio:5/7;padding:0;font-size:clamp(17px,calc(var(--w)*.36),28px);touch-action:manipulation}
  .big button.card:hover{transform:translateY(-4px)}
  .big .card[aria-pressed=true]{transform:translateY(-8px);outline:4px solid var(--table-picked);outline-offset:1px}
  .sum{color:var(--dim)}
  .sum b,.twenty-one small b{color:var(--ink);font-weight:400}
  #result{color:var(--dim)}
  #result strong{display:block;font:400 26px/1.15 var(--heading);color:var(--amber-hover)}
  #result.low strong,.twenty-one small.low{color:var(--low)}
  .twenty-one small.up{color:var(--amber-hover)}
  .twenty-one .face{width:64px;height:60px;background-size:288px 384px;background-position:-112px -14px}
  .twenty-one .hand{gap:6px;min-height:46px;margin-top:2px}
  .twenty-one .hand>div{display:flex;border-radius:5px}
  .twenty-one .hand>.on{outline:2px solid var(--amber);outline-offset:1px}
  .twenty-one .seat .card{width:32px;height:46px;font-size:15px;padding:4px 0 0 3px}
  .twenty-one .seat .card+.card{margin-left:calc(var(--step) - 32px)}
  .twenty-one #me .who{align-items:center;justify-content:center;gap:2px 14px;margin-bottom:0}
  .twenty-one #me>p:not(.who){padding:4px 0 8px;min-height:34px;font-size:15px}
  #shared{display:flex;justify-content:center;gap:8px;width:min(400px,100%);margin-bottom:6px}
  #shared>*{flex:0 1 64px;width:auto;height:auto;aspect-ratio:5/7;padding:0;font-size:20px}
  #shared .gap{border:2px dashed color-mix(in srgb,var(--ink) 22%,transparent);border-radius:5px}
  .holdem #pot{padding:6px 12px;grid-template-columns:minmax(0,1fr)}
  .holdem .face{width:64px;height:60px;background-size:288px 384px;background-position:-112px -14px}
  .holdem #me .who{margin-bottom:8px}
  .holdem #mine .card{width:64px;font-size:22px}
  .liars .cup{display:flex;flex-wrap:wrap;justify-content:center;gap:4px;min-height:22px;--d:22px}
  .liars .under{width:14px;height:14px;margin:4px 0;border-radius:3px;background:var(--die-shade);border:1px solid var(--card-edge)}
  .liars .cup .die{box-shadow:0 1px 0 var(--die-edge)}
  .liars .die.yes{outline:3px solid var(--table-picked)}
  .said{min-height:21px}
  .said.last{color:var(--amber-hover)}
  .liars #dice{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px}
  .liars #thrown{--d:min(56px,calc((100% - 34px)/6));min-height:80px;margin:0 auto;padding:6px 0 10px}
  #bidding{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:12px 22px}
  .many{display:flex;align-items:center;gap:8px}
  .many button{width:44px;height:44px;border:1px solid var(--line-2);border-radius:4px;background:var(--panel-2);font-size:22px}
  .many b{min-width:44px;text-align:center;font:400 34px/1 var(--heading);color:var(--amber-hover)}
  .many button:disabled,.faces button:disabled{opacity:.4}
  .faces{display:flex;gap:4px}
  .faces .pick{--d:34px;display:grid;place-items:center;min-width:46px;min-height:46px;padding:4px;border:2px solid transparent;border-radius:6px;background:none}
  .faces .pick[aria-pressed=true]{border-color:var(--table-picked);background:color-mix(in srgb,var(--table-picked) 20%,transparent)}
  .faces .pick:focus-visible{outline:3px solid var(--table-focus);outline-offset:1px}
  .anchor .deal>#thrown{--d:64px;display:flex;min-height:78px;padding:0;gap:14px}
  .symbol{display:block;width:100%;height:100%}
  .symbol .red{fill:var(--card-red)}
  .anchor .deal>#cloth{grid-template-columns:repeat(6,minmax(0,1fr));justify-items:stretch;gap:8px;max-width:640px}
  .square{position:relative;display:grid;justify-items:center;align-content:center;gap:2px;min-height:104px;padding:8px 4px 4px;border:2px solid transparent;border-radius:6px;
    background:var(--card);color:var(--card-ink);font:inherit;touch-action:manipulation}
  .square .symbol{width:44px;height:44px;fill:var(--card-ink)}
  .square b{font-weight:400;text-transform:capitalize}
  .square small{min-height:18px;font-size:13px}
  .square .own{position:absolute;right:6px;top:6px;min-width:28px;padding:3px 6px;border-radius:14px;background:var(--amber);color:var(--on-amber);font-weight:700;text-align:center}
  .square.hit{outline:4px solid var(--table-picked);outline-offset:1px}
  button.square:hover:enabled{transform:translateY(-3px)}
  button.square:focus-visible{outline:3px solid var(--table-focus);outline-offset:3px}
  button.square:disabled{color:var(--card-ink);background:var(--card)}
  .roulette .deal{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-content:space-evenly;justify-items:center;gap:14px}
  .roulette .deal>#result{width:auto;align-self:center}
  .roulette .deal>#wheel{width:clamp(130px,21vh,230px);display:block}
  #wheel svg{display:block;width:100%;height:auto}
  #wheel .rim{fill:var(--table-wood)}
  #wheel path.red{fill:var(--wheel-red)}
  #wheel path.black{fill:var(--wheel-black)}
  #wheel path.green{fill:var(--wheel-green)}
  #wheel path{stroke:var(--table-trim);stroke-width:.7}
  #wheel text{fill:var(--on-wheel);font:700 9.5px var(--mono);text-anchor:middle}
  #wheel .hub{fill:color-mix(in srgb,var(--table-wood) 80%,var(--table-trim));stroke:var(--table-trim)}
  #wheel .arms{stroke:var(--table-trim);stroke-width:5;stroke-linecap:round}
  #wheel .ball{fill:#fff;stroke:#000;stroke-width:1.5}
  #wheel .turns{transform:rotate(var(--turn));transform-origin:100px 100px}
  .roulette .deal>#cloth{display:grid;grid-template-columns:repeat(14,minmax(0,1fr));grid-template-rows:repeat(6,21px) repeat(2,44px);justify-items:stretch;gap:3px;grid-column:1/-1;max-width:820px}
  .roulette #me{position:sticky;bottom:0;z-index:3;background:var(--felt-edge)}
  .spot{grid-area:var(--wide);position:relative;display:grid;place-items:center;padding:0;border:0;border-radius:4px;background:color-mix(in srgb,#000 38%,transparent);color:var(--on-wheel);font:inherit;touch-action:manipulation}
  .spot b{font:700 16px/1 var(--mono)}
  .spot.group b{font-size:14px}
  .spot.red{background:var(--wheel-red)}
  .spot.black{background:var(--wheel-black)}
  .spot.green{background:var(--wheel-green)}
  button.spot:disabled{opacity:1;color:var(--on-wheel)}
  button.spot:hover:enabled{outline:2px solid var(--on-wheel)}
  button.spot:focus-visible{outline:3px solid var(--table-focus);outline-offset:1px;z-index:2}
  .spot.hit{outline:4px solid var(--table-picked);z-index:1}
  .spot span{position:absolute;min-width:20px;padding:2px 4px;border-radius:10px;font:700 12px/1.3 var(--mono);text-align:center}
  .spot .own{right:-3px;top:-4px;z-index:1;background:var(--amber);color:var(--on-amber)}
  .spot .theirs{left:-3px;bottom:-4px;z-index:1;background:var(--card);color:var(--card-ink)}
  .slots .deal{gap:14px}
  .reels{display:flex;justify-content:center;gap:4px}
  .reel{flex:0 0 26px;height:26px;overflow:hidden;border-radius:3px;background:var(--card)}
  .slots .deal>#reels{display:flex;width:auto;gap:10px;padding:16px;border-radius:12px;background:var(--table-wood);box-shadow:inset 0 0 0 3px var(--table-trim),0 8px 18px rgba(0,0,0,.45)}
  .slots .deal .reel{flex:0 0 clamp(60px,min(24vw,24vh),110px);height:clamp(60px,min(24vw,24vh),110px);border-radius:6px;box-shadow:inset 0 6px 10px rgba(0,0,0,.35)}
  .strip{display:flex;flex-direction:column;height:100%}
  .strip>.symbol{flex:0 0 100%;width:100%;height:100%;padding:8%}
  .strip>.symbol:not(:last-child){margin-bottom:0}
  .deal .strip{transform:translateY(calc(-100%*6))}
  .symbol .gold{fill:#b87a08}
  .symbol .green{fill:#2c7a3f}
  .symbol .blue{fill:#2f5f9e}
  .symbol .dark{fill:#4a2f10}
  .symbol .line{fill:none;stroke:#2c5a30;stroke-width:3;stroke-linecap:round}
  #pays dl{display:grid;grid-template-columns:auto 1fr;align-items:center;gap:4px 14px;margin:0;padding:0 12px 12px}
  #pays dt{display:flex;gap:3px}
  #pays .symbol{width:28px;height:28px;padding:2px;border-radius:3px;background:var(--card)}
  #pays dd{margin:0;color:var(--amber-hover)}
  .raffle .deal{flex:1;display:flex;flex-direction:column;align-items:center;gap:16px;padding:22px 12px;text-align:center}
  .raffle #result strong{overflow-wrap:anywhere}
  #winners,#tickets{display:flex;flex-wrap:wrap;justify-content:center;gap:8px}
  .ticket{position:relative;display:grid;gap:2px;justify-items:center;padding:7px 18px;background:var(--card);color:var(--card-ink);font-family:var(--heading);
    -webkit-mask:radial-gradient(circle 6px at 0 50%,#0000 98%,#000) left/51% 100% no-repeat,radial-gradient(circle 6px at 100% 50%,#0000 98%,#000) right/51% 100% no-repeat;
    mask:radial-gradient(circle 6px at 0 50%,#0000 98%,#000) left/51% 100% no-repeat,radial-gradient(circle 6px at 100% 50%,#0000 98%,#000) right/51% 100% no-repeat}
  .ticket b{font-weight:400}
  #winners .ticket{padding:14px 34px;font-size:20px;overflow-wrap:anywhere}
  #winners small{font-size:14px}
  #tickets{max-height:96px;overflow-y:auto;padding-bottom:4px}
  #holders{width:100%;max-width:420px;margin:0;padding:0;list-style:none;text-align:left}
  #holders li{display:flex;justify-content:space-between;gap:12px;padding:7px 4px;border-bottom:1px solid color-mix(in srgb,var(--ink) 16%,transparent)}
  #holders b{font-weight:400;overflow-wrap:anywhere}
  #holders span{flex:none}
  #holders .own-row{color:var(--amber-hover)}
  #board.mancala{--w:16;--h:6;grid-template-columns:repeat(8,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr));gap:1.4%;padding:1.6%;background-color:var(--board-light)}
  .mancala>*{position:relative;display:grid;grid-template-rows:minmax(0,1fr) auto;justify-items:center;gap:3px;min-width:0;min-height:0;padding:0;border:0;background:none;color:#2b1a12;font:inherit}
  .mancala>.far:not(.store){grid-template-rows:auto minmax(0,1fr)}
  .mancala>.far:not(.store) .count{order:-1}
  .mancala>.store{grid-row:span 2}
  .hollow{position:relative;width:100%;height:100%;border-radius:40%/36%;background:var(--board-dark);box-shadow:inset 0 5px 9px rgba(0,0,0,.5)}
  .store .hollow{border-radius:36%/16%}
  .painted .hollow{background:none;box-shadow:none}
  .count{font:700 clamp(14px,3.4cqw,20px)/1.15 var(--heading)}
  .painted .count{padding:0 6px;border-radius:4px;background:var(--card);color:var(--card-ink)}
  .stone{position:absolute;width:28%;aspect-ratio:1;margin:-14% 0 0 -14%;border-radius:50%;background:radial-gradient(circle at 35% 30%,#f4e6c6,#c9a86a 75%);box-shadow:0 1px 2px rgba(0,0,0,.6)}
  .stone.tint-1{background:radial-gradient(circle at 35% 30%,#d9e4df,#7fa099 75%)}
  .stone.tint-2{background:radial-gradient(circle at 35% 30%,#f0c9b4,#b8694a 75%)}
  .stone.painted{background:center/contain no-repeat;box-shadow:none}
  .mancala button{cursor:pointer;touch-action:manipulation}
  .mancala button .hollow{outline:3px solid var(--table-picked);outline-offset:-1px}
  .mancala button:hover .hollow{filter:brightness(1.18)}
  .mancala button:focus-visible{outline:none}
  .mancala button:focus-visible .hollow{outline:4px solid var(--table-focus)}
  .mancala .was .count{padding:0 6px;border-radius:4px;background:var(--felt-edge);color:var(--ink)}
  .mancala .to .hollow{outline:4px dashed var(--table-focus);outline-offset:-2px}
  .tarot #others{gap:8px 24px}
  .tarot .seat{flex:0 1 200px;grid-template-columns:44px minmax(0,1fr);justify-items:start;text-align:left;gap:0 10px}
  .tarot .seat b{white-space:normal;overflow-wrap:anywhere}
  .tarot #me{position:sticky;bottom:0;z-index:2;background:color-mix(in srgb,var(--felt-edge) 60%,var(--table-shade))}
  .tarot .face{grid-row:span 2;width:44px;height:44px;border-radius:50%;background-color:rgba(0,0,0,.25);background-size:264px 352px;background-position:-110px -18px}
  #reading{flex:1;display:flex;align-items:center;justify-content:center;gap:20px;padding:12px}
  #cards{flex:1 1 0;display:grid;justify-items:center;gap:14px;min-width:0;text-align:center}
  .tarot-card{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8%;width:100%;aspect-ratio:7/12;padding:6%;overflow:hidden;
    border-radius:5px;background:var(--card);color:var(--card-ink);box-shadow:0 2px 6px rgba(0,0,0,.5)}
  .tarot-card.down{background:repeating-linear-gradient(45deg,var(--tarot-back) 0 4px,color-mix(in srgb,var(--tarot-back) 87%,#000) 4px 8px);box-shadow:inset 0 0 0 3px var(--card-back-edge),0 2px 6px rgba(0,0,0,.5)}
  .tarot-card.painted{background:center/100% 100% no-repeat;box-shadow:0 2px 6px rgba(0,0,0,.5)}
  .tarot-card.reversed{transform:rotate(180deg)}
  .tarot-card b,.tarot-card i{max-width:100%;font:400 13px/1.15 var(--heading);overflow-wrap:anywhere}
  #deck{position:relative;width:96px;margin-right:12px}
  #deck span:not(:first-child){position:absolute;left:6px;top:-4px}
  #deck span:last-child{left:12px;top:-8px}
  #spreads{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;max-width:520px}
  #spreads button{min-height:44px;padding:8px 14px;background:var(--panel-2);border:1px solid var(--line-2);border-radius:4px}
  #spreads button[aria-pressed=true]{border-color:var(--amber);color:var(--amber);background:var(--bg)}
  #cards{container-type:inline-size}
  #spread,#later{--fits:calc(100cqw/max(4,var(--across,1)) - 8px);--card-w:clamp(min(64px,var(--fits)),((100dvh - 300px)/var(--down,1) - 44px)*7/12,min(120px,var(--fits)))}
  #spread{--row:calc(var(--card-w)*12/7 + 44px);--col:min(var(--card-w) + 28px,100cqw/var(--across));position:relative;width:calc(var(--across)*var(--col));height:calc(var(--down)*var(--row))}
  #spread .place{position:absolute;left:calc(var(--x)*var(--col));top:calc(var(--y)*var(--row));width:var(--col)}
  #spread .tarot-card{width:var(--card-w);margin:0 auto}
  #spread .across .tarot-card{transform:rotate(90deg)}
  #spread .across{pointer-events:none}
  #spread .across .tarot-card{pointer-events:auto}
  #spread .across .reversed{transform:rotate(270deg)}
  #cards .place .tarot-card :is(b,i){font-size:clamp(10px,calc(var(--card-w)*.15),17px)}
  .place{display:block;width:var(--card-w);padding:0;border:0;background:none;color:var(--ink);font:inherit;text-align:center;touch-action:manipulation}
  .place small{display:block;height:36px;padding-top:4px;font-size:13px;line-height:16px;overflow:hidden}
  button.place{cursor:pointer}
  button.place:hover .tarot-card{filter:brightness(1.12)}
  .place:focus-visible{outline:none}
  .place:focus-visible .tarot-card{outline:3px solid var(--table-focus);outline-offset:2px}
  .place.open .tarot-card{outline:3px solid var(--table-picked);outline-offset:1px}
  #later{display:flex;flex-wrap:wrap;justify-content:center;gap:10px;width:100%}
  #large{position:sticky;top:12px;align-self:flex-start;flex:0 1 300px;display:grid;justify-items:center;gap:12px;text-align:center}
  #large .tarot-card{width:clamp(130px,(100dvh - 420px)*7/12,230px)}
  #large .tarot-card b,#large .tarot-card i{font-size:26px}
  #large>div{width:100%}
  #large :is(small,strong){display:block}
  #large{scroll-margin:12px}
  #large .hint{padding:6px 0 0;font-size:17px;color:var(--ink)}
  #large small{color:var(--dim);font-size:13px}
  #large .acts{margin-top:10px}
  #stack p{padding:0 12px 8px}
  #stack .row{padding:2px 12px 6px}
  #stack .row label{flex-wrap:wrap;gap:2px 8px}
  #stack .row span{flex:1 1 100%}
  #stack select{width:100%;min-height:44px;padding:8px;font-size:16px;color:var(--ink);background:var(--bg);border:1px solid var(--line-2);border-radius:4px}
  #stack .acts{padding:4px 12px 12px}
  #worth dl{display:grid;grid-template-columns:auto 1fr;gap:4px 14px;margin:0;padding:0 12px 12px}
  #worth dt{color:var(--amber-hover)}
  #worth dd{margin:0}
  .werewolf #pot{flex:none;display:flex;flex-wrap:wrap;justify-content:center;align-items:baseline;gap:2px 14px;min-height:52px}
  .werewolf #pot span{font-variant-numeric:tabular-nums}
  .werewolf #others{flex:1;display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));align-content:start;gap:6px;padding:0 10px 12px}
  .werewolf .seat{padding:4px 4px 6px;background:color-mix(in srgb,var(--table-shade) 20%,transparent);color:inherit;font:inherit}
  .werewolf button.seat{border-color:var(--line-2);cursor:pointer;touch-action:manipulation}
  .werewolf button.seat:hover{border-color:var(--amber)}
  .werewolf .seat[aria-pressed=true]{border-color:var(--amber);background:color-mix(in srgb,var(--amber) 22%,transparent);outline:2px solid var(--amber)}
  .werewolf .seat.partner{border-style:dashed;border-color:var(--amber)}
  .werewolf .face{width:64px;height:56px;background-size:240px 320px;background-position:-88px -10px}
  .werewolf .seat b{white-space:normal;line-height:1.25}
  .werewolf .seat i{font-style:normal;font-size:12px;line-height:1.2;color:var(--amber)}
  .werewolf .seat.speaks{box-shadow:inset 0 0 0 2px var(--amber-hover)}
  .werewolf .out{opacity:1;color:var(--dim)}
  .werewolf .out .face{filter:grayscale(1);opacity:.6}
  .werewolf #news{flex-basis:100%;text-align:center;font-size:16px;padding:2px 12px 10px}
  #felt.night{background:radial-gradient(ellipse at 50% 20%,var(--night),var(--night-edge) 80%)}
  .card-of-mine{display:flex;align-items:center;gap:12px;max-width:560px;margin:0 auto}
  .card-of-mine :is(b,span){display:block}
  .card-of-mine b{color:var(--amber-hover);font-weight:400;font-family:var(--heading);font-size:18px}
  .role{flex:none;width:50px;height:70px}
  .role.plain{display:grid!important;place-items:center;border:1px solid var(--card-edge);border-radius:5px;background:var(--card)}
  .role svg{width:34px;height:34px;fill:var(--card-ink)}
  .role .cut{fill:var(--card)}
  .werewolf:is(.day,.vote):has(#talk) #others{flex:1 0 auto;grid-template-columns:repeat(auto-fill,minmax(92px,1fr))}
  #talk{flex:none;height:clamp(110px,25dvh,240px);overflow-y:auto;margin:0 10px 10px;padding:8px 12px;border-radius:6px;background:color-mix(in srgb,var(--table-shade) 30%,transparent);font-size:15px;overflow-wrap:anywhere}
  #talk p{margin:3px 0}
  #talk em{color:var(--amber-hover);font-style:normal}
  #talk b{color:var(--amber);font-weight:400}
  .vote #talk{height:min(18dvh,120px)}
  .day:has(#talk) .card-of-mine :is(.role,span:last-child){display:none!important}
  #sayings{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:6px;max-width:680px;margin:0 auto 10px}
  #sayings button{min-height:44px;padding:6px 8px;background:var(--panel-2);border:1px solid var(--line-2);border-radius:4px}
  #sayings button:hover{border-color:var(--amber)}
  #secret{max-width:560px;margin:10px auto 0}
  #secret form{display:flex;gap:8px;margin:6px 0}
  #secret form button{min-height:44px;padding:8px 16px;background:var(--panel-2);border:1px solid var(--line-2);border-radius:4px}
  #secret b{color:var(--amber);font-weight:400}
  #secret small{color:var(--dim)}
  :root{--felt:${cloth(colors.felt!)};--felt-edge:${cloth(colors.feltEdge!)};--night:${cloth(colors.night!)};--night-edge:${cloth(colors.nightEdge!)};
    --table-shade:${cloth(colors.tableShade!)};--felt-usual:var(--felt)}
  i[data-felt=plain]{--felt:var(--felt-usual)}
  body[data-felt=red],[data-felt=red]{--felt:${cloth("#682a25")};--felt-edge:${cloth("#3f1714")}}
  body[data-felt=blue],[data-felt=blue]{--felt:${cloth("#243e58")};--felt-edge:${cloth("#152636")}}
  body[data-felt=brown],[data-felt=brown]{--felt:${cloth("#4f3620")};--felt-edge:${cloth("#302010")}}
  body[data-felt=black],[data-felt=black]{--felt:${cloth("#33302f")};--felt-edge:${cloth("#171515")}}
  .top .acts{min-height:0}
  .words{font:400 17px/1.4 var(--heading);padding-top:4px;overflow-wrap:anywhere}
  .due{padding:8px 12px;margin-top:10px;border:1px solid var(--amber);border-radius:4px;background:var(--panel-2)}
  .due.acts{justify-content:space-between;align-items:center}
  .due p{flex:1 1 240px}
  #watching{padding:0 12px 6px}
  #to-tournaments:is(aside *){margin:8px 12px 12px;min-height:44px;background:var(--panel-2);border:1px solid var(--line-2);border-radius:4px}
  .field{display:grid;gap:2px;margin-bottom:12px}
  .field label{min-height:0;color:var(--amber)}
  .field small{color:var(--dim);font-size:13px}
  select{width:100%;min-height:44px;padding:8px 10px;font-size:16px;background:var(--bg);border:1px solid var(--line-2);border-radius:4px}
  .house .sides{grid-template-columns:repeat(2,minmax(0,1fr))}
  .house .games{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 10px}
  .house h3{grid-column:1/-1;font:400 13px/1.3 var(--mono);color:var(--dim);margin:8px 0 0}
  .house .opts{flex-wrap:wrap}
  .house .opts i{width:18px;height:18px;border-radius:50%;border:1px solid var(--dim);background:var(--felt)}
  .cups{max-width:900px;margin:0 auto;padding:14px;display:grid;gap:12px}
  .top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
  .cups>.note:empty{display:none}
  .cup{display:grid;gap:8px;padding:12px;border:1px solid var(--line);border-radius:4px;background:var(--bg)}
  .cup h3{font:400 19px/1.2 var(--heading);overflow-wrap:anywhere}
  .cup .names{overflow-wrap:anywhere}
  .cup>.acts{justify-content:flex-end}
  .cup.making{justify-self:center;width:100%;max-width:520px}
  .winner{color:var(--amber-hover);font:400 20px/1.2 var(--heading)}
  .cup .rounds{display:flex;gap:18px;overflow-x:auto;padding:2px 2px 8px}
  .cup .rounds section{flex:1 0 230px;max-width:330px;display:flex;flex-direction:column;gap:6px}
  .cup .rounds section>div{flex:1;display:flex;flex-direction:column;justify-content:space-around;gap:10px}
  .cup .rounds h4{font:400 13px/1.3 var(--mono);color:var(--amber)}
  .match{border:1px solid var(--line-2);border-radius:4px;background:var(--panel);padding:6px 10px}
  .match.mine{border-color:var(--amber)}
  .match ul{list-style:none;padding:0}
  .match li{display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px;min-height:28px}
  .match li span{flex:1 1 90px;overflow-wrap:anywhere}
  .match small{color:var(--dim);font-size:13px}
  .match small.on,.match .won :is(span,small){color:var(--amber-hover)}
  .match .lost span{color:var(--dim)}
  .match button{min-height:44px;margin:2px 0;padding:4px 10px;background:none;border:1px solid var(--line-2);border-radius:4px;font-size:13px}
  .match button:hover{border-color:var(--amber)}
  :is(.match,.cup) button[data-sure]{border-color:var(--low);color:var(--low)}
  @media(max-width:760px),(max-height:560px){
    #stakes.seated .house{display:none}
    #play{display:block}
    #hold{container-type:inline-size;padding:10px 0}
    #board{width:min(100cqw - 20px,(100dvh - 24px)*var(--w)/var(--h))}
    #play #me>p{min-height:46px;display:grid;align-content:center}
  }
  @media(max-width:760px){
    #stakes{order:1;flex-basis:100%}
    #leave{margin-left:auto}
    #table{display:block;height:auto}
    #felt{overflow:visible}
    #others{gap:4px;padding:8px 6px 0}
    .seat{flex:0 1 calc(50% - 4px)}
    .seat:nth-last-child(3):first-child,.seat:nth-last-child(3):first-child~.seat{flex-basis:calc(33% - 4px)}
    .face{width:96px;height:68px;background-position:-96px 0;background-size:288px 384px}
    .seat .card{width:30px;height:44px;font-size:14px;padding:5px 0 0 3px}
    .hand{min-height:46px}
    aside{border:0;border-top:1px solid var(--line)}
    #log{max-height:190px}
    .farkle #others{gap:2px;padding:6px 4px 0}
    .farkle .seat{padding:2px 2px 6px}
    .farkle .face{width:56px;height:46px;background-size:240px 320px;background-position:-92px -12px}
    .werewolf #others{grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;padding:0 6px 8px}
    .werewolf .face{width:52px;height:44px;background-size:192px 256px;background-position:-70px -8px}
    .werewolf:is(.day,.vote):has(#talk) #others{grid-template-columns:repeat(4,minmax(0,1fr))}
    .werewolf:is(.day,.vote):has(#talk) .face{width:40px;height:34px;background-size:144px 192px;background-position:-52px -6px}
    #talk{height:22dvh;margin:0 6px 8px}
    #me:has(#sayings) .card-of-mine{display:none}
    #sayings{margin-bottom:0;grid-template-columns:repeat(2,minmax(0,1fr))}
    .werewolf #me{position:sticky;bottom:0;background:var(--table-shade)}
    .points{font-size:18px}
    .tarot #others{gap:4px}
    .tarot .seat{flex:0 1 calc(50% - 4px)}
    .tarot .face{width:44px;height:44px;background-size:264px 352px;background-position:-110px -18px}
    #reading{align-items:flex-start}
    #large .tarot-card{width:clamp(130px,(100dvh - 520px)*7/12,230px)}
    #dice{padding:8px}
    #last.none{display:none}
    #thrown{min-height:84px;padding-inline:4px}
    :is(.farkle,.twenty-one) #me>p:not(.who){min-height:52px;display:grid;align-content:center}
    .twenty-one .face{width:56px;height:46px;background-size:240px 320px;background-position:-92px -12px}
    .twenty-one #others:has(.seat:nth-child(4)) .face{display:none}
    .twenty-one .deal{min-height:250px;padding:10px 8px}
    #hands .big{--w:64px}
    .anchor .deal>#cloth{grid-template-columns:repeat(3,minmax(0,1fr));max-width:440px}
    .roulette .deal>#wheel{width:150px}
    .roulette .deal>#cloth{max-width:440px;grid-template-columns:1.3fr 1.3fr repeat(6,minmax(0,.7fr));grid-template-rows:repeat(14,44px)}
    .spot{grid-area:var(--tall)}
    .liars .cup{--d:17px;gap:4px 3px}
    .holdem .face{width:56px;height:46px;background-size:240px 320px;background-position:-92px -12px}
    .holdem #others:has(.seat:nth-child(4)) .face{display:none}
    .holdem #others{padding:4px 6px 0}
    .holdem .seat .card{width:24px;height:34px;font-size:12px;padding:3px 0 0 2px}
    .holdem .hand{min-height:34px}
    #shared{gap:6px;margin-bottom:2px}
    #shared>*{flex-basis:50px}
    .holdem #pot{padding:4px 8px}
    .holdem #pot strong{font-size:18px}
    .holdem #me{padding:6px 8px 8px}
    .holdem #me .who{margin-bottom:4px}
    .holdem #mine .card{width:48px;height:67px;font-size:18px}
    .holdem .acts button{padding:8px 12px;font-size:13px}
    .liars #dice{gap:12px;min-height:180px}
    .big{--w:52px}
  }
  @media(max-width:1000px){
    .has-large #cards{display:none}
    #large{flex-basis:420px}
  }
  @media(max-width:640px),(max-height:480px){
    .twenty-one .acts{gap:6px}
    .twenty-one .acts button{padding:8px 12px;font-size:13px}
  }
  @media(max-width:640px){
    .sides,.house .sides{display:block}
    .start .sides>div{position:static}
    .cup .rounds{flex-direction:column-reverse}
    .cup .rounds section{flex:none;max-width:none}
    #games{border:0;padding:0;margin-bottom:14px}
    #games label{gap:7px;padding:4px 6px;font-size:13px}
    #games svg{width:24px;height:24px}
  }
  /* A narrow phone: a long name of a game would push "Leave" to a line of its own. */
  @media(max-width:480px){
    #title{flex-basis:100%}
    #stakes{flex-basis:0}
    #leave{order:1}
  }
  @media(max-width:760px) and (max-height:720px){
    :is(.holdem,.anchor) .face{display:none}
    .anchor .deal{gap:6px;padding-block:6px}
    .anchor .square{min-height:74px;padding:3px 4px 1px;gap:0}
    .anchor .square .symbol{width:28px;height:28px}
    .anchor #me{padding-block:6px 8px}
    .anchor .deal>#thrown{--d:52px;min-height:62px}
  }
  /* A phone while somebody picks what to say: everybody's name stays in sight. */
  @media(max-width:760px) and (max-height:780px){
    .werewolf:has(#sayings) .face{display:none}
    .werewolf:has(#sayings) #talk{height:17dvh}
    .vote:has(#talk) .card-of-mine :is(.role,span:last-child){display:none!important}
  }
  @media(max-height:840px){.roulette .face{display:none}}
  /* A low laptop screen: a whole cloth, or a card with its buttons, shows without scrolling. */
  @media(max-height:700px) and (min-width:761px){
    .face{width:80px;height:57px;background-position:-80px 0;background-size:240px 320px}
    #large .tarot-card{width:108px}
    #talk{height:118px}
    .roulette .deal>#wheel{width:92px}
    .roulette .deal>#cloth{grid-template-rows:repeat(6,21px) repeat(2,36px)}
    .roulette #me>p:not(.who){min-height:22px;padding:2px 0}
  }
  @media(max-height:480px){
    .roulette #me{position:static}
    .farkle :is(.face,.bar),#last.none,#aside:empty{display:none}
    .farkle #pot strong{display:inline;margin-right:8px}
    #aside{--d:26px;min-height:28px}
    .farkle .rows{gap:4px}
    #dice{padding:4px 8px}
    .farkle #pot,.farkle #me>p:not(.who){min-height:0}
    #thrown{--d:min(56px,calc((100% - 34px)/6));min-height:74px}
    .twenty-one .face{display:none}
    .twenty-one #others{flex-wrap:nowrap;gap:4px;padding-top:4px}
    .twenty-one .deal{flex-direction:row;min-height:104px;padding:6px 8px;gap:18px}
    .twenty-one .deal>#result{flex:0 1 auto;width:auto}
    #result strong{font-size:20px;white-space:nowrap}
    .big,#hands .big{--w:50px;--g:4px}
    .twenty-one #me>p:not(.who){min-height:0}
  }
  @media(prefers-reduced-motion:no-preference){
    .card,.die{transition:transform .12s}
    .spins #wheel .turns{animation:wheel 2.6s cubic-bezier(.12,.6,.2,1) var(--gone) both}
    .roulette.spins :is(#result strong,.seat small,.seat .chips,.who .chips,.ball),.slots.spins :is(#result,.who .chips){animation:appear .2s calc(var(--late) + var(--gone)) both}
    #table:has(.roulette.spins){--late:2.5s}
    #table:has(.slots.spins){--late:1.3s}
    #log .late{animation:appear .2s calc(var(--late) + var(--gone)) both}
    .roulette.spins .hit{animation:mark .2s calc(var(--late) + var(--gone)) both}
    .slots.spins .deal .strip{animation:reel .7s cubic-bezier(.2,.5,.3,1.06) var(--gone) both}
    .slots.spins .deal .reel:nth-child(2) .strip{animation-duration:1s}
    .slots.spins .deal .reel:nth-child(3) .strip{animation-duration:1.3s}
    .new-tickets .ticket{animation:slide .4s ease-out backwards}
    .new-tickets .ticket:nth-child(2){animation-delay:.5s}
    .new-tickets .ticket:nth-child(3){animation-delay:1s}
    .new{animation:slide .28s ease-out backwards}
    .place.new{animation:none}
    .place.new .down{animation:slide .3s ease-out backwards}
    .place.new .up,#large>.new{animation:turn .35s ease-out backwards}
    .fresh .die{animation:tumble .42s cubic-bezier(.2,.7,.3,1) backwards}
    .fresh .die:nth-child(2n){animation-delay:.05s}
    .fresh .die:nth-child(3n){animation-delay:.09s}
  }
  @keyframes wheel{from{transform:rotate(calc(var(--turn) + 1440deg))}}
  @keyframes appear{from{opacity:0}}
  @keyframes mark{from{outline-color:transparent}}
  @keyframes reel{from{transform:none}}
  @keyframes slide{from{transform:translate(60px,-60px) rotate(12deg);opacity:0}}
  @keyframes turn{from{scale:0 1}}
  @keyframes tumble{from{transform:translate(-40px,-70px) rotate(-260deg);opacity:0}60%{opacity:1}}
`;
