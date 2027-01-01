import { randomBytes } from "node:crypto";
import http from "node:http";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRpgServerTransport } from "@rpgjs/server/node";
import express from "express";
import { WebSocketServer } from "ws";
import { readTheme } from "../../../packages/theme/src/index";
import { roomId } from "../world/room";
import { sealedCookies } from "../server/cookies";
import { doors } from "../server/doors";
import game, {
  busy,
  castAgain,
  everybodyIn,
  mapOf,
  fallen,
  figures,
  forgetRooms,
  isInUse,
  keep,
  keptIn,
  layProps,
  askCrossingsWith,
  people,
  placedMetadataWith,
  placedSourcesWith,
  npcSourcesChanged,
  putAway,
  readPropsWith,
  refuseCalls,
  sayIn,
  setUpRoom,
  stageOf,
  startAt,
  tellRoom,
  wallsNow,
  watchWeather,
  whenCopyEmpties,
} from "../server/game";
import { addCrossing } from "../server/crossing";
import { addHostLogin } from "../server/host-login";
import { addLogin } from "../server/login";
import { answerFigures } from "../server/figures";
import { forgetWhenAsked } from "../server/forget-rooms";
import { playerLines } from "../server/lines";
import { lookWhenAsked } from "../server/look-again";
import { npcLine } from "../server/npc-line";
import { askPlatform } from "../server/platform";
import { passOn } from "../server/pass-on";
import { answerReach } from "../server/reach";
import { openRooms, readUrl } from "../server/rooms";
import { readSettings } from "../server/settings";
import { STAFF_LINE, staffLine } from "../server/staff-line";
import { giveTicket } from "../server/visits";
import { walkOns } from "../server/walk-ons";
import { placedFigures } from "../server/placed-figures.ts";
import { addVisitors, isVisit } from "../server/visitors";
import { voicePass } from "../server/voice-server";
import { addTheme } from "../server/theme";
import { townWeather } from "../server/weather";
import { TOWN_CLOCK_VARIABLE } from "../shared/room-light";
import { TOWN_WEATHER_VARIABLE } from "../shared/weather";
import { standingAt } from "../world/roofs";
import { fromMiddle } from "../world/room";

const settings = readSettings();
if (!settings.directCalls) refuseCalls();
const pages = resolve(dirname(fileURLToPath(import.meta.url)), "../client");
const theme = readTheme(settings.theme.base, settings.theme.game);
const page = readFileSync(resolve(pages, "index.html"), "utf8").replace(
  "<title>Manytowns</title>",
  () =>
    `<title>${settings.siteName.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</title>${theme.formerNames}`,
);

// Only this process may change a map.
const transport = createRpgServerTransport(game, {
  initializeMaps: false,
  mapUpdateToken: randomBytes(32).toString("hex"),
});
/** Who builds a map waits this long at most to see it change around the people in it. */
const LOOK_AGAIN_MS = 20_000;
/** How often it sees whether a room is due to ask about its weather. */
const LOOK_UP_MS = 30_000;
const idOf = (address: string) => roomId(new URL(address).pathname.replace(/^\/~\//u, ""));
const rooms = openRooms(
  {
    artUrl: new URL("/editor-assets/art.json", settings.apiUrl).href,
    seatsUrl: new URL("/editor-assets/seats.json", settings.apiUrl).href,
  },
  async (room, isChanged) => {
    setUpRoom(room);
    await transport.updateMap(room.id, room.shape);
    layProps(room);
    await castAgain(room.id);
    doors.setUp(room);
    if (isChanged) tellRoom(room.id, "changed");
  },
  (room, change) => {
    layProps(room, change);
    doors.placeAgain(room.id);
  },
  (url) => readUrl(url.replace(`${settings.maps.public}/`, `${settings.maps.internal}/`)),
);
readPropsWith((room) => void rooms.lookNow(room));
setInterval(() => void rooms.lookAgain(isInUse), LOOK_AGAIN_MS);
const platform = askPlatform(settings);
doors.askWith(platform.doors);
doors.figuresWith((room) => everybodyIn(room).map(({ at }) => fromMiddle(at)));
fallen.askWith(platform);
askCrossingsWith(platform);
busy.askWith(platform.busy);

const weather = townWeather(platform.weather, {
  chosen: (town) => keptIn(town, TOWN_WEATHER_VARIABLE),
  clock: (town) => keptIn(town, TOWN_CLOCK_VARIABLE),
  tell: sayIn,
});
watchWeather(weather.picked);
setInterval(() => void weather.lookAgain(isInUse), LOOK_UP_MS);

async function openStage(address: string) {
  const id = idOf(address);
  await rooms.open(id, await platform.mapOf(address));
  return stageOf(id, address);
}
npcLine(settings.npcAddress, settings.npcToken, openStage);
const placed = placedFigures(openStage, { sourcesChanged: npcSourcesChanged });
placedMetadataWith(placed.metadata, placed.playedBy);
placedSourcesWith(placed.isSource, placed.sourceUuids);
setInterval(() => placed.sweep(), 10_000).unref();

const app = express();
app.disable("x-powered-by");
// RPG-JS also answers plain requests under /parties, some of them from anybody. Browsers here only
// ever open sockets there, so those requests go nowhere.
passOn(app, settings);
const staff = staffLine(settings, people);
staff.addTo(app);
walkOns(openStage).addTo(app, settings);
lookWhenAsked(app, settings, (address) => void rooms.lookNow(idOf(address)));
/** RPG-JS has no way to close a room, so we take it out of its lists. */
function closeRoom(id: string): boolean {
  if (!putAway(id, rooms.forget)) return false;
  weather.forget(id);
  const {
    rooms: opened,
    servers,
    transport: inner,
  } = transport as unknown as Record<"rooms" | "servers", Map<string, unknown>> & {
    transport: { records: Map<string, unknown>; storage: { rooms: Map<string, unknown> } };
  };
  opened.delete(`map-${id}`);
  servers.delete(`map-${id}`);
  inner.records.delete(`main:map-${id}`);
  inner.storage.rooms.delete(`main:map-${id}`);
  return true;
}
whenCopyEmpties(closeRoom);
forgetWhenAsked(app, settings, (isGone) => {
  for (const id of forgetRooms(isGone)) closeRoom(id);
});
answerReach(app, settings, (address) => {
  const id = idOf(address);
  const walls = wallsNow(id);
  return walls && { walls, map: mapOf(id), people: everybodyIn(id) };
});
answerFigures(app, settings, idOf, figures, placed);
const cookies = sealedCookies(settings.sessionSecret, settings.playUrl.startsWith("https:"));
const signIn = express.Router();
const login = settings.login
  ? addLogin(signIn, { ...settings, login: settings.login }, cookies, platform.signedIn)
  : addHostLogin(signIn, settings, cookies);
// First: it answers for the sign-in when players of another world are welcome.
const visitors = addVisitors(app, settings, login, platform, theme);
addCrossing(app, settings, cookies, login, platform, visitors);
app.use(signIn);

addTheme(app, theme);
app.get("/ping", (_request, reply) => reply.send("pong"));
app.get("/", async (request, reply) => {
  const isNew = !login.who(request) && (await platform.hasAboutPage());
  reply.set("cache-control", "no-store").redirect(303, isNew ? "/about" : settings.startRoom);
});
app.get(/^\/~\/.+/u, (request, reply) => {
  if (!login.who(request)) {
    const room = encodeURIComponent(settings.playUrl + request.path);
    return reply.redirect(303, `/login-screen?playUri=${room}`);
  }
  reply.set("cache-control", "no-store").type("html").send(page);
});

const VISIT_OVER = {
  isOver: true,
  title: "Your visit is over",
  refused:
    "A day after you were last here, your character was deleted. You can come in again as somebody new.",
};
const lines = playerLines();
/** May they come into this room? Asked for the first one and at every door. */
app.post("/enter", express.json({ limit: "10kb" }), async (request, reply) => {
  reply.set("cache-control", "no-store");
  const who = login.who(request);
  if (!who) return reply.json({ signIn: true });
  lines.endLeft(request.body?.left, who);
  const asked = new URL(String(request.body?.room), settings.playUrl);
  if (asked.origin !== new URL(settings.playUrl).origin)
    return reply.status(400).json({ refused: "No such room." });
  let answer = await platform.enter(who, settings.playUrl + asked.pathname);
  // Sent on to another of our rooms: they go straight there, to the same spot.
  const other = "goTo" in answer ? new URL(answer.goTo, asked) : undefined;
  if (other?.origin === asked.origin && other.pathname.startsWith("/~/")) {
    asked.pathname = other.pathname;
    answer = await platform.enter(who, settings.playUrl + asked.pathname);
  }
  const isVisitor = isVisit(login.session(request));
  if ("refused" in answer && answer.signedOut) {
    login.forget(reply);
    if (isVisitor) answer = VISIT_OVER;
  }
  // Somebody without an account here can't be sent to the sign-in: their way is home.
  if (!("wamUrl" in answer)) {
    return reply.json({ ...answer, isGuest: Boolean(login.session(request)?.home), isVisitor });
  }
  visitors.stay(request, reply);
  startAt(answer.startHour);
  const id = idOf(asked.href);
  const room = await rooms.open(id, answer.wamUrl);
  if (answer.townClock) {
    sayIn(id, TOWN_CLOCK_VARIABLE, answer.townClock);
    weather.picked(id);
  }
  weather.open(id, settings.playUrl + asked.pathname);
  const { ticket, id: me } = giveTicket(
    {
      who,
      account: answer.account,
      uuid: answer.uuid,
      name: answer.name,
      picture: answer.picture,
      tags: answer.tags,
      token: answer.token,
      room: id,
      address: settings.playUrl + asked.pathname,
      propsVersion: room.propsVersion,
      at: answer.arriveAt
        ? standingAt(room.map, fromMiddle(answer.arriveAt))
        : rooms.arrive(room, decodeURIComponent(asked.hash.slice(1))),
    },
    request.body?.ticket,
  );
  const { account: _, ...forBrowser } = answer;
  reply.json({
    ...forBrowser,
    ticket,
    id,
    voicePass: voicePass(settings.voiceServer, id, me),
    directCalls: settings.directCalls,
    ...(settings.directCalls ? {} : { iceServers: [] }),
    room: settings.playUrl + asked.pathname,
    pagesUrl: settings.pagesUrl,
  });
});

app.use(express.static(pages, { index: false, maxAge: "1h" }));
app.use(((error, _request, reply, _next) => {
  console.error(error);
  if (!reply.headersSent)
    reply.status(502).json({ refused: "Something is wrong on our side. Try again in a minute." });
}) as express.ErrorRequestHandler);

const server = http.createServer(app);
const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
server.on("upgrade", (request, socket, head) => {
  if (request.url === STAFF_LINE) {
    sockets.handleUpgrade(request, socket, head, (line) => staff.take(line, request));
    return;
  }
  // Not as a URL: an odd one from anybody would throw here, and end the game for all.
  const ticket = new URLSearchParams(request.url?.split("?")[1]).get("ticket");
  const taking = {
    handleUpgrade: (...[from, raw, start, take]: Parameters<typeof sockets.handleUpgrade>) =>
      sockets.handleUpgrade(from, raw, start, (line, asked) => {
        lines.take(line, ticket);
        take(line, asked);
      }),
    close: () => sockets.close(),
  };
  void transport.handleUpgrade(taking, request, socket, head);
});
server.listen(settings.port, () => console.log(`The game is open at ${settings.playUrl}`));
// RPG-JS takes some notes from browsers by itself. One it trips over must not end the game for all.
process.on("unhandledRejection", (error) => console.error("Something went wrong", error));
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    keep.save();
    process.exit();
  });
}
