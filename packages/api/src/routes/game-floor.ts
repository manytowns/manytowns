/**
 * What happens on the floor of a game, inside the world: calling for a Guide, and the
 * plot cards staff leave in a room for players to read.
 *
 * Like the rest of /chat, each path is listed in the forward-auth skip_path_regex,
 * and every data route takes only the room token. The token carries the room the
 * server saw the player enter, so a card is read only from the room it lies in.
 */
import { readFileSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@manytowns/db";
import type { CardsView } from "../chat/rp-cards.ts";
import { LINE_ICON_CSS } from "../chat/rp-icons.ts";
import type { ApiConfig } from "../config.ts";
import type { GameParts, Session } from "../game/game.ts";
import { Refusal, type GuideAct } from "../game/town.ts";
import type { GameFeedbacks } from "../game-feedback.ts";
import { GuideError, type GuideCalls } from "../guide-calls.ts";
import type { Papers } from "../papers.ts";
import { CardError, type PlotCards } from "../plot-cards.ts";
import { roomNameByPath } from "../registry/db-registry.ts";
import { esc } from "./_layout.ts";
import { aboutUrl } from "./about.ts";
import { gameScreenHtml } from "./game-screen.ts";
import { fetchRoomRender, resolveRoomTilesetImage } from "./manager/buildings-studio-data.ts";

type Body = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
export const runsGames = ({ player }: Pick<Session, "player">) => player.isStaff || player.isGm;

/** What every room's script is told each half minute, beside the news of the event. */
export function floorNow({
  cards,
  papers,
  guide,
  feedback,
  game,
}: {
  cards: PlotCards;
  papers: Pick<Papers, "now">;
  guide: GuideCalls;
  feedback: GameFeedbacks;
  game: Pick<GameParts, "floor" | "openSite">;
}) {
  type Calls = Awaited<ReturnType<GuideCalls["now"]>>;
  /** What a Guide should hear of at once; an id is told of once. */
  async function staffNews(calls: Calls, session: Session) {
    const { waiting = 0, newest = null } = (calls ?? {}) as { waiting?: number; newest?: string };
    const theirs = await game.floor?.staffNews?.(session);
    return {
      ...theirs?.more,
      waiting: waiting + (theirs?.waiting ?? 0),
      news: [
        ...(theirs?.news ?? []),
        // The number on Help says enough, except to a visitor who is new to all of this.
        ...(game.openSite && newest
          ? [{ id: newest, says: "Somebody is calling for a Guide." }]
          : []),
      ],
    };
  }

  return async (session: Session) => {
    // First: what the game settles here can end a call.
    const theirs = await game.floor?.now(session);
    const isStaff = runsGames(session);
    const [calls, asks, written, lying] = await Promise.all([
      guide.now(session.player, session.roomUrl),
      feedback.waitsFor(session.player),
      papers.now(session),
      cards.inRoom(session.player.id, session.roomId, isStaff),
    ]);
    const staff = isStaff ? await staffNews(calls, session) : {};
    return {
      ...theirs,
      cards: lying,
      papers: written,
      guide: calls || isStaff ? { ...calls, ...staff } : null,
      // The game they played whose form they haven't filled in.
      ...(asks ? { asks } : {}),
    };
  };
}

export function registerGameFloorRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  deps: {
    resolveSession: (request: FastifyRequest) => Promise<Session | null>;
    cards: PlotCards;
    guide: GuideCalls;
    game: Pick<GameParts, "guide">;
  },
): void {
  const { cards, guide, game } = deps;
  const png = (name: string) => readFileSync(new URL(`../assets/floor/${name}`, import.meta.url));
  const files = {
    "/chat/guide/hand.png": png("hand.png"),
    "/chat/guide/hand-dot.png": png("hand-dot.png"),
    "/chat/cards/card.png": png("card.png"),
  };
  const pages = {
    "/chat/guide": gameScreenHtml(config.playUrl, {
      title: "Call a Guide",
      module: game.guide?.browserModule ?? "rp-help",
      css: FLOOR_CSS,
      body: floorBody("guide", config.hasAboutPage ? aboutUrl(config) : undefined),
    }),
    "/chat/cards": gameScreenHtml(config.playUrl, {
      title: "Plot cards",
      module: "rp-cards",
      css: FLOOR_CSS,
      body: floorBody("cards"),
    }),
  };
  for (const [path, page] of Object.entries(pages)) {
    app.get(path, async (_request, reply) =>
      reply.type("text/html").header("cache-control", "no-store").send(page),
    );
  }
  for (const [path, file] of Object.entries(files)) {
    app.get(path, async (_request, reply) =>
      reply.type("image/png").header("cache-control", "public, max-age=3600").send(file),
    );
  }

  /** The signed-in session, or null once the refusal has been sent. */
  async function signedIn(
    request: FastifyRequest,
    reply: FastifyReply,
    staffOnly = false,
  ): Promise<Session | null> {
    reply.header("cache-control", "private, no-store");
    const session = await deps.resolveSession(request);
    if (!session) {
      await reply.code(401).send({ error: "unauthenticated" });
      return null;
    }
    if (staffOnly && !runsGames(session)) {
      await reply.code(403).send({ error: "staff_only" });
      return null;
    }
    return session;
  }

  // ── Call a Guide ──────────────────────────────────────────────────────────

  /** The Guide screen: the reader's call, for staff everybody's, and what the game adds. */
  const guideView = async (session: Session) => ({
    // First: what the game settles here can end a call.
    ...(await game.guide?.view?.(session)),
    ...(await guide.view(session.player)),
  });

  app.get("/chat/guide.json", async (request, reply) => {
    const session = await signedIn(request, reply);
    return session ? reply.send(await guideView(session)) : reply;
  });

  const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
  const callOf = ({ call }: Body): string => {
    if (!isId(call)) throw new GuideError("That didn't go through.");
    return call;
  };
  /** What a player does about their own call. */
  const own: Record<string, GuideAct> = {
    ...game.guide?.acts,
    call: (asked, { player, roomUrl }) => guide.call(player.id, asked.why, roomUrl),
    note: (asked, { player }) => guide.addNote(player.id, asked.text),
    never: (_asked, { player }) => guide.takeBack(player.id),
  };
  /** What only staff do. */
  const staffs: Record<string, GuideAct> = {
    ...game.guide?.staffActs,
    take: (asked, { player }) => guide.take(callOf(asked), player.id),
    done: (asked, { player }) => guide.done(callOf(asked), player.id),
  };

  app.post<{ Body: Body | null }>("/chat/guide", async (request, reply) => {
    const session = await signedIn(request, reply);
    if (!session) return reply;
    const asked = request.body ?? {};
    const name = typeof asked.do === "string" ? asked.do : "";
    let extra: object | void;
    try {
      const act = [own, ...(runsGames(session) ? [staffs] : [])].find((acts) =>
        Object.hasOwn(acts, name),
      )?.[name];
      if (!act) throw new GuideError("That didn't go through.");
      extra = await act(asked, session);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return reply.code(400).send({ message: error.message });
    }
    const id = [asked.id, asked.call].find(isId);
    request.log.info({ playerId: session.player.id, change: name, id }, "guide screen change");
    return reply.send({ ...(await guideView(session)), ...extra });
  });

  // ── Plot cards ────────────────────────────────────────────────────────────

  async function staffView(session: Session): Promise<Extract<CardsView, { staff: true }>> {
    const [all, looks, people] = await Promise.all([cards.all(), cards.looks(), cards.here()]);
    return {
      staff: true,
      cards: all,
      looks,
      people: people.map(({ id, name, roomPath }) => ({
        id,
        name,
        ...(roomPath === session.roomId ? { isNear: true } : {}),
      })),
      here: {
        path: session.roomId,
        name: (await roomNameByPath(db, session.roomId)) ?? "this room",
      },
      ...cards.keys(),
    };
  }

  app.get<{ Querystring: { card?: string } }>("/chat/cards.json", async (request, reply) => {
    const session = await signedIn(request, reply);
    if (!session) return reply;
    if (runsGames(session)) return reply.send(await staffView(session));
    const card = await cards.read(session.player.id, session.roomId, request.query.card);
    return reply.send({ staff: false, card } satisfies CardsView);
  });

  app.post<{ Body: Body | null }>("/chat/cards/read", async (request, reply) => {
    const session = await signedIn(request, reply);
    if (!session) return reply;
    const asked = request.body ?? {};
    try {
      const card = await cards.openPart(session.player.id, session.roomId, asked.card, asked.lore);
      return await reply.send({ staff: false, card } satisfies CardsView);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return reply.code(400).send({ message: error.message });
    }
  });

  const spot = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 100_000
      ? Math.round(value)
      : null;

  /** One staff change to a card: what it does, and the line to show for it. */
  const changes: Record<string, (asked: Body, session: Session) => Promise<[string, string?]>> = {
    save: async (asked, session) => ["Saved.", await cards.save(asked, session.player.id)],
    place: async (asked, session) => {
      const [x, y] = [spot(asked.x), spot(asked.y)];
      if (x === null || y === null) throw new CardError("Click a spot in the room.");
      const card = await cards.place(asked.card, session.roomId, { x, y });
      // For some only, the line under it says for whom.
      const forAll = card.seenKey === null && card.seenBy.length === 0;
      return [`${card.name} is placed.${forAll ? " Players here can read it now." : ""}`];
    },
    pickup: async (asked) => {
      const card = await cards.pickUp(asked.card);
      return [`${card.name} is picked up. Players can't see it.`];
    },
    remove: async (asked) => [`${(await cards.remove(asked.card)).name} is thrown away.`],
  };
  for (const [name, change] of Object.entries(changes)) {
    app.post<{ Body: Body | null }>(`/chat/cards/${name}`, async (request, reply) => {
      const session = await signedIn(request, reply, true);
      if (!session) return reply;
      const asked = request.body ?? {};
      try {
        const [message, id] = await change(asked, session);
        request.log.info(
          { playerId: session.player.id, change: name, card: id ?? asked.card },
          "plot card changed",
        );
        return await reply.send({ ...(await staffView(session)), message, id });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        return reply.code(400).send({ message: error.message });
      }
    });
  }

  // The picture staff place a card on: the room they are in, as the map editor draws it.
  app.get("/chat/cards/room.json", async (request, reply) => {
    const session = await signedIn(request, reply, true);
    if (!session) return reply;
    const render = await fetchRoomRender(config, session.roomId);
    return reply.send(render ? { available: true, ...render } : { available: false });
  });

  app.get<{ Querystring: { i?: string } }>("/chat/cards/tileset.png", async (request, reply) => {
    const session = await signedIn(request, reply, true);
    if (!session) return reply;
    const index = Number.parseInt(request.query.i ?? "", 10);
    const upstream =
      Number.isInteger(index) && index >= 0
        ? await resolveRoomTilesetImage(config, session.roomId, index)
        : null;
    if (!upstream?.body) return reply.code(404).send({ error: "tileset_unavailable" });
    return reply
      .header("cache-control", "private, max-age=300")
      .type("image/png")
      .send(upstream.body);
  });
}

/** A page of these, with its part under `id`. `about`: where the first steps are, for the Help page. */
export const floorBody = (id: string, about?: string) => `<div class="page">
  <header><button id="back" type="button" aria-label="Back" hidden>&larr;</button><h1 id="title"></h1></header>
  <main id="${id}"${about ? ` data-about="${esc(about)}"` : ""}></main>
  <div id="message" role="status"></div>
</div>`;

export const FLOOR_CSS = `${LINE_ICON_CSS}  .page{height:100%;display:flex;flex-direction:column}
  header{align-items:center}
  #back{background:var(--panel);border:1px solid var(--line-2);border-radius:4px;color:var(--amber);min-width:40px;min-height:40px}
  main{flex:1;min-height:0;overflow-y:auto;padding:14px;display:grid;gap:14px;align-content:start}
  body:not([data-state=ok]) main{display:none}
  h3{font-size:16px;font-weight:400;font-family:var(--heading);color:var(--amber)}
  .dim{color:var(--dim)}
  .ok{color:var(--ok)}
  textarea{font:inherit}
  #guide a{color:var(--amber)}
  input,select,textarea{color:var(--ink);background:var(--well);border:1px solid var(--line-2);border-radius:4px;
    padding:8px 10px;min-height:40px;width:100%}
  textarea{resize:vertical}
  label{display:grid;gap:4px;color:var(--dim)}
  main button{background:var(--panel);border:1px solid var(--line-2);border-radius:4px;color:var(--amber);
    padding:8px 14px;min-height:40px}
  main button:hover{border-color:var(--amber)}
  main button.go{background:var(--amber);color:var(--on-amber);border-color:var(--amber);font-weight:700}
  main button.sure{background:var(--low);color:var(--well);border-color:var(--low);font-weight:700}
  .acts{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .acts input{flex:1 1 160px;width:auto}
  .note{padding:8px 12px;background:var(--panel-2);box-shadow:inset 3px 0 0 var(--ok)}
  .note.bad{box-shadow:inset 3px 0 0 var(--low)}
  .big small{font-size:13px;display:block;color:var(--dim)}
  .big b{font-weight:400;display:block}
  .ticks{display:grid;gap:6px}
  .said{white-space:pre-wrap;overflow-wrap:anywhere}
  .answer{white-space:pre-wrap;overflow-wrap:anywhere;padding-left:10px;border-left:3px solid var(--ok)}
  main button.chip{min-height:36px;padding:4px 10px;color:var(--ink);text-align:left}
  summary{cursor:pointer;color:var(--amber);min-height:36px}
  .box{border:1px solid var(--line-2);border-radius:4px;padding:12px;display:grid;gap:10px}
  .row{border-top:1px solid var(--line);padding:10px 4px;display:grid;gap:6px}
  .row b{font:400 17px/1.25 var(--heading)}
  main button.row{width:100%;text-align:left;background:none;border-width:1px 0 0;border-radius:0;color:var(--ink)}
  main button.row:hover{background:var(--panel-2)}
  .big{display:grid;gap:8px}
  main .big button{text-align:left;font-size:16px;color:var(--ink)}
  .big svg{color:var(--amber)}
  main .big button.go,.big .go svg{color:var(--on-amber)}
  /* The only filled one among the safety buttons, so it is found at once, without its color too. */
  main .big button.cut{background:var(--low);border-color:var(--low)}
  main .big button.cut:hover{border-color:var(--ink)}
  main .big .cut :is(svg,b,small){color:var(--well)}
  .big .cut b{font-weight:700}
  .paper{background:var(--paper);color:var(--paper-ink);border-radius:3px;padding:14px;display:grid;gap:10px}
  .paper p{white-space:pre-wrap;overflow-wrap:anywhere}
  .part{border-top:1px dashed color-mix(in srgb,var(--paper-quiet) 60%,transparent);padding-top:10px;display:grid;gap:8px;justify-items:start}
  .part b{color:var(--paper-accent)}
  main .part button.go{background:var(--paper-accent);border-color:var(--paper-accent);color:var(--on-paper-accent)}
  .dead ul{padding-left:18px;display:grid;gap:4px}
  .dead #clock{font:400 17px/1 var(--heading);color:var(--amber)}
  label.tick{display:flex;align-items:center;gap:8px;color:var(--ink);min-height:40px}
  label.tick input{flex:none;width:20px;height:20px;min-height:0;padding:0}
  .pick{width:100%;border:1px solid var(--amber);border-radius:4px;cursor:crosshair;image-rendering:pixelated;background:#806c55}
`;
