/** A public map. Its places come from the same visible places as Travel. */
import type { Place, PlacesHere, PlaceSpot } from "./registry/places.ts";
import { isCanonicalRoomStoragePath } from "./registry/room-path.ts";

export interface NavigationPoint {
  x: number;
  y: number;
}

export interface NavigationRegion {
  id: string;
  name: string;
  /** Canonical map path, after the game's rooms.mapOf has resolved any visitor copy. */
  room: string;
  /** All geometry uses the room's pixels. */
  bounds: { x: number; y: number; width: number; height: number };
  /** Optional public roads or other lines. Never supply hidden room geometry. */
  paths?: { points: NavigationPoint[] }[];
  /** Explicit approval to show this whole public outdoor room to this session. */
  background?: "published";
}

/** Added by the engine after checking approval and rendering the published map. */
export interface NavigationPicture {
  url: string;
  version: string;
  width: number;
  height: number;
  /** Room-pixel origin and extent of the picture, before downsampling. */
  bounds: NavigationRegion["bounds"];
}

export interface NavigationRegionView extends NavigationRegion {
  picture?: NavigationPicture;
  pictureProblem?: string;
}

/** Everything here must already be safe for this session to read. */
export interface NavigationMapData {
  title: string;
  regions: NavigationRegion[];
  /** The ordinary Travel/lead shape. A boxed spot is marked at its center. */
  places: Place[];
  /** Omit this when the game has no known destination for this player. */
  objective?: { label: string; placeId: string };
}

export interface NavigationMapView extends Omit<NavigationMapData, "regions"> {
  regions: NavigationRegionView[];
  here: { room: string | null; region: string | null };
}

const LIMIT = 10_000_000;
const MAX_REGIONS = 32;
const MAX_PLACES = 512;
const MAX_SPOTS = 64;
const MAX_PATHS = 32;
const MAX_POINTS = 128;
const PADDING = 64;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown, length = 1000): string | undefined {
  return typeof value === "string" && value.length <= length ? value : undefined;
}

function word(value: unknown): string | undefined {
  const found = text(value, 200)?.trim();
  return found || undefined;
}

function coordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= LIMIT;
}

function roomPath(value: unknown): value is string {
  return typeof value === "string" && isCanonicalRoomStoragePath(value);
}

function box(value: unknown, allowEmpty = true): PlaceSpot["box"] | undefined {
  const found = record(value);
  if (!found) return undefined;
  const { x, y, width, height } = found;
  if (
    !coordinate(x) ||
    !coordinate(y) ||
    !coordinate(width) ||
    !coordinate(height) ||
    width < (allowEmpty ? 0 : Number.MIN_VALUE) ||
    height < (allowEmpty ? 0 : Number.MIN_VALUE) ||
    !coordinate(x + width) ||
    !coordinate(y + height)
  ) {
    return undefined;
  }
  return { x, y, width, height };
}

function placesOf(value: unknown): Place[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.slice(0, MAX_PLACES).flatMap((item) => {
    const found = record(item);
    if (!found) return [];
    const id = word(found.id);
    const name = word(found.name);
    const called = word(found.called);
    const about = text(found.about);
    if (!id || seen.has(id) || !name || !called || about === undefined || !roomPath(found.room)) {
      return [];
    }
    const spots: PlaceSpot[] = (Array.isArray(found.spots) ? found.spots : [])
      .slice(0, MAX_SPOTS)
      .flatMap((item) => {
        const spot = record(item);
        if (!spot || !roomPath(spot.room)) return [];
        if (spot.box === undefined) return [{ room: spot.room }];
        const bounds = box(spot.box);
        return bounds ? [{ room: spot.room, box: bounds }] : [];
      });
    if (!spots.length) return [];
    seen.add(id);
    return [{ id, name, called, about, room: found.room, spots }];
  });
}

function regionsOf(value: unknown): NavigationRegion[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.slice(0, MAX_REGIONS).flatMap((item) => {
    const found = record(item);
    if (!found) return [];
    const id = word(found.id);
    const name = word(found.name);
    const bounds = box(found.bounds, false);
    if (!id || seen.has(id) || !name || !bounds || !roomPath(found.room)) return [];
    const paths = (Array.isArray(found.paths) ? found.paths : [])
      .slice(0, MAX_PATHS)
      .flatMap((item) => {
        const path = record(item);
        if (!path || !Array.isArray(path.points) || path.points.length > MAX_POINTS) return [];
        const points: NavigationPoint[] = path.points.flatMap((item) => {
          const point = record(item);
          return point && coordinate(point.x) && coordinate(point.y)
            ? [{ x: point.x, y: point.y }]
            : [];
        });
        return points.length >= 2 && points.length === path.points.length ? [{ points }] : [];
      });
    seen.add(id);
    return [
      {
        id,
        name,
        room: found.room,
        bounds,
        ...(paths.length ? { paths } : {}),
        ...(found.background === "published" ? { background: "published" as const } : {}),
      },
    ];
  });
}

function boundsFor(places: Place[], room: string): NavigationRegion["bounds"] {
  const boxes = places.flatMap(({ spots }) =>
    spots.flatMap((spot) => (spot.room === room && spot.box ? [spot.box] : [])),
  );
  if (!boxes.length) return { x: 0, y: 0, width: 1024, height: 768 };
  const left = Math.max(-LIMIT, Math.min(...boxes.map(({ x }) => x)) - PADDING);
  const top = Math.max(-LIMIT, Math.min(...boxes.map(({ y }) => y)) - PADDING);
  const right = Math.min(LIMIT, Math.max(...boxes.map(({ x, width }) => x + width)) + PADDING);
  const bottom = Math.min(LIMIT, Math.max(...boxes.map(({ y, height }) => y + height)) + PADDING);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** No map file is read: hidden geometry and somebody else's home cannot become map marks. */
export function defaultNavigationMap(known: PlacesHere, room: string | null): NavigationMapData {
  const places = placesOf(known.places);
  const rooms = new Set<string>(room && roomPath(room) ? [room] : []);
  for (const place of places) {
    for (const spot of place.spots) {
      if (spot.box && rooms.size < MAX_REGIONS) rooms.add(spot.room);
    }
  }
  const regions = [...rooms].map((path, index) => ({
    id: path,
    name:
      places.find((place) => place.room === path)?.name ??
      (index === 0 ? word(known.town) : undefined) ??
      `Area ${index + 1}`,
    room: path,
    bounds: boundsFor(places, path),
  }));
  return { title: word(known.town) ?? "Map", regions, places };
}

/** Reconstruct the wire shape; ignore malformed geometry and unknown objectives. */
export function navigationMapView(
  known: PlacesHere,
  room: string | null,
  supplied?: NavigationMapData | null,
): NavigationMapView {
  const source = record(supplied) ?? defaultNavigationMap(known, room);
  const places = placesOf(source.places);
  const regions = regionsOf(source.regions);
  const objective = record(source.objective);
  const label = objective && word(objective.label);
  const placeId = objective && word(objective.placeId);
  const current = room && roomPath(room) ? room : null;
  return {
    title: word(source.title) ?? "Map",
    regions,
    places,
    here: { room: current, region: regions.find((region) => region.room === current)?.id ?? null },
    ...(label && placeId && places.some((place) => place.id === placeId)
      ? { objective: { label, placeId } }
      : {}),
  };
}
