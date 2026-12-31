import { ALL_AROUND, type GameProps } from "../../src/game-props.ts";

export const TEST_ROOM_PLAIN = "town-tile";
export const TEST_ROOM_FLOOR = "town-paving";
export const TEST_ROOM_WALL = "town-panels";

const whole = (row: number) =>
  ALL_AROUND.map((around, index) => ({
    x: index % 16,
    y: row + Math.floor(index / 16),
    around,
  }));

/** Neutral material identities and geometry; no source art or game setting. */
export const TEST_ROOM_PROPS: GameProps = {
  game: "town",
  catalog: [
    {
      folder: "tiles",
      title: "Test tiles",
      vendor: "Test fixture",
      originUrls: ["https://example.com/tiles"],
      license: ["CC0-1.0"],
      electedLicense: "CC0-1.0",
      licenseEvidence: "https://example.com/tiles",
      shippable: true,
      committable: true,
      camera: "lpc",
      categories: ["floors", "walls"],
      wang: "hand-authored-ts",
      status: "active-lpc",
      utilized: true,
      authors: ["Test fixture"],
    },
  ],
  sheets: [],
  grounds: [
    {
      image: "tiles/room.png",
      packName: "props-town-room",
      retone: "none",
      copyright: "Drawn for this test",
      columns: 16,
      rows: 10,
      grounds: { ROOM_TILE: { x: 0, y: 9, w: 2, h: 1 } },
      joining: {
        ROOM_PAVING: { tiles: whole(0) },
        ROOM_CEILING: { tiles: whole(3), covers: true },
        ROOM_FACE: { tiles: whole(6), builds: true },
      },
    },
  ],
  roomMaterials: {
    floors: [
      { id: TEST_ROOM_PLAIN, name: "Tile", ground: "ROOM_TILE" },
      { id: TEST_ROOM_FLOOR, name: "Paving", ground: "ROOM_PAVING" },
    ],
    walls: [
      {
        id: TEST_ROOM_WALL,
        name: "Panels",
        ceiling: "ROOM_CEILING",
        face: "ROOM_FACE",
      },
    ],
  },
};
