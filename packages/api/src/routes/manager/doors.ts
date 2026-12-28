import type { Db } from "@manytowns/db";
import { and, asc, eq, isNull, ne, schema } from "@manytowns/db";
import {
  doorSoundOf,
  openerOf,
  openerValue,
  SHUTS_AFTER,
} from "@manytowns/wa-maps/src/plan/doors.ts";
import type { PlanOpener } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import {
  openersOn,
  openerWords,
  type Door,
  type DoorOpener,
  type DoorRole,
  type DoorRules,
} from "../../doors.ts";
import type { DoorSecret } from "../../hidden-doors.ts";
import { keepHomeDoor } from "../../home-doors.ts";
import { isOwnDoor } from "../../visitors/copies.ts";
import { arrivalRegistryPath } from "./inventory.ts";

export const DOOR_ADMIN_BASE_PATH = "/doors";

export interface DoorFormBody {
  name?: unknown;
  roomPath?: unknown;
  areaName?: unknown;
  targetPath?: unknown;
  targetEntry?: unknown;
  opens?: unknown;
  unlocked?: unknown;
  locksInside?: unknown;
  shutsAfter?: unknown;
  sound?: unknown;
  hidden?: unknown;
  lights?: unknown;
  leaveLit?: unknown;
  panels?: unknown;
  panelText?: unknown;
  touches?: unknown;
  opening?: unknown;
}

export interface DoorDraft {
  name: string;
  roomPath: string;
  areaName: string;
  /** A room, or INDOORS for a door inside the map. */
  targetPath: string;
  targetEntry: string;
  /** Option values, as `openerValue` writes them. */
  opens: string[];
  unlocked: boolean;
  locksInside: boolean;
  /** Seconds, or empty to stay open. */
  shutsAfter: string;
  sound: string;
  /** A door nobody is told about (hidden-doors.ts). The rest is only for those. */
  hidden: boolean;
  /** A line for each light: "Area = light". */
  lights: string;
  /** Areas of the lights that must stay lit, a line each. */
  leaveLit: string;
  /** Areas of the panels, a line each. */
  panels: string;
  panelText: string;
  touches: string;
  /** Column, row, tiles across, tiles down. */
  opening: string;
}

/** What the form calls a door that leads nowhere: it stands in a doorway of its map. */
export const INDOORS = "indoors";

export class DoorInputError extends Error {}

export interface OpenerGroup {
  label: string;
  options: Array<{ value: string; label: string }>;
}

export interface DoorPersonRow {
  characterId: string;
  role: DoorRole;
  name: string;
  player: string;
}

/** Locked doors that open for nobody but staff yet. A hidden one with an empty list opens
 * for anybody who works it out. */
export async function keylessDoors(
  db: Db,
  game: DoorRules,
): Promise<{ id: string; name: string; mapPlanId: string | null }[]> {
  const { doors, doorPeople, doorSecrets } = schema;
  const rows = await db
    .select({
      id: doors.id,
      name: doors.name,
      mapPlanId: doors.mapPlanId,
      opensFor: doors.opensFor,
    })
    .from(doors)
    .leftJoin(doorPeople, eq(doorPeople.doorId, doors.id))
    .leftJoin(doorSecrets, eq(doorSecrets.doorId, doors.id))
    .where(and(eq(doors.unlocked, false), isNull(doorPeople.doorId), isNull(doorSecrets.doorId)))
    .orderBy(asc(doors.name));
  const opens = await openersOn(rows, game);
  return rows.filter(({ id }) => opens.get(id)!.length === 0);
}

const values = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter(
    (entry): entry is string => typeof entry === "string",
  );
const last = (value: unknown): string => values(value).at(-1)?.trim() ?? "";

export function doorDraftFromForm(body: DoorFormBody): DoorDraft {
  return {
    name: last(body.name),
    roomPath: last(body.roomPath),
    areaName: last(body.areaName),
    targetPath: last(body.targetPath),
    targetEntry: last(body.targetEntry).replace(/^#/u, ""),
    opens: [...new Set(values(body.opens).filter(Boolean))],
    unlocked: last(body.unlocked) === "true",
    locksInside: last(body.locksInside) === "true",
    shutsAfter: last(body.shutsAfter),
    sound: last(body.sound) || "wood",
    hidden: last(body.hidden) === "true",
    lights: last(body.lights),
    leaveLit: last(body.leaveLit),
    panels: last(body.panels),
    panelText: last(body.panelText),
    touches: last(body.touches) || "2",
    opening: last(body.opening),
  };
}

const linesOf = (text: string): string[] => [
  ...new Set(
    text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean),
  ),
];

/** The hidden part of the form, checked. `areaName` is where the way through is. */
function parseSecret(draft: DoorDraft): HiddenPart {
  const lights = linesOf(draft.lights).map((line) => {
    const [, area, light] = /^(.+?)\s*=\s*(\S+)$/u.exec(line) ?? [];
    if (!area || !light) {
      throw new DoorInputError(`Write each light as "Area = light". This isn't: ${line}`);
    }
    return { area, light };
  });
  const panels = linesOf(draft.panels);
  const leaveLit = linesOf(draft.leaveLit);
  const areas = [...lights.map(({ area }) => area), ...panels];
  if (areas.length > 40 || areas.some((area) => area.length > 120)) {
    throw new DoorInputError("Keep it to 40 lights and panels, with names under 120 characters.");
  }
  if (new Set(areas).size !== areas.length) {
    throw new DoorInputError("Give every light and panel an area of its own.");
  }
  if (!panels.includes(draft.areaName)) {
    throw new DoorInputError("The door's own map area has to be one of the panels.");
  }
  if (leaveLit.some((area) => !lights.some((light) => light.area === area))) {
    throw new DoorInputError("Only a light on the list can be one that stays lit.");
  }
  const touches = Number(draft.touches);
  if (!Number.isInteger(touches) || touches < 1 || touches > 10) {
    throw new DoorInputError("The panel is touched 1 to 10 times.");
  }
  if (!draft.panelText || draft.panelText.length > 200) {
    throw new DoorInputError("Say what a panel says when it is read, in under 200 characters.");
  }
  const cells = draft.opening.split(",").map((part) => Number(part.trim() || Number.NaN));
  const [x, y, w, h] = cells;
  if (
    cells.length !== 4 ||
    !cells.every((cell) => Number.isInteger(cell) && cell >= 0 && cell < 1000) ||
    !w ||
    !h ||
    w * h > 100
  ) {
    throw new DoorInputError(
      "Write the wall that opens as column, row, tiles across, tiles down: 36, 3, 2, 2.",
    );
  }
  return {
    lights,
    panels,
    leaveLit,
    touches,
    panelText: draft.panelText,
    opening: { x: x!, y: y!, w, h },
  };
}

export const doorDraft = (door: Door, secret?: DoorSecret): DoorDraft => ({
  name: door.name,
  roomPath: door.roomPath,
  areaName: door.areaName,
  targetPath: door.targetPath ?? INDOORS,
  targetEntry: door.targetEntry ?? "",
  opens: door.opensFor.map(valueOf),
  unlocked: door.unlocked,
  locksInside: door.locksInside,
  shutsAfter: String(door.shutsAfterSeconds ?? ""),
  sound: door.sound,
  hidden: secret !== undefined,
  lights: secret?.lights.map(({ area, light }) => `${area} = ${light}`).join("\n") ?? "",
  leaveLit: secret?.leaveLit.join("\n") ?? "",
  panels: secret?.panels.join("\n") ?? "",
  panelText: secret?.panelText ?? "",
  touches: String(secret?.touches ?? 2),
  opening: secret
    ? [secret.opening.x, secret.opening.y, secret.opening.w, secret.opening.h].join(", ")
    : "",
});

function isUniqueViolation(error: unknown): boolean {
  const code = (value: unknown) => (value as { code?: unknown } | null)?.code;
  return code(error) === "23505" || code((error as { cause?: unknown } | null)?.cause) === "23505";
}

/** What makes a door a hidden one, as staff set it. */
export type HiddenPart = Pick<
  DoorSecret,
  "lights" | "panels" | "leaveLit" | "touches" | "panelText" | "opening"
>;

/** The map builder still lists the kinds it knows; here any of a game's will do. */
const valueOf = (opener: DoorOpener): string => openerValue(opener as PlanOpener);

/** Everything on a sheet that a door can open for. */
export async function openerGroups({ openers }: DoorRules): Promise<OpenerGroup[]> {
  const groups = (await openers?.groups()) ?? [];
  return groups.map(({ label, options }) => ({
    label,
    options: options.map((option) => ({ value: valueOf(option.opener), label: option.label })),
  }));
}

/** Hide the door, change how it is hidden, or let it be seen again. */
export async function hideDoor(tx: Db, doorId: string, secret: HiddenPart | null) {
  if (!secret) {
    await tx.delete(schema.doorSecrets).where(eq(schema.doorSecrets.doorId, doorId));
    return;
  }
  // A light that is no longer on the list must not count as out.
  const set = { ...secret, lightsOut: [], touchedBy: null, touched: 0 };
  await tx
    .insert(schema.doorSecrets)
    .values({ doorId, ...set })
    .onConflictDoUpdate({ target: schema.doorSecrets.doorId, set });
}

/**
 * Passes go with the last door to a room, so one given today cannot open a door
 * somebody builds to the same room tomorrow.
 */
export async function removeDoor(tx: Db, door: Pick<Door, "id" | "targetPath">): Promise<void> {
  await tx.delete(schema.doors).where(eq(schema.doors.id, door.id));
  if (!door.targetPath) return;
  const other = await tx.query.doors.findFirst({
    where: and(
      eq(schema.doors.targetPath, door.targetPath),
      ne(schema.doors.id, door.id),
      isOwnDoor,
    ),
  });
  if (other) return;
  await tx.delete(schema.doorPasses).where(eq(schema.doorPasses.targetPath, door.targetPath));
}

/** Everybody arrives in these, so a lock on one would shut every player out. */
export const isArrival = (
  room: { path: string; isEntry: boolean },
  startRoomUrl: string,
): boolean => room.isEntry || room.path === arrivalRegistryPath(startRoomUrl);

export function createDoorAdminService(db: Db, startRoomUrl: string, game: DoorRules) {
  async function parse(draft: DoorDraft, id?: string) {
    if (!draft.name || !draft.areaName) {
      throw new DoorInputError("A door needs a name and a map area.");
    }
    if ([draft.name, draft.areaName, draft.targetEntry].some((text) => text.length > 120)) {
      throw new DoorInputError("Keep the name, area and arrival point under 120 characters.");
    }
    const rooms = await db.query.rooms.findMany({ where: isNull(schema.rooms.retiredAt) });
    const indoors = draft.targetPath === INDOORS;
    const target = rooms.find(({ path }) => path === draft.targetPath);
    if (!(target || indoors) || !rooms.some(({ path }) => path === draft.roomPath)) {
      throw new DoorInputError("Pick the room the door stands in and where it leads.");
    }
    const shutsAfter = SHUTS_AFTER.find((seconds) => String(seconds) === draft.shutsAfter);
    if (draft.shutsAfter && !shutsAfter) {
      throw new DoorInputError("Pick when the door shuts from the list.");
    }
    const sound = doorSoundOf(draft.sound);
    if (!sound) throw new DoorInputError("Pick what the door sounds like from the list.");
    if (draft.targetPath === draft.roomPath) {
      throw new DoorInputError("A door has to lead to a different room.");
    }
    if (target && isArrival(target, startRoomUrl)) {
      throw new DoorInputError(
        `Players arrive in ${target.name}, so it can't be locked. Pick another room.`,
      );
    }
    const known = new Set(
      (await openerGroups(game)).flatMap(({ options }) => options.map(({ value }) => value)),
    );
    if (draft.opens.some((value) => !known.has(value))) {
      throw new DoorInputError("One of the things that opens this door isn't on the list.");
    }
    if (draft.hidden && indoors) {
      throw new DoorInputError("A hidden door has to lead to a room of its own.");
    }
    if (draft.hidden && !shutsAfter) {
      throw new DoorInputError("Pick how long a hidden door stays open.");
    }
    const secret = draft.hidden ? parseSecret(draft) : null;
    if (secret) {
      const [other] = await db
        .select({ id: schema.doors.id })
        .from(schema.doors)
        .innerJoin(schema.doorSecrets, eq(schema.doorSecrets.doorId, schema.doors.id))
        .where(
          and(eq(schema.doors.roomPath, draft.roomPath), id ? ne(schema.doors.id, id) : undefined),
        );
      if (other) throw new DoorInputError("That room already has a hidden door.");
    }
    const door = {
      name: draft.name,
      roomPath: draft.roomPath,
      areaName: draft.areaName,
      targetPath: target?.path ?? null,
      targetEntry: (target && draft.targetEntry) || null,
      locksInside: indoors && draft.locksInside,
      shutsAfterSeconds: ((indoors || draft.hidden) && shutsAfter) || null,
      sound,
      opensFor: draft.opens.map(openerOf),
      unlocked: draft.unlocked,
    };
    return { door, secret };
  }

  const taken = (error: unknown): never => {
    if (!isUniqueViolation(error)) throw error;
    throw new DoorInputError("There is already a door at that area of that room.");
  };

  return {
    openerGroups: () => openerGroups(game),
    list: () => db.query.doors.findMany({ where: isOwnDoor, orderBy: asc(schema.doors.name) }),
    keyless: () => keylessDoors(db, game),
    /** Which of them are hidden, by id. */
    hidden: async (): Promise<Set<string>> => {
      const rows = await db.select({ id: schema.doorSecrets.doorId }).from(schema.doorSecrets);
      return new Set(rows.map(({ id }) => id));
    },
    find: (id: string) => db.query.doors.findFirst({ where: eq(schema.doors.id, id) }),
    rooms: () =>
      db
        .select({ path: schema.rooms.path, name: schema.rooms.name })
        .from(schema.rooms)
        .where(isNull(schema.rooms.retiredAt))
        .orderBy(asc(schema.rooms.name)),

    secret: (doorId: string): Promise<DoorSecret | undefined> =>
      db.query.doorSecrets.findFirst({ where: eq(schema.doorSecrets.doorId, doorId) }),

    async create(draft: DoorDraft): Promise<string> {
      const { door, secret } = await parse(draft);
      return db
        .transaction(async (tx) => {
          const [row] = await tx
            .insert(schema.doors)
            .values(door)
            .returning({ id: schema.doors.id });
          await hideDoor(tx as unknown as Db, row!.id, secret);
          return row!.id;
        })
        .catch(taken);
    },

    async update(id: string, draft: DoorDraft): Promise<void> {
      const { door, secret } = await parse(draft, id);
      await db
        .transaction(async (tx) => {
          await tx
            .update(schema.doors)
            // Open only ever means the door as it was: a changed one starts shut.
            .set({
              ...door,
              ...(secret ? { openedAt: null } : {}),
              updatedAt: new Date(),
            })
            .where(eq(schema.doors.id, id));
          await keepHomeDoor(tx, id);
          if (secret) await game.doorWork?.takeOff(tx as unknown as Db, id);
          await hideDoor(tx as unknown as Db, id, secret);
        })
        .catch(taken);
    },

    /** Leave it open for everybody, or lock it again: all that is set here for a door
     * drawn on a map. */
    async setUnlocked(id: string, unlocked: boolean): Promise<void> {
      await db
        .update(schema.doors)
        .set({ unlocked, updatedAt: new Date() })
        .where(eq(schema.doors.id, id));
    },

    /** The game's part of the door's page: locks to pick and the like. */
    fittings: async (id: string, asked?: Record<string, unknown>): Promise<string> =>
      (await game.doorWork?.staffForm?.(id, asked)) ?? "",
    async fit(id: string, form: Record<string, unknown>): Promise<void> {
      const why = await game.doorWork?.saveForm?.(id, form);
      if (why) throw new DoorInputError(why);
    },

    /** Lock a door that somebody got open. */
    async lock(id: string): Promise<void> {
      await game.doorWork?.lockAgain(id);
      await db.update(schema.doors).set({ updatedAt: new Date() }).where(eq(schema.doors.id, id));
    },

    /** What opens each of them by itself, in the words of the form. */
    async opens(doors: readonly Door[]): Promise<Map<string, string[]>> {
      const [groups, openers] = await Promise.all([openerGroups(game), openersOn(doors, game)]);
      const labels = new Map(
        groups.flatMap(({ options }) => options.map(({ value, label }) => [value, label] as const)),
      );
      return new Map(
        [...openers].map(([id, all]) => [
          id,
          all.map((opener) => labels.get(valueOf(opener)) ?? openerWords(opener, game)),
        ]),
      );
    },

    remove: (door: Door): Promise<void> =>
      db.transaction((tx) => removeDoor(tx as unknown as Db, door)),

    people: (doorId: string): Promise<DoorPersonRow[]> =>
      db
        .select({
          characterId: schema.doorPeople.characterId,
          role: schema.doorPeople.role,
          name: schema.characters.name,
          player: schema.players.displayName,
        })
        .from(schema.doorPeople)
        .innerJoin(schema.characters, eq(schema.characters.id, schema.doorPeople.characterId))
        .innerJoin(schema.players, eq(schema.players.id, schema.characters.playerId))
        .where(eq(schema.doorPeople.doorId, doorId))
        .orderBy(asc(schema.characters.name)),

    characters: () =>
      db
        .select({
          id: schema.characters.id,
          name: schema.characters.name,
          player: schema.players.displayName,
        })
        .from(schema.characters)
        .innerJoin(schema.players, eq(schema.players.id, schema.characters.playerId))
        .orderBy(asc(schema.characters.name)),
  };
}

export type DoorAdminService = ReturnType<typeof createDoorAdminService>;
