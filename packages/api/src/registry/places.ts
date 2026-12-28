/**
 * The places somebody can be led to in the town they are in: its doors, its rules zones, where
 * the dead come back, open shops and their own home (the Travel tab's upper list).
 *
 * It says nothing a player wouldn't find by walking about. A hidden door is never in it, a
 * locked one only for whoever holds its key or has just been let in, and nobody's home but
 * their own.
 */
import { plotTypeOfArea } from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import { allZones } from "@manytowns/wa-maps/src/plan/zones.ts";
import { and, eq, gt, inArray, isNull, not, schema, sql, type Db } from "@manytowns/db";
import { loadPlayedCharacter } from "../character-selection.ts";
import type { ApiConfig } from "../config.ts";
import type { RoomRules } from "../game/rooms.ts";
import { heldDoors, isHidden, pathsBehindDoors } from "../doors.ts";
import { createServedMaps, type MapAt, type ServedWam, type ServedWamArea } from "../served-wam.ts";
import { roomStoragePathFromUrl } from "./room-path.ts";

/** Somewhere in one map, in its pixels. Without a box, being in that room is being there. */
export interface PlaceSpot {
  /** "maps/*.wam", the map the room is drawn from. */
  room: string;
  box?: { x: number; y: number; width: number; height: number };
}
export interface Place {
  /** The same each time, so that the list can show which one they picked. */
  id: string;
  name: string;
  /** The same as it reads after "To": "the Post Office", "your home". */
  called: string;
  about: string;
  /** Where to go in each room on the way. Several in one room: the nearest will do. */
  spots: PlaceSpot[];
  /** Which of those rooms it is in. */
  room: string;
}
export interface PlacesHere {
  town: string | null;
  places: Place[];
}

/** A town's own buildings: "maps/interiors/x/shop.wam", "built/x/interiors/x/shop.wam". */
const INSIDE = /^(?:maps|built\/[^/]+)\/interiors\//u;
const TILE = 32;
/** What players read of a zone on their map: only the zones that have words for them. */
function zoneCalled(area: string): { name: string; about: string } | undefined {
  const zone = allZones().find(({ names }) => names.includes(area));
  if (!zone?.forPlayers) return undefined;
  return { name: zone.group === "rules" ? zone.names[0]! : zone.label, about: zone.forPlayers };
}

function boxOf({ x, y, width, height }: ServedWamArea): PlaceSpot["box"] | null {
  return [x, y, width, height].every(Number.isFinite)
    ? { x: Number(x), y: Number(y), width: Number(width), height: Number(height) }
    : null;
}

interface Exit {
  area: string;
  spot: PlaceSpot;
  to: string;
}
function exitsIn(wam: ServedWam, room: string): Exit[] {
  return wam.areas.flatMap((area) => {
    const box = boxOf(area);
    const properties = (Array.isArray(area.properties) ? area.properties : []) as {
      type?: unknown;
      url?: unknown;
    }[];
    const url = properties.find(({ type }) => type === "exit")?.url;
    if (!box || typeof url !== "string" || typeof area.name !== "string") return [];
    const target = new URL(url, `http://maps/${room}`);
    // A door to another world is no place in this town.
    if (target.origin !== "http://maps") return [];
    const to = target.pathname.replace(/^\/(?:~\/)?/u, "");
    return { area: area.name, spot: { room, box }, to };
  });
}

/** "Millbrook: the Hall" is "The Hall" on a list of what is in Millbrook. */
export function nameWithin(town: string, name: string): string {
  if (!name.startsWith(town)) return name;
  const rest = /^\s*[:\u2013\u2014-]+\s*(.+)$/u.exec(name.slice(town.length))?.[1];
  return rest ? rest[0]!.toUpperCase() + rest.slice(1) : name;
}

type Found = Omit<Place, "called">;
const asCalled = (name: string) => name.replace(/^(The|Your) /u, (word) => word.toLowerCase());

type RoomAnswers = Pick<NonNullable<RoomRules["rooms"]>, "mapOf" | "waysBack">;

export function createPlaces(
  db: Db,
  config: Pick<
    ApiConfig,
    "internalMapStorageUrl" | "mapStorageAuthenticationToken" | "playUrl" | "publicMapStorageUrl"
  >,
  mapAt: MapAt = createServedMaps(config),
  { mapOf = (roomPath) => roomPath, waysBack = async () => [] }: Partial<RoomAnswers> = {},
) {
  return async function placesFor(
    player: { id: string; staffView: boolean },
    roomUrl: string | undefined,
  ): Promise<PlacesHere> {
    const none: PlacesHere = { town: null, places: [] };
    const current = roomStoragePathFromUrl(roomUrl, config);
    if (!current) return none;
    const here = mapOf(current);
    const hereMap = await mapAt(here);
    if (!hereMap) return none;
    const wayOut = INSIDE.test(here) && exitsIn(hereMap, here).find(({ to }) => !INSIDE.test(to));
    const town = wayOut ? wayOut.to : here;
    const townMap = await mapAt(town);
    if (!townMap) return none;

    const { doors, doorPasses, homes, plotClaims, rooms, worlds } = schema;
    const exits = exitsIn(townMap, town);
    const played = await loadPlayedCharacter(db, player.id);
    const [known, doorRows, homeDoors, passes, keys, mine, back, lockedAway] = await Promise.all([
      db
        .select({
          path: rooms.path,
          name: rooms.name,
          visibility: rooms.visibility,
          source: rooms.source,
        })
        .from(rooms)
        .innerJoin(worlds, and(eq(worlds.id, rooms.worldId), eq(worlds.isDefault, true)))
        .where(
          and(inArray(rooms.path, [town, ...exits.map(({ to }) => to)]), isNull(rooms.retiredAt)),
        ),
      db
        .select({ door: doors, isHidden: sql<boolean>`${isHidden}` })
        .from(doors)
        // A copy of the town has doors of its own.
        .where(eq(doors.roomPath, town === here ? current : town)),
      db
        .select({ id: doors.id })
        .from(doors)
        .innerJoin(homes, eq(homes.doorId, doors.id))
        .where(eq(doors.roomPath, town === here ? current : town)),
      played
        ? db
            .select({ path: doorPasses.targetPath })
            .from(doorPasses)
            .where(and(eq(doorPasses.characterId, played.id), gt(doorPasses.expiresAt, sql`now()`)))
        : [],
      played ? heldDoors(db, played.id) : [],
      played
        ? db
            .select({
              room: plotClaims.roomPath,
              area: plotClaims.areaId,
              kind: plotClaims.plotType,
            })
            .from(homes)
            .innerJoin(plotClaims, eq(plotClaims.id, homes.claimId))
            .where(and(eq(homes.characterId, played.id), isNull(plotClaims.releasedAt)))
        : [],
      waysBack(town),
      pathsBehindDoors(db),
    ]);
    const roomAt = new Map(known.map((room) => [room.path, room]));
    const townName = roomAt.get(town)?.name ?? "this place";
    const passed = new Set([...passes.map(({ path }) => path), ...keys.map(({ id }) => id)]);
    const mayKnow = ({ id, targetPath, unlocked }: (typeof doorRows)[number]["door"]) =>
      player.staffView || unlocked || passed.has(id) || passed.has(targetPath ?? "");
    const doorAt = new Map(doorRows.map((row) => [row.door.areaName, row]));

    // The doors, and what is behind them
    const open: { exit: Exit; name: string; wam: ServedWam | null }[] = [];
    const outside: Found[] = [];
    const waysOut: Found[] = [];
    // Somebody's home or shop behind a door that locks. Only its own entry says what is in it.
    const behind: typeof open = [];
    for (const area of townMap.areas) {
      const row = doorAt.get(String(area.name));
      if (row && (row.isHidden || !mayKnow(row.door))) continue;
      const exit = exits.find((one) => one.area === area.name);
      const target = row?.door.targetPath ?? exit?.to;
      const box = boxOf(area);
      if (!target || !box) continue;
      if (!exit) {
        // Its own screen opens this one, and the map doesn't say where it leads.
        const spot = { room: town, box };
        const name = nameWithin(townName, row!.door.name);
        outside.push({
          ...{ id: `door:${String(area.name)}`, name, about: "" },
          ...{ spots: [spot, { room: target }], room: target },
        });
        if (homeDoors.some(({ id }) => id === row!.door.id)) {
          const way = { area: String(area.name), spot, to: target };
          behind.push({ exit: way, name, wam: await mapAt(target) });
        }
        continue;
      }
      // A second way into a room that is locked elsewhere would give it away.
      if (!row && lockedAway.has(target) && !player.staffView && !passed.has(target)) continue;
      const room = roomAt.get(target);
      const isTheirs =
        room &&
        (player.staffView ||
          (room.visibility === "public" && ["compiler", "staff"].includes(room.source)));
      if (!isTheirs) continue;
      const isWayOut = !INSIDE.test(target);
      const name = !isWayOut
        ? nameWithin(townName, room.name)
        : exit.area.startsWith("gate")
          ? "Town gate"
          : "The way out";
      const wam = isWayOut ? null : await mapAt(target);
      open.push({ exit, name, wam });
      (isWayOut ? waysOut : outside).push({
        id: `door:${exit.area}`,
        name,
        about: isWayOut
          ? `Leads to ${room.name.replace(/^The /u, "the ")}`
          : wam
            ? whatIsIn(wam, target)
            : "",
        spots: [exit.spot, { room: target }],
        room: target,
      });
    }

    // The zones. One indoors is worth naming only when the town has none outside.
    const zones = new Map<string, Found>();
    const addZones = (wam: ServedWam, room: string, inside?: { exit: Exit; name: string }) => {
      const found = new Map<string, Found>();
      for (const area of wam.areas) {
        const zone = zoneCalled(String(area.name));
        const box = boxOf(area);
        if (!zone || !box || zones.has(zone.name)) continue;
        const place = found.get(zone.name) ?? {
          id: `zone:${zone.name}`,
          name: zone.name,
          about: inside ? `${zone.about}. In ${asCalled(inside.name)}` : zone.about,
          spots: inside ? [inside.exit.spot] : [],
          room,
        };
        place.spots.push({ room, box });
        found.set(zone.name, place);
      }
      for (const [name, place] of found) zones.set(name, place);
    };
    addZones(townMap, town);
    for (const { exit, name, wam } of open) if (wam) addZones(wam, exit.to, { exit, name });

    // Their own home and shop, wherever in town those are
    const insides = [...open, ...behind];
    const own = mine.flatMap(({ room, area, kind }): Found[] => {
      const inside = insides.find(({ exit }) => exit.to === room);
      const wam = room === town ? townMap : inside?.wam;
      const found = wam?.areas.find(({ id }) => id === area);
      const box = found && boxOf(found);
      if (!box) return [];
      return [
        {
          id: `mine:${area}`,
          name: `Your ${kind === "market" ? "stall" : kind}`,
          about: inside ? `In ${asCalled(inside.name)}` : "",
          spots: [...(inside ? [inside.exit.spot] : []), { room, box }],
          room,
        },
      ];
    });
    const shops = (await openShops([town, ...insides.map(({ exit }) => exit.to)])).flatMap(
      ({ room, area, name, offers }): Found[] => {
        if (mine.some((one) => one.area === area)) return [];
        const inside = insides.find(({ exit }) => exit.to === room);
        const found = (room === town ? townMap : inside?.wam)?.areas.find(({ id }) => id === area);
        const box = found && boxOf(found);
        if (!box) return [];
        return [
          {
            id: `shop:${area}`,
            name,
            about: offers || "A player's shop",
            spots: [...(inside ? [inside.exit.spot] : []), { room, box }],
            room,
          },
        ];
      },
    );
    const returns = back.map(({ id, name, about, x, y }): Found => ({
      id: `back:${id}`,
      name,
      about,
      spots: [{ room: town, box: { x: x - TILE / 2, y: y - TILE / 2, width: TILE, height: TILE } }],
      room: town,
    }));

    // One of those says all that its door would.
    const said = new Set([...own, ...shops].map(({ room }) => room));
    const isSaid = ({ room }: Found) =>
      said.has(room) && behind.some(({ exit }) => exit.to === room);
    const doorways = outside.filter((one) => !isSaid(one));

    const plain = ({ name }: Found) => name.replace(/^The /u, "");
    const byName = (a: Found, b: Found) =>
      plain(a).localeCompare(plain(b), "en", { numeric: true });
    return {
      town: townName,
      places: [
        ...own.map((one) => ({ ...one, called: asCalled(one.name) })),
        ...[...zones.values()].sort(byName).map((one) => ({ ...one, called: `the ${one.name}` })),
        ...[...shops, ...returns, ...doorways]
          .sort(byName)
          .map((one) => ({ ...one, called: asCalled(one.name) })),
        ...waysOut.map((one) => ({ ...one, called: `the ${one.name.replace(/^The /u, "")}` })),
      ],
    };
  };

  function whatIsIn(wam: ServedWam, room: string): string {
    const kinds = new Set(
      wam.areas.flatMap(({ name, properties }) => {
        const isPlot =
          Array.isArray(properties) &&
          properties.some(
            (one) => (one as { type?: unknown } | null)?.type === "personalAreaPropertyData",
          );
        if (isPlot) return plotTypeOfArea(wam, room, String(name)).type ?? [];
        // A town without claims, such as the demo's, still names its floors.
        const floor = /^(shop|unit)-/u.exec(String(name))?.[1];
        return floor ? (floor === "unit" ? "home" : "shop") : [];
      }),
    );
    return kinds.has("home") ? "Homes" : kinds.size > 0 ? "Shop" : "";
  }

  /** Those whose sign says so, and which anybody may walk into. */
  async function openShops(paths: string[]) {
    const { homes, plotClaims } = schema;
    return db
      .select({
        room: plotClaims.roomPath,
        area: plotClaims.areaId,
        name: homes.name,
        offers: homes.offers,
      })
      .from(homes)
      .innerJoin(plotClaims, eq(plotClaims.id, homes.claimId))
      .where(
        and(
          inArray(plotClaims.roomPath, paths),
          isNull(plotClaims.releasedAt),
          not(eq(plotClaims.plotType, "home")),
          eq(homes.isOpen, true),
          eq(homes.letsIn, "anyone"),
        ),
      );
  }
}

export type PlacesFor = ReturnType<typeof createPlaces>;
