import { describe, expect, it } from "vitest";
import {
  mapProjection,
  markerLabels,
  markersInRegion,
  playerPoint,
  regionForPlace,
} from "../src/chat/rp-map.ts";
import type { NavigationMapView, NavigationRegion } from "../src/navigation.ts";

const town: NavigationRegion = {
  id: "town",
  name: "Town",
  room: "maps/town/main.wam",
  bounds: { x: 0, y: 0, width: 1000, height: 600 },
};
const mill: NavigationRegion = {
  id: "mill",
  name: "Mill",
  room: "maps/town/mill.wam",
  bounds: { x: 0, y: 0, width: 200, height: 200 },
};
const view: NavigationMapView = {
  title: "Town",
  regions: [town, mill],
  places: [
    {
      id: "mill",
      name: "Mill",
      called: "the mill",
      about: "A place to grind grain.",
      room: mill.room,
      spots: [
        { room: town.room, box: { x: 600, y: 300, width: 40, height: 20 } },
        { room: town.room, box: { x: 600, y: 300, width: 40, height: 20 } },
        { room: mill.room, box: { x: 80, y: 100, width: 20, height: 40 } },
      ],
    },
    {
      id: "well",
      name: "Well",
      called: "the well",
      about: "",
      room: town.room,
      spots: [{ room: town.room }],
    },
    {
      id: "gate",
      name: "Gate",
      called: "the gate",
      about: "",
      room: town.room,
      spots: [{ room: town.room, box: { x: 20, y: 0, width: 20, height: 20 } }],
    },
  ],
  here: { room: town.room, region: town.id },
};

describe("map locations", () => {
  it("marks box centers only in the chosen room, keeping the list's place numbers", () => {
    expect(markersInRegion(view.places, town)).toEqual([
      { placeId: "mill", number: 1, point: { x: 620, y: 310 } },
      { placeId: "gate", number: 3, point: { x: 30, y: 10 } },
    ]);
    expect(markersInRegion(view.places, mill)).toEqual([
      { placeId: "mill", number: 1, point: { x: 90, y: 120 } },
    ]);
  });

  it("keeps unmarked places selectable without inventing a coordinate", () => {
    expect(regionForPlace(view, "well")).toBeUndefined();
    expect(regionForPlace(view, "mill")).toEqual(town);
    expect(regionForPlace(view, "mill", mill.id)).toEqual(mill);
    expect(regionForPlace(view, "gate", mill.id)).toEqual(town);
    expect(regionForPlace(view, "missing")).toBeUndefined();
  });

  it("shows a live position only on its canonical room", () => {
    const at = { x: 310, y: 240 };
    expect(playerPoint(view, town, at)).toEqual(at);
    expect(playerPoint(view, mill, at)).toBeNull();
    expect(playerPoint(view, town, null)).toBeNull();
    expect(playerPoint(view, town, { x: NaN, y: 4 })).toBeNull();
    expect(playerPoint({ ...view, here: { room: null, region: null } }, town, at)).toBeNull();
  });
});

describe("map projection", () => {
  it("keeps distances proportional and both axes pointed in the room's direction", () => {
    const project = mapProjection(town.bounds, []);
    const a = project({ x: 0, y: 0 });
    const b = project({ x: 100, y: 100 });
    expect(b.x).toBeGreaterThan(a.x);
    expect(b.y).toBeGreaterThan(a.y);
    expect(b.x - a.x).toBeCloseTo(b.y - a.y);
  });

  it("expands to include a known position outside public entrance bounds", () => {
    const far = { x: -400, y: 900 };
    const project = mapProjection(town.bounds, [far]);
    for (const point of [far, { x: 0, y: 0 }, { x: 1000, y: 600 }]) {
      const at = project(point);
      expect(at.x).toBeGreaterThanOrEqual(40);
      expect(at.x).toBeLessThanOrEqual(600);
      expect(at.y).toBeGreaterThanOrEqual(40);
      expect(at.y).toBeLessThanOrEqual(360);
    }
  });

  it("keeps clustered labels apart and in view without changing entrance coordinates", () => {
    const points = Array.from({ length: 12 }, () => ({ x: 40, y: 40 }));
    const labels = markerLabels(points);
    expect(points.every(({ x, y }) => x === 40 && y === 40)).toBe(true);
    for (const [index, label] of labels.entries()) {
      expect(label.x).toBeGreaterThanOrEqual(24);
      expect(label.x).toBeLessThanOrEqual(616);
      expect(label.y).toBeGreaterThanOrEqual(24);
      expect(label.y).toBeLessThanOrEqual(376);
      for (const other of labels.slice(0, index)) {
        expect(Math.hypot(label.x - other.x, label.y - other.y)).toBeGreaterThanOrEqual(48);
      }
    }
  });
});
