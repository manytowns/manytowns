import { halls } from "../../gallery/index.ts";
import { standardRoom } from "../../gallery/standard-room.ts";
import { MARKER_TILE, MAT_TILE, SYNTHETIC_PACK } from "../../synthetic-pack.ts";
import { LPCR_BUILDING_KIT, LPCR_ROOF, LPCR_WALL } from "../../../packs/lpc-revised.ts";
import { PROPS } from "../../../packs/prop-prefabs.ts";
import type { TmjMap } from "../../tmj.ts";
import type { WamEntityCollection, WamFile } from "../../wam.ts";
import { areaProps, buildWam } from "../../wam.ts";
import { stampText } from "./text.ts";

/**
 * THE ZOO LOBBY: a hub room with one door per gallery hall, so
 * the halls are reachable by walking rather than typing URLs. Doors run
 * along the north wall (one small building each), labeled by a WAM area
 * named for its hall. Exits back to the module lobby.
 */
export function buildZooLobby(options: {
  backUrl: string;
  entityCollections: readonly WamEntityCollection[];
}): {
  tmj: TmjMap;
  wam: WamFile;
} {
  const list = halls();
  // slot wide enough for the longest hall name printed above its building
  const longest = Math.max(...list.map((n) => n.length), 6);
  const perDoor = longest + 2;
  const W = Math.max(20, 4 + list.length * perDoor);
  const H = 15;
  const room = standardRoom(W, H);
  room.setMapProperty("mapName", "The Zoo");
  room.setMapProperty(
    "mapDescription",
    "Composition zoo — a door per hall of visual unit-test bays.",
  );
  room.setMapProperty(
    "mapCopyright",
    "Tiles: LPC Revised (OGA-BY 3.0); bluecarrot16 LPC compilations " +
      "(CC-BY-SA elected) — credits in ATTRIBUTION.md",
  );

  const areas: Parameters<typeof buildWam>[0]["areas"] = [];
  const mat = room.gid(SYNTHETIC_PACK.name, MAT_TILE);
  list.forEach((hall, i) => {
    const doorX = 4 + i * perDoor;
    room.stampWangBuilding(LPCR_BUILDING_KIT, doorX - 1, 7, 4, {
      facadeRows: 3,
      roofRows: 3,
      wallColor: LPCR_WALL["Gray Brick w/Shadow"]!,
      roofColor: LPCR_ROOF["Brown Flat Roof"]!,
      door: { prefab: PROPS.DOOR_PANEL_BROWN!, col: 1 },
    });
    // hall NAME above the building (row 1, over the roof); a door mat marks
    // the walkable entrance in front of the door
    const nameX = doorX + 1 - Math.ceil(hall.length / 2);
    stampText(room, "deco", Math.max(1, nameX), 1, hall);
    room.layer("deco").set(doorX, 8, mat);
    areas.push({
      name: `to-${hall}`,
      tiles: { x: doorX, y: 8, width: 1, height: 1 },
      properties: [areaProps.exit(`./${hall}.wam`)],
    });
  });

  room.collideOutline(0, 0, W, H);
  const start = room.addTileLayer("start");
  const markerGid = room.gid(SYNTHETIC_PACK.name, MARKER_TILE);
  start.set(Math.floor(W / 2), H - 3, markerGid);
  start.set(Math.floor(W / 2) + 1, H - 3, markerGid);

  // mark the back exit visibly
  room.layer("deco").set(1, H - 2, mat);
  room.layer("deco").set(2, H - 2, mat);
  stampText(room, "deco", 1, H - 4, "EXIT");
  areas.push({
    name: "door-to-back",
    tiles: { x: 1, y: H - 2, width: 2, height: 1 },
    properties: [areaProps.exit(options.backUrl)],
  });

  const tmj = room.build();
  const wam = buildWam({
    mapUrl: "./lobby.tmj",
    name: "The Zoo",
    description: "Composition zoo — pick a hall.",
    entityCollections: options.entityCollections,
    areas,
  });
  return { tmj, wam };
}
