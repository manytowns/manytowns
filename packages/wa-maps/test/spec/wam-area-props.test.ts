import { describe, expect, it } from "vitest";
import { STAFF_OWNED_AREA_PROPERTY_TYPES, areaProps, buildWam } from "../../src/wam.ts";

describe("compiler/staff scripted-area ownership", () => {
  it("keeps focus and group-control presentation staff-owned", () => {
    expect(STAFF_OWNED_AREA_PROPERTY_TYPES).toEqual(["focusable", "silent"]);
  });

  it.each(STAFF_OWNED_AREA_PROPERTY_TYPES)(
    "rejects compiler-authored %s properties at the WAM emitter boundary",
    (type) => {
      expect(() =>
        buildWam({
          mapUrl: "./room.tmj",
          name: "Room",
          entityCollections: [],
          areas: [
            {
              name: "editor-owned-zone",
              tiles: { x: 1, y: 1, width: 2, height: 2 },
              properties: [
                (areaName: string, index: number) => ({
                  id: `${areaName}-${index}`,
                  type,
                }),
              ],
            },
          ],
        }),
      ).toThrow(`compiler area "editor-owned-zone" cannot emit staff-owned ${type} properties`);
    },
  );

  it("continues to emit topology and required integration properties", () => {
    const wam = buildWam({
      mapUrl: "./room.tmj",
      name: "Room",
      entityCollections: [],
      areas: [
        {
          name: "door",
          tiles: { x: 0, y: 0, width: 1, height: 1 },
          properties: [areaProps.exit("./next.wam", "arrival")],
        },
        {
          name: "meeting",
          tiles: { x: 2, y: 2, width: 2, height: 2 },
          properties: [areaProps.jitsi("staff-meeting")],
        },
      ],
    });

    expect(wam.areas.map((area) => area.properties.map(({ type }) => type))).toEqual([
      ["exit"],
      ["jitsiRoomProperty"],
    ]);
  });
});
