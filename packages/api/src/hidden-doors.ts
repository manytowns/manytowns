/**
 * Doors nobody is told about. A way opens for a while when somebody in the room works out what staff
 * set for it, from things anybody there may use. Every one of those asks and answers the same way,
 * so no answer gives the door away.
 *
 * Staff may also pick who a hidden door opens for; then anybody else who works it out sees an
 * ordinary try, and only the staff log says that they had it right. The map file and the room's
 * script hold no hint, and what the room asks for on arrival is only what can be seen in it.
 */
import type { Db } from "@manytowns/db";
import { and, eq, schema, sql } from "@manytowns/db";
import { loadPlayedCharacter } from "./character-selection.ts";
import type { ApiConfig } from "./config.ts";
import {
  createDoorService,
  givePass,
  note,
  setOpen,
  standsOpen,
  wayIn,
  type DoorRules,
  type DoorVisitor,
} from "./doors.ts";
import { roomPathFromUrl } from "./world-registry.ts";

export type DoorSecret = typeof schema.doorSecrets.$inferSelect;

/** Touches further apart than this do not count as one try. */
export const TOUCH_SECONDS = 10;

export interface RoomTouch {
  lights: { area: string; light: string; lit: boolean }[];
  panels: string[];
  /** What a panel says when it is read. */
  panelText: string;
  /** Only while the way stands open: where to go through, and which cells are dark. */
  open?: { area: string; opening: DoorSecret["opening"]; shutsIn: number | null };
}

const NOTHING: RoomTouch = { lights: [], panels: [], panelText: "" };

const inRoom = (roomPath: string) =>
  and(eq(schema.doors.roomPath, roomPath), eq(schema.doorSecrets.doorId, schema.doors.id));

/** What anybody in this room can touch, and how it stands. */
export async function touchables(db: Db, roomPath: string, isHere: boolean): Promise<RoomTouch> {
  const [found] = await db
    .select({
      door: schema.doors,
      secret: schema.doorSecrets,
      open: standsOpen,
      shutsIn: sql<
        number | null
      >`(extract(epoch from ${schema.doors.openedAt} + ${schema.doors.shutsAfterSeconds} * interval '1 second' - now()) * 1000)::int`,
    })
    .from(schema.doorSecrets)
    .innerJoin(schema.doors, inRoom(roomPath))
    .limit(1);
  if (!found) return NOTHING;
  const { door, secret, open, shutsIn } = found;
  return {
    lights: secret.lights.map(({ area, light }) => ({
      area,
      light,
      lit: !secret.lightsOut.includes(area),
    })),
    panels: secret.panels,
    panelText: secret.panelText,
    ...(open && isHere ? { open: { area: door.areaName, opening: secret.opening, shutsIn } } : {}),
  };
}

/**
 * Whether this one is in a room whose hidden way to here stands open. Somebody who is down
 * touches nothing: whoever drags them goes through, and their browser asks for the next room.
 */
export async function takesOpenWay(
  db: Db,
  config: Pick<ApiConfig, "playUrl">,
  playerId: string,
  characterId: string,
  path: string,
): Promise<boolean> {
  const [presence, ways] = await Promise.all([
    db.query.playerRoomPresence.findFirst({
      where: eq(schema.playerRoomPresence.playerId, playerId),
    }),
    db
      .select({ id: schema.doors.id, roomPath: schema.doors.roomPath })
      .from(schema.doors)
      .innerJoin(schema.doorSecrets, eq(schema.doorSecrets.doorId, schema.doors.id))
      .where(and(eq(schema.doors.targetPath, path), standsOpen)),
  ]);
  const from = roomPathFromUrl(presence?.roomUrl, config);
  const way = ways.find(({ roomPath }) => roomPath === from);
  if (!way) return false;
  await note(db, way.id, characterId, "opened", "The way stood open");
  await givePass(db, characterId, path);
  return true;
}

export function createHiddenDoorService(db: Db, game: DoorRules) {
  const doors = createDoorService(db, game);

  return {
    /**
     * Touch a light or a panel. False when the room has no such thing; an address when
     * the way was open and this is where it is.
     */
    async touch(
      visitor: DoorVisitor,
      roomPath: string,
      area: string,
    ): Promise<false | { url?: string }> {
      const played = await loadPlayedCharacter(db, visitor.id);
      // Two people touching at once take turns, so neither touch is lost.
      const reached = await db.transaction(async (tx) => {
        const [found] = await tx
          .select({ door: schema.doors, secret: schema.doorSecrets, open: standsOpen })
          .from(schema.doorSecrets)
          .innerJoin(schema.doors, inRoom(roomPath))
          .limit(1)
          .for("update", { of: schema.doorSecrets });
        if (!found) return null;
        const { door, secret, open } = found;
        const set = (state: Partial<DoorSecret> | { touchedAt: ReturnType<typeof sql> }) =>
          tx.update(schema.doorSecrets).set(state).where(eq(schema.doorSecrets.doorId, door.id));
        const forget = { touchedBy: null, touched: 0 };

        if (secret.lights.some((light) => light.area === area)) {
          const out = new Set(secret.lightsOut);
          if (!out.delete(area)) out.add(area);
          await set({ ...forget, lightsOut: [...out] });
          return { door, way: "nothing" as const };
        }
        if (!secret.panels.includes(area)) return null;
        if (open) return { door, way: area === door.areaName ? ("through" as const) : "nothing" };

        const right = secret.lights.every(
          (light) => secret.leaveLit.includes(light.area) !== secret.lightsOut.includes(light.area),
        );
        if (!right || !played || area !== door.areaName) {
          await set(forget);
          return { door, way: "nothing" as const };
        }
        const [{ again } = { again: false }] = await tx
          .select({
            again: sql<boolean>`coalesce(${schema.doorSecrets.touchedAt} > now() - ${`${TOUCH_SECONDS} seconds`}::interval, false)`,
          })
          .from(schema.doorSecrets)
          .where(eq(schema.doorSecrets.doorId, door.id));
        const touched = again && secret.touchedBy === played.id ? secret.touched + 1 : 1;
        const enough = touched >= secret.touches;
        await set(
          enough ? forget : { touchedBy: played.id, touched, touchedAt: sql`clock_timestamp()` },
        );
        return { door, way: enough ? ("solved" as const) : ("nothing" as const) };
      });
      if (!reached) return false;
      const { door, way } = reached;
      if (!played || way === "nothing") return {};

      if (way === "through") {
        if (!door.targetPath) return {};
        await note(db, door.id, played.id, "opened", "The way stood open");
        await givePass(db, played.id, door.targetPath);
        return { url: wayIn(door.targetPath, door).url };
      }
      const how = door.opensFor.length
        ? await doors.mayOpen(visitor, played, door)
        : "Worked it out";
      await note(db, door.id, played.id, how ? "opened" : "refused", how ?? "Had it right");
      if (how) await setOpen(db, door.id, true);
      return {};
    },
  };
}
