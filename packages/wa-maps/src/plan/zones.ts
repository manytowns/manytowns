/**
 * What the ground is for (its zone) and what is heard there (its sound). Either can be
 * there without the other. The Maps page sets both, so nobody has to know the names the
 * game goes by. Those must agree with whoever reads them: the stage (src/stage.ts), the
 * room scripts (client/) and the sounds (src/room-sounds.ts). A game brings zones of its own
 * (GameRooms.zones).
 */
import { STAGE_AREA, STAGE_CROWD_AREA } from "../stage.ts";
import { overlap } from "./edit.ts";
import type { Concern } from "./edit.ts";
import { OUTDOORS, type MapPlan, type PlanArea, type PlanRect } from "./map-plan.ts";

export interface Zone {
  /** The names it goes by, one for each a place can have. */
  names: readonly string[];
  /** What staff call it. */
  label: string;
  /** A line drawing, 24 by 24. */
  icon?: string;
  about: string;
  /** What players read about it on the map. Nothing: it is not on theirs. */
  forPlayers?: string;
  /** The zones of a game's rules, or something the engine has people do. */
  group: "rules" | "play";
  /** What the room script offers to do here, on the game's own page for it. */
  work?: string;
  /** A name its spots had in older saved maps. */
  was?: string;
  /** Drawn over a lot of ground, not round one thing. */
  wide?: boolean;
}

/** The most of one zone a place can have: the room script listens for each by name. */
const MOST = 9;
export const numbered = (name: string, join = " ", most = MOST): string[] =>
  Array.from({ length: most }, (_, i) => (i ? `${name}${join}${i + 1}` : name));

/** What the room script listens for (client/papers-script.ts). */
export const POST_OFFICES = numbered("post-office", "-", 4);

/** What the engine has people do somewhere, in any game. */
const ENGINE_ZONES: readonly Zone[] = [
  {
    names: [STAGE_AREA],
    label: "Stage",
    icon: "M3 19h18M5 19v-4h14v4M12 4a2 2 0 0 1 2 2v3a2 2 0 0 1-4 0V6a2 2 0 0 1 2-2zM8 9a4 4 0 0 0 8 0M12 13v2",
    about:
      "Whoever stands here is heard all over the crowd. Staff beside it can choose who speaks.",
    forPlayers: "Everybody in the crowd hears you",
    group: "play",
  },
  {
    names: [STAGE_CROWD_AREA],
    label: "Crowd",
    icon: "M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 20v-2a6 6 0 0 1 12 0v2M5 11a2 2 0 1 1 1-3.700M19 11a2 2 0 1 0-1-3.700M2 18a4 4 0 0 1 3-4M22 18a4 4 0 0 0-3-4",
    about: "Everybody here hears the stage.",
    group: "play",
    wide: true,
  },
  {
    names: numbered("game-table", "-", 4),
    label: "Game table",
    icon: "M5 5h8v12H5zM13 7l6 1.6-3 11-7-1.900M9 9l1.8 2.200L9 13.400l-1.8-2.200z",
    about: "Players here can sit down to a game. Draw it a tile past the table on each side.",
    forPlayers: "Sit down to a game",
    group: "play",
  },
  {
    names: POST_OFFICES,
    label: "Post Office",
    about: "Players mail letters here, and keep papers in a box of their own.",
    forPlayers: "Letters and mailboxes",
    group: "play",
  },
];

let zones = ENGINE_ZONES;

/** Every zone staff can draw, the game's first. */
export const allZones = (): readonly Zone[] => zones;

/**
 * Say what zones the game of this process has: once, where the game is put in. The Maps page
 * does it in the browser too (StudioConfig.zones).
 */
export function setGameZones(own: readonly Zone[]): void {
  zones = [...own, ...ENGINE_ZONES];
}

/** Every name a zone with work to do can have, with what is done there. */
export const workZones = (of: readonly Zone[]): [name: string, work: string][] =>
  of.flatMap(({ names, work }) =>
    work ? names.map((name): [string, string] => [name, work]) : [],
  );

export interface AreaSound {
  /** Also the name it goes by in the game: src/room-sounds.ts. */
  id: string;
  label: string;
  /** Rings voices back, where the others play a sound of their own. */
  echo?: boolean;
  /** Tiles past its edge at which it has faded away. An echo stops there. */
  carries?: number;
}

/** For the list on the Maps page. The tavern murmur is left out: it could pass for real people. */
export const AREA_SOUNDS: readonly AreaSound[] = [
  { id: "sound-fire", label: "Fire crackle", carries: 6 },
  { id: "sound-generator", label: "Generator hum", carries: 9 },
  { id: "sound-radio", label: "Radio", carries: 12 },
  { id: "echo-hall", label: "Big hall", echo: true },
  { id: "echo-chapel", label: "Stone chapel", echo: true },
  { id: "echo-mine", label: "Mine", echo: true },
];

/** Doors, arrivals and homes are not zones, whatever they are called. */
const isPlain = (area: PlanArea): boolean =>
  !(area.exit || area.lock || area.arrive || area.claim || area.touch);

export const zoneOf = (area: PlanArea): Zone | undefined =>
  isPlain(area) ? zones.find(({ names }) => names.includes(area.name)) : undefined;

const ownSound = ({ name }: PlanArea): AreaSound | undefined =>
  AREA_SOUNDS.find(({ id }) => name === id || name.replace(/-\d+$/u, "") === id);

export const soundOf = (area: PlanArea): AreaSound | undefined =>
  isPlain(area) ? (AREA_SOUNDS.find(({ id }) => id === area.sound) ?? ownSound(area)) : undefined;

/** There for its zone or its sound alone, so it has no name of its own to keep. */
export const isUnnamed = (area: PlanArea): boolean =>
  Boolean(zoneOf(area)) || (isPlain(area) && Boolean(ownSound(area)));

/** Plays from where it is, whether or not anybody can stand there. */
export const isHeardOnly = (area: PlanArea): boolean =>
  !zoneOf(area) && isUnnamed(area) && !soundOf(area)?.echo;

/** Lies under whatever stands on it. */
export const isWide = (area: PlanArea): boolean => {
  const zone = zoneOf(area);
  return zone ? Boolean(zone.wide) : Boolean(isUnnamed(area) && soundOf(area)?.echo);
};

/** What staff know a spot by: "Game table 2" for game-table-2, with what is heard there. */
export function areaTitle(area: PlanArea): string {
  const zone = zoneOf(area);
  const sound = soundOf(area);
  const heard = sound && (sound.echo ? `${sound.label} echo` : sound.label);
  const nth = zone?.names.indexOf(area.name) ?? 0;
  const known = zone ? (nth ? `${zone.label} ${nth + 1}` : zone.label) : area.name;
  if (!heard) return known;
  return zone || !isUnnamed(area) ? `${known} + ${heard}` : heard;
}

export type Drawn = { areas: PlanArea[]; index: number; moved: boolean; gone?: string };

/**
 * Put a zone, a sound or both over `rect`: in place of the area at `instead`, or as a new
 * one. A stage moves, since a place has only one. Null when there are enough of the zone.
 * A tile has one echo, so a new one takes the place of those it is drawn over.
 */
export function drawZone(
  areas: readonly PlanArea[],
  zone: Zone | undefined,
  sound: AreaSound | undefined,
  rect: PlanRect,
  instead?: number,
): Drawn | null {
  const old = instead === undefined ? undefined : areas[instead];
  const only = zone?.names.length === 1 ? zone.names[0] : undefined;
  const at = old ?? (only && areas.find((area) => area.name === only && zoneOf(area)));
  const taken = new Set(areas.filter((area) => area !== at).map(({ name }) => name));
  const names = zone?.names ?? (sound ? numbered(sound.id, "-", areas.length + 1) : []);
  const name = at && names.includes(at.name) ? at.name : names.find((free) => !taken.has(free));
  if (!name) return null;
  const { x, y, w, h } = rect;
  const drawn: PlanArea = { name, x, y, w, h, ...(zone && sound ? { sound: sound.id } : {}) };
  const quiet = (area: PlanArea) =>
    area !== at && sound?.echo && soundOf(area)?.echo && overlap(area, rect);
  const gone = areas.find(quiet);
  const left = areas.flatMap((area): PlanArea[] => {
    if (area === at) return [drawn];
    if (!quiet(area)) return [area];
    const { sound: _, ...rest } = area;
    return area.sound ? [rest] : [];
  });
  const next = at ? left : [...left, drawn];
  return {
    areas: next,
    index: next.indexOf(drawn),
    moved: Boolean(at),
    ...(gone ? { gone: `${soundOf(gone)!.label} echo` } : {}),
  };
}

/** Spots of an older saved map by a name a zone had: each is that zone now, unless it is in one. */
export function withZoneNames(areas: readonly PlanArea[]): PlanArea[] {
  return areas.reduce<PlanArea[]>(
    (kept, area) => {
      const zone = isPlain(area) ? zones.find(({ was }) => was === area.name) : undefined;
      if (!zone) return kept;
      const rest = kept.filter((one) => one !== area);
      const isIn = rest.some((one) => zoneOf(one) === zone && overlap(one, area));
      const name = zone.names.find((free) => !rest.some((one) => one.name === free));
      return isIn || !name ? rest : kept.map((one) => (one === area ? { ...area, name } : one));
    },
    [...areas],
  );
}

/**
 * The areas the game is given: a sound over a zone is an area of its own there. The plan's own
 * are passed on as they are, since a door is told from the others by which one it is.
 */
export function builtAreas(areas: readonly PlanArea[]): PlanArea[] {
  const taken = new Set(areas.map(({ name }) => name));
  return areas.flatMap((area): PlanArea[] => {
    const heard = area.sound && soundOf(area);
    if (!heard) return [area];
    const name = numbered(heard.id, "-", taken.size + 1).find((free) => !taken.has(free))!;
    taken.add(name);
    return [area, { name, x: area.x, y: area.y, w: area.w, h: area.h }];
  });
}

/** Half a stage does nothing: worth saying, though the map can go in the game. */
export function zoneNotes(plan: MapPlan): Concern[] {
  const places = [{ key: OUTDOORS, areas: plan.areas }, ...plan.rooms];
  return places.flatMap(({ key, areas }) => {
    const note = (text: string, { x, y }: PlanArea): Concern => ({
      text,
      at: { x, y },
      ...(key === OUTDOORS ? {} : { room: key }),
    });
    const named = (name: string) => areas.find((area) => area.name === name && zoneOf(area));
    const all = (label: string) => areas.filter((area) => zoneOf(area)?.label === label);
    const tables = all("Game table");
    const notes = tables.flatMap((a, i) =>
      tables
        .slice(i + 1)
        .filter((b) => overlap(a, b))
        .map((b) =>
          note(`${areaTitle(a)} and ${areaTitle(b)} overlap. Leave a gap between them.`, b),
        ),
    );
    const [stage, crowd] = [named(STAGE_AREA), named(STAGE_CROWD_AREA)];
    if (stage && !crowd)
      notes.push(
        note("The stage has no crowd, so it carries no further than anywhere else.", stage),
      );
    if (crowd && !stage) notes.push(note("There is a crowd, but no stage for it to hear.", crowd));
    return notes;
  });
}

/** How far in front a spot is when somebody clicks: these lie under whatever stands on them. */
export function spotRow(area: PlanArea): number {
  if (!isUnnamed(area)) return 1000;
  return isWide(area) ? -5 : -4;
}
