/**
 * Homes and shops of a character's own: claiming one, and what its owner makes of it.
 *
 * Whose a place is stands in the room's own file, where room-props.ts looks for
 * it, and in plot_claims. What belongs to the character stands in `homes`: its name, who
 * may come in, a shop's sign, and its door (doors.ts) with the keys to it. Giving a place up and
 * taking it away go through plot-claim-lifecycle.ts.
 */
import {
  acquirePlotClaimWriterLock,
  and,
  eq,
  isNotNull,
  isNull,
  not,
  schema,
  type Db,
} from "@manytowns/db";
import {
  plotTypeOfArea,
  type PlotTypeV1,
} from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import { loadSelectedCharacter } from "./character-selection.ts";
import type { ApiConfig } from "./config.ts";
import { doorAreaOf, findHomeDoor, forgetVisitors, giveHomeDoor } from "./home-doors.ts";
import { isHidden } from "./doors.ts";
import { isVisitor } from "./identity.ts";
import {
  fetchServedWam,
  mapStorageRoot,
  servedWamUrl,
  type ServedWam,
  type ServedWamArea,
} from "./served-wam.ts";

const DEADLINE_MS = 15_000;
export const NAME_LENGTH = 40;
export const OFFERS_LENGTH = 80;

export type HomeLetsIn = schema.HomeLetsIn;

/** Why not, in words for whoever pressed. */
export class HomeRefusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface HomePlayer {
  id: string;
  isStaff: boolean;
  isGm: boolean;
  gameUserUuid: string | null;
}

/** A home or shop as everybody in the room may know it. */
export interface Place {
  /** The area's id in the map, and its name there. */
  id: string;
  area: string;
  kind: PlotTypeV1;
  isTaken: boolean;
  isMine: boolean;
  /** Whether this character could make it theirs now. */
  isFree: boolean;
  /** Null while nobody named it. */
  name: string | null;
  /** The doorway's area, for a place with a door of its own. */
  door: string | null;
  sign: { isOpen: boolean; offers: string } | null;
}

/** What stands at the door of a home or shop that is a room of its own, for the room outside. */
export interface PlaceBehind {
  /** The door's area in the map. */
  door: string;
  name: string;
  isMine: boolean;
  sign: Place["sign"];
}

/** What its owner sees on its panel, and staff with `owner` on it. */
export interface PlaceSettings extends Place {
  letsIn: HomeLetsIn;
  /** The door's id, for its keys. */
  doorId: string | null;
  owner: { character: string; player: string } | null;
}

export interface HomeChanges {
  name?: string;
  letsIn?: HomeLetsIn;
  isOpen?: boolean;
  offers?: string;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** One line of plain text, or null when nothing is left of it. */
function line(value: unknown, most: number): string | null {
  if (typeof value !== "string") return null;
  const text = value
    .replace(/[\p{C}\p{Z}\s]+/gu, " ")
    .trim()
    .slice(0, most)
    .trim();
  return text || null;
}

/** What a browser asks to change; null when it makes no sense. */
export function readHomeChanges(body: unknown): HomeChanges | null {
  const { name, letsIn, isOpen, offers } = record(body);
  const changes: HomeChanges = {};
  if (name !== undefined) {
    const text = line(name, NAME_LENGTH);
    if (!text) return null;
    changes.name = text;
  }
  if (letsIn !== undefined) {
    if (!schema.HOME_LETS_IN.includes(letsIn as HomeLetsIn)) return null;
    changes.letsIn = letsIn as HomeLetsIn;
  }
  if (isOpen !== undefined) {
    if (typeof isOpen !== "boolean") return null;
    changes.isOpen = isOpen;
  }
  if (offers !== undefined) {
    if (typeof offers !== "string") return null;
    changes.offers = line(offers, OFFERS_LENGTH) ?? "";
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

const KINDS = { home: "home", shop: "shop", market: "market stall" } as const;
export const firstName = (character: string, kind: PlotTypeV1) =>
  `${character.slice(0, 26).trim()}'s ${kind === "market" ? "stall" : kind}`;

interface Plot {
  area: ServedWamArea & { id: string; name: string };
  kind: PlotTypeV1;
  owner: string | null;
  /** Where the owner stands in the file. */
  path: string;
  /** False for one that staff hand out themselves. */
  isForAnybody: boolean;
  /** Who may come in until its owner says. */
  letsIn: HomeLetsIn;
}

function plotsIn(wam: ServedWam, room: string): Plot[] {
  return wam.areas.flatMap((area, index) => {
    const properties = Array.isArray(area.properties) ? area.properties.map(record) : [];
    const at = properties.findIndex(({ type }) => type === "personalAreaPropertyData");
    const { id, name } = area;
    if (at < 0 || typeof id !== "string" || typeof name !== "string") return [];
    const { type } = plotTypeOfArea(wam, room, name);
    if (!type) return [];
    const { ownerId, accessClaimMode, allowedTags, letsIn } = properties[at]!;
    const isForAnybody =
      accessClaimMode === "dynamic" && !(Array.isArray(allowedTags) && allowedTags.length > 0);
    return {
      area: { ...area, id, name },
      kind: type,
      owner: typeof ownerId === "string" ? ownerId : null,
      path: `/areas/${index}/properties/${at}/ownerId`,
      isForAnybody,
      letsIn: letsIn === "keys" || letsIn === "owner" ? letsIn : "anyone",
    };
  });
}

export function createHomes(
  db: Db,
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">,
  fetchImpl: typeof fetch = fetch,
) {
  const { homes, plotClaims, doors, characters, players } = schema;
  const standing = isNull(plotClaims.releasedAt);

  const claimsIn = (room: string) =>
    db
      .select({
        area: plotClaims.areaId,
        claim: plotClaims.id,
        playerId: plotClaims.playerId,
        player: players.displayName,
        character: characters.name,
        home: homes,
      })
      .from(plotClaims)
      .innerJoin(players, eq(players.id, plotClaims.playerId))
      .leftJoin(homes, eq(homes.claimId, plotClaims.id))
      .leftJoin(characters, eq(characters.id, homes.characterId))
      .where(and(eq(plotClaims.roomPath, room), standing));

  /** The kinds of place this character already has, by the name of each. */
  async function kindsOf(reader: Pick<Db, "select">, characterId: string) {
    const mine = await reader
      .select({ kind: plotClaims.plotType, name: homes.name })
      .from(homes)
      .innerJoin(plotClaims, and(eq(plotClaims.id, homes.claimId), standing))
      .where(eq(homes.characterId, characterId));
    return new Map(mine.map(({ kind, name }) => [kind, name]));
  }

  /** Somebody who is deleted tomorrow takes no place from anybody. */
  async function isVisiting(id: string): Promise<boolean> {
    const player = await db.query.players.findFirst({
      columns: { authentikSub: true },
      where: eq(players.id, id),
    });
    return player !== undefined && isVisitor(player);
  }

  async function read(player: HomePlayer, room: string): Promise<PlaceSettings[]> {
    const [wam, claims, doorsHere, character, visits] = await Promise.all([
      fetchServedWam(config, room, fetchImpl),
      claimsIn(room),
      db.select({ area: doors.areaName }).from(doors).where(eq(doors.roomPath, room)),
      loadSelectedCharacter(db, player.id),
      isVisiting(player.id),
    ]);
    const has = character ? await kindsOf(db, character.id) : new Map();
    return plotsIn(wam, room).map(({ area: { id, name }, kind, owner, isForAnybody }) => {
      const claim = claims.find((one) => one.area === id);
      const home = claim?.home ?? null;
      const isTheirsUnset = owner !== null && owner === player.gameUserUuid && !home;
      const isVacant = owner === null && !claim;
      const doorArea = doorAreaOf(name);
      return {
        ...{ id, area: name, kind },
        isTaken: !isVacant,
        isMine: home !== null && home.characterId === character?.id,
        isFree:
          character !== null &&
          !visits &&
          !has.has(kind) &&
          ((isVacant && isForAnybody) || isTheirsUnset),
        name: home?.name ?? null,
        door: doorsHere.some((door) => door.area === doorArea) ? doorArea : null,
        sign: home && kind !== "home" ? { isOpen: home.isOpen, offers: home.offers } : null,
        letsIn: home?.letsIn ?? "anyone",
        doorId: home?.doorId ?? null,
        owner: claim
          ? { character: claim.character ?? "No character yet", player: claim.player }
          : null,
      };
    });
  }

  async function setOwner(room: string, plot: Plot, owner: string): Promise<void> {
    if (plot.owner === owner) return;
    const [, , index] = plot.path.split("/");
    const answer = await fetchImpl(servedWamUrl(mapStorageRoot(config), room), {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${config.mapStorageAuthenticationToken}`,
        "Content-Type": "application/json-patch+json",
      },
      body: JSON.stringify([
        { op: "test", path: `/areas/${index}/id`, value: plot.area.id },
        { op: "test", path: plot.path, value: null },
        { op: "replace", path: plot.path, value: owner },
      ]),
      redirect: "error",
      signal: AbortSignal.timeout(DEADLINE_MS),
    });
    await answer.body?.cancel();
    if (!answer.ok) throw new HomeRefusal(409, "Somebody was quicker. Look again.");
  }

  /**
   * Make a place this character's. Staff may hand one to somebody who has theirs already. The
   * file changes last: when that fails, nothing is claimed. When only what follows it fails, the
   * place is theirs in the file alone, and claiming it again puts that right.
   */
  async function claim(
    player: Pick<HomePlayer, "id" | "gameUserUuid">,
    room: string,
    areaId: string,
    byStaff = false,
  ): Promise<void> {
    const uuid = player.gameUserUuid;
    const character = await loadSelectedCharacter(db, player.id);
    if (!uuid || !character) throw new HomeRefusal(409, "Pick a character first.");
    if (await isVisiting(player.id))
      throw new HomeRefusal(403, "Only somebody with an account can have a place here.");
    if (character.status !== "active")
      throw new HomeRefusal(409, `${character.name} can't take a place now.`);
    const wam = await fetchServedWam(config, room, fetchImpl);
    const plots = plotsIn(wam, room);
    const plot = plots.find(({ area }) => area.id === areaId);
    if (!plot) throw new HomeRefusal(404, "There is no home or shop here.");
    const isForThem = plot.isForAnybody || byStaff || plot.owner === uuid;
    if (!isForThem) throw new HomeRefusal(403, "Staff hand this one out. Ask them.");
    if (plot.owner !== null && plot.owner !== uuid)
      throw new HomeRefusal(409, "Somebody already lives here.");
    const { kind, area } = plot;
    await db.transaction(async (tx) => {
      await acquirePlotClaimWriterLock(tx);
      const has = (await kindsOf(tx, character.id)).get(kind);
      if (has && !byStaff)
        throw new HomeRefusal(
          409,
          `You already have a ${KINDS[kind]}: ${has}. Give it up first, or ask staff for a second one.`,
        );
      const [before] = await tx
        .select({ id: plotClaims.id, playerId: plotClaims.playerId, home: homes.claimId })
        .from(plotClaims)
        .leftJoin(homes, eq(homes.claimId, plotClaims.id))
        .where(and(eq(plotClaims.roomPath, room), eq(plotClaims.areaId, areaId), standing));
      if (before && (before.playerId !== player.id || before.home))
        throw new HomeRefusal(409, "Somebody already lives here.");
      const [made] = before
        ? [before]
        : await tx
            .insert(plotClaims)
            .values({
              ...{ roomPath: room, areaId, areaName: area.name },
              ...{ playerId: player.id, plotType: kind },
            })
            .returning({ id: plotClaims.id });
      const name = firstName(character.name, kind);
      const doorId = await findHomeDoor(tx, {
        ...{ roomPath: room, areaName: area.name },
        isAlone: plots.length === 1,
      });
      const home = {
        ...{ characterId: character.id, name },
        // Without a door, nobody can be kept out.
        letsIn: doorId ? plot.letsIn : "anyone",
      };
      if (doorId) await giveHomeDoor(tx, doorId, home, player.id);
      await tx.insert(homes).values({ ...home, claimId: made!.id, doorId });
      await setOwner(room, plot, uuid);
    });
  }

  /** The standing claim on a place, for its owner's character or for staff. */
  async function claimAt(player: HomePlayer, room: string, areaId: string) {
    const [found, character] = await Promise.all([
      claimsIn(room).then((claims) => claims.find(({ area }) => area === areaId)),
      loadSelectedCharacter(db, player.id),
    ]);
    if (!found) throw new HomeRefusal(404, "Nobody has this place any more.");
    const isMine = !!found.home && found.home.characterId === character?.id;
    if (!isMine && !player.isStaff && !player.isGm)
      throw new HomeRefusal(403, "This isn't your place.");
    return { ...found, isMine };
  }

  return {
    /** The homes and shops of a room. Only their owner and staff learn more than their signs. */
    async list(player: HomePlayer, room: string): Promise<Place[]> {
      return (await read(player, room)).map(
        ({ letsIn: _, doorId: __, owner: ___, ...place }) => place,
      );
    },

    /** The doors of this room that lead to somebody's place. */
    async behindDoors(player: HomePlayer, room: string): Promise<PlaceBehind[]> {
      const [rows, character] = await Promise.all([
        db
          .select({ door: doors.areaName, home: homes, kind: plotClaims.plotType })
          .from(doors)
          .innerJoin(homes, eq(homes.doorId, doors.id))
          .innerJoin(plotClaims, and(eq(plotClaims.id, homes.claimId), standing))
          .where(and(eq(doors.roomPath, room), isNotNull(doors.targetPath), not(isHidden))),
        loadSelectedCharacter(db, player.id),
      ]);
      return rows.map(({ door, home, kind }) => ({
        ...{ door, name: home.name, isMine: home.characterId === character?.id },
        sign: kind === "home" ? null : { isOpen: home.isOpen, offers: home.offers },
      }));
    },

    async settings(player: HomePlayer, room: string, areaId: string): Promise<PlaceSettings> {
      const place = (await read(player, room)).find(({ id }) => id === areaId);
      const isStaff = player.isStaff || player.isGm;
      if (!place || (!place.isMine && !isStaff))
        throw new HomeRefusal(403, "This isn't your place any more.");
      return isStaff ? place : { ...place, owner: null };
    },

    claim: (player: HomePlayer, room: string, areaId: string) => claim(player, room, areaId),

    /** Staff give an empty place to somebody, also as a second one. */
    async handTo(playerId: string, room: string, areaId: string): Promise<void> {
      const to = await db.query.players.findFirst({ where: eq(players.id, playerId) });
      if (!to || to.isNpc) throw new HomeRefusal(404, "They can't have a place.");
      await claim(to, room, areaId, true);
    },

    async change(
      player: HomePlayer,
      room: string,
      areaId: string,
      changes: HomeChanges,
    ): Promise<void> {
      const { home, isMine } = await claimAt(player, room, areaId);
      if (!home || !isMine) throw new HomeRefusal(403, "Only its owner can do that.");
      if (changes.letsIn && !home.doorId) throw new HomeRefusal(409, "This place has no door.");
      await db.transaction(async (tx) => {
        await tx.update(homes).set(changes).where(eq(homes.claimId, home.claimId));
        if (!home.doorId || !(changes.name || changes.letsIn)) return;
        await tx
          .update(doors)
          .set({
            ...(changes.name && { name: changes.name }),
            ...(changes.letsIn && { unlocked: changes.letsIn === "anyone" }),
          })
          .where(eq(doors.id, home.doorId));
        if (changes.letsIn) await forgetVisitors(tx, home.doorId, changes.letsIn);
      });
    },

    /** Staff take down what a place says about itself; the place stays its owner's. */
    async takeDownWords(player: HomePlayer, room: string, areaId: string): Promise<void> {
      const { home, character } = await claimAt(player, room, areaId);
      if (!player.isStaff && !player.isGm) throw new HomeRefusal(403, "Only staff can do that.");
      if (!home || !character) return;
      const [claimed] = await db
        .select({ kind: plotClaims.plotType })
        .from(plotClaims)
        .where(eq(plotClaims.id, home.claimId));
      const name = firstName(character, claimed!.kind);
      await db.transaction(async (tx) => {
        await tx.update(homes).set({ name, offers: "" }).where(eq(homes.claimId, home.claimId));
        if (home.doorId) await tx.update(doors).set({ name }).where(eq(doors.id, home.doorId));
      });
    },

    /** The claim to end, and whose it is. */
    async claimToEnd(player: HomePlayer, room: string, areaId: string) {
      const { claim, playerId } = await claimAt(player, room, areaId);
      return { claimId: claim, playerId };
    },
  };
}
export type Homes = ReturnType<typeof createHomes>;

/** Places in this room that this player holds as a character other than the one they play now. */
export async function placesOfOtherCharacters(
  db: Db,
  playerId: string,
  room: string,
): Promise<Map<string, string>> {
  const character = await loadSelectedCharacter(db, playerId);
  const rows = await db
    .select({
      area: schema.plotClaims.areaId,
      characterId: schema.homes.characterId,
      name: schema.characters.name,
    })
    .from(schema.homes)
    .innerJoin(schema.plotClaims, eq(schema.plotClaims.id, schema.homes.claimId))
    .innerJoin(schema.characters, eq(schema.characters.id, schema.homes.characterId))
    .where(
      and(
        eq(schema.plotClaims.playerId, playerId),
        eq(schema.plotClaims.roomPath, room),
        isNull(schema.plotClaims.releasedAt),
      ),
    );
  return new Map(
    rows
      .filter(({ characterId }) => characterId !== character?.id)
      .map(({ area, name }) => [area, name]),
  );
}
