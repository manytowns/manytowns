import { describe, expect, it } from "vitest";
import {
  defaultNavigationMap,
  navigationMapView,
  type NavigationMapData,
} from "../src/navigation.ts";
import type { Place, PlacesHere } from "../src/registry/places.ts";

const town = "maps/town.wam";
const mill = "maps/interiors/mill.wam";
const place: Place = {
  id: "mill",
  name: "The mill",
  called: "the mill",
  about: "Beside the water.",
  room: mill,
  spots: [{ room: town, box: { x: 400, y: 200, width: 64, height: 32 } }, { room: mill }],
};
const known: PlacesHere = { town: "Town", places: [place] };

describe("navigation map", () => {
  it("derives a schematic only from the filtered Travel places and their public boxes", () => {
    const result = navigationMapView(known, town);
    expect(result).toEqual({
      title: "Town",
      regions: [
        { id: town, name: "Town", room: town, bounds: { x: 336, y: 136, width: 192, height: 160 } },
      ],
      places: [place],
      here: { room: town, region: town },
    });
    expect(result).not.toHaveProperty("objective");
    // No interior map geometry is inferred from a destination without a box.
    expect(result.regions.some((region) => region.room === mill)).toBe(false);
  });

  it("handles an empty town and unknown room without inventing a location", () => {
    expect(navigationMapView({ town: null, places: [] }, null)).toEqual({
      title: "Map",
      regions: [],
      places: [],
      here: { room: null, region: null },
    });
    expect(defaultNavigationMap({ town: "Town", places: [] }, town).regions).toEqual([
      { id: town, name: "Town", room: town, bounds: { x: 0, y: 0, width: 1024, height: 768 } },
    ]);
  });

  it("keeps unmarked destinations in the list and labels the current interior", () => {
    const result = navigationMapView(known, mill);
    expect(result.here).toEqual({ room: mill, region: mill });
    expect(result.regions[0]?.name).toBe("The mill");
    expect(result.places).toEqual([place]);
  });

  it("accepts a server-curated public map and an objective referring to one of its places", () => {
    const supplied: NavigationMapData = {
      title: "Around town",
      places: [place],
      regions: [
        {
          id: "town",
          name: "Town",
          room: town,
          bounds: { x: 0, y: 0, width: 1000, height: 800 },
          paths: [
            {
              points: [
                { x: 20, y: 30 },
                { x: 90, y: 30 },
              ],
            },
          ],
        },
      ],
      objective: { label: "Meet the cook", placeId: "mill" },
    };
    expect(navigationMapView(known, town, supplied)).toEqual({
      ...supplied,
      here: { room: town, region: "town" },
    });
  });

  it("drops the entire objective when its destination is absent", () => {
    const result = navigationMapView(known, town, {
      ...defaultNavigationMap(known, town),
      objective: { label: "A destination the player has not found", placeId: "unknown" },
    });
    expect(result).not.toHaveProperty("objective");
    expect(JSON.stringify(result)).not.toContain("A destination the player has not found");
  });

  it("reconstructs the wire shape and rejects malformed paths, rooms, bounds and duplicate ids", () => {
    const region = {
      id: "town",
      name: "Town",
      room: town,
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      paths: [
        {
          points: [
            { x: 0, y: 0 },
            { x: Infinity, y: 1 },
          ],
        },
      ],
      secret: "discarded",
    };
    const malformed = {
      title: "Town",
      regions: [
        region,
        region,
        { ...region, id: "bad-room", room: "maps/../hidden.wam" },
        { ...region, id: "bad-box", bounds: { x: 0, y: 0, width: -1, height: 1 } },
      ],
      places: [
        { ...place, secret: "discarded" },
        place,
        { ...place, id: "bad-room", room: "https://example.com/maps/town.wam" },
        {
          ...place,
          id: "bad-spot",
          spots: [{ room: town, box: { x: NaN, y: 1, width: 1, height: 1 } }],
        },
      ],
      here: { room: "maps/other.wam", region: "other" },
      objective: { label: "Unknown", placeId: "bad-spot" },
      secret: "discarded",
    } as unknown as NavigationMapData;
    expect(navigationMapView(known, town, malformed)).toEqual({
      title: "Town",
      regions: [{ id: "town", name: "Town", room: town, bounds: region.bounds }],
      places: [place],
      here: { room: town, region: "town" },
    });
  });

  it("bounds response size and drops non-finite or oversized geometry", () => {
    const result = navigationMapView(known, town, {
      title: "Town",
      regions: Array.from({ length: 40 }, (_, index) => ({
        id: String(index),
        name: "Town",
        room: town,
        bounds: { x: 0, y: 0, width: 1024, height: 768 },
      })),
      places: Array.from({ length: 600 }, (_, index) => ({ ...place, id: String(index) })),
    });
    expect(result.regions).toHaveLength(32);
    expect(result.places).toHaveLength(512);
    expect(
      navigationMapView(known, town, {
        title: "Town",
        regions: [
          { id: "bad", name: "Town", room: town, bounds: { x: 0, y: 0, width: 1e20, height: 1 } },
        ],
        places: [],
      }).regions,
    ).toEqual([]);
  });

  it("requires explicit published-background approval and drops game-supplied picture details", () => {
    const region = defaultNavigationMap(known, town).regions[0]!;
    const result = navigationMapView(known, town, {
      title: "Town",
      places: [place],
      regions: [
        {
          ...region,
          background: "published",
          picture: { url: "https://example.com/private.png" },
          pictureProblem: "Untrusted picture details",
        },
        { ...region, id: "another", background: true },
      ],
    } as unknown as NavigationMapData);
    expect(result.regions).toEqual([
      { ...region, background: "published" },
      { ...region, id: "another" },
    ]);
    expect(defaultNavigationMap(known, town).regions[0]).not.toHaveProperty("background");
  });
});
