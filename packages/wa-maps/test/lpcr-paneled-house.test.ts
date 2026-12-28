import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import {
  LPCR_PANELED_HOUSE_BINDING,
  PACK_LPCR_PANELED_HOUSE,
} from "../packs/lpcr-paneled-house.ts";
import { RoomBuilder } from "../src/builder.ts";
import {
  paintMaterializedStaticExteriorV1,
  planMaterializedStaticExteriorV1,
} from "../src/exteriors/materialized-static-exterior.ts";
import {
  cellMaskFromPoints,
  type CellMaskFrameV1,
  type TilePointV1,
} from "../src/spec/cell-mask.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import type { TmjMap, TmjTileLayer } from "../src/tmj.ts";
import {
  auditPaneledHousePng,
  extractPaneledHouseCreditStanza,
  PANELED_HOUSE_CREDITS_SOURCE_SHA256,
  PANELED_HOUSE_CREDIT_STANZA_SHA256,
  PANELED_HOUSE_SOURCE_SHA256,
  renderPaneledHouseGeometryProbe,
} from "../tools/extract-lpcr-paneled-house.ts";

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: "room/test/lpcr-paneled-house",
  x: 0,
  y: 0,
  width: 8,
  height: 7,
};
const ORIGIN = { x: 1, y: 1 };
const ANCHOR_ROW = 5;

interface RecordedPaneledHouseProvenance {
  source: {
    imageSha256: string;
    creditsSha256: string;
    cropPx: { x: number; y: number; width: number; height: number };
  };
  credit: { stanzaSha256: string };
  geometry: {
    entranceCenterXPx: number;
    entranceCenterOnTileBoundary: boolean;
    southernProjectionTileColumns: number[];
    terminalStepsPx: { x: number; y: number; width: number; height: number };
  };
}

function rectPoints(x: number, y: number, width: number, height: number): TilePointV1[] {
  return Array.from({ length: width * height }, (_, index) => ({
    x: x + (index % width),
    y: y + Math.floor(index / width),
  }));
}

function tileLayer(map: TmjMap, name: string): TmjTileLayer | undefined {
  const visit = (layers: TmjMap["layers"]): TmjTileLayer | undefined => {
    for (const layer of layers) {
      if (layer.type === "tilelayer" && layer.name === name) return layer;
      if (layer.type === "group") {
        const nested = visit(layer.layers);
        if (nested) return nested;
      }
    }
    return undefined;
  };
  return visit(map.layers);
}

function syntheticSourcePng(): Buffer {
  const png = new PNG({ width: 160, height: 160 });
  png.data.fill(0);
  for (let y = 0; y < png.height; y += 1) {
    const startX = y < 135 ? 0 : y < 149 ? 96 : 112;
    const endX = y < 135 ? 160 : y < 149 ? 160 : 144;
    for (let x = startX; x < endX; x += 1) {
      const offset = (y * png.width + x) * 4;
      png.data[offset] = 80;
      png.data[offset + 1] = 60;
      png.data[offset + 2] = 40;
      png.data[offset + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

function plan() {
  const collisionAuthority = cellMaskFromPoints(FRAME, rectPoints(ORIGIN.x, ANCHOR_ROW, 3, 1));
  return planMaterializedStaticExteriorV1({
    frame: FRAME,
    pack: PACK_LPCR_PANELED_HOUSE.pack,
    binding: LPCR_PANELED_HOUSE_BINDING,
    origin: ORIGIN,
    renderSlices: [
      {
        band: "above-props",
        anchorRow: ANCHOR_ROW,
        mask: cellMaskFromPoints(FRAME, rectPoints(ORIGIN.x, ORIGIN.y, 5, 3)),
      },
      {
        band: "structures",
        anchorRow: ANCHOR_ROW,
        mask: cellMaskFromPoints(FRAME, rectPoints(ORIGIN.x, ORIGIN.y + 3, 5, 2)),
      },
    ],
    collisionAuthority,
  });
}

describe("LPC Revised Paneled House A intake", () => {
  it("pins the exact source, credit, crop, and two-cell entrance geometry", () => {
    const provenance = JSON.parse(
      readFileSync(
        join(import.meta.dirname, "..", "packs", "lpcr-paneled-house.provenance.json"),
        "utf8",
      ),
    ) as RecordedPaneledHouseProvenance;

    expect(provenance.source.imageSha256).toBe(PANELED_HOUSE_SOURCE_SHA256);
    expect(provenance.source.creditsSha256).toBe(PANELED_HOUSE_CREDITS_SOURCE_SHA256);
    expect(provenance.credit.stanzaSha256).toBe(PANELED_HOUSE_CREDIT_STANZA_SHA256);
    expect(provenance.source.cropPx).toEqual({
      x: 0,
      y: 0,
      width: 160,
      height: 160,
    });
    expect(provenance.geometry.entranceCenterXPx).toBe(128);
    expect(provenance.geometry.entranceCenterOnTileBoundary).toBe(true);
    expect(provenance.geometry.southernProjectionTileColumns).toEqual([3, 4]);
    expect(provenance.geometry.terminalStepsPx).toEqual({
      x: 112,
      y: 149,
      width: 32,
      height: 11,
    });
  });

  it("audits alpha geometry numerically and emits a bounded deterministic probe", () => {
    const raw = syntheticSourcePng();
    const geometry = auditPaneledHousePng(raw);
    expect(geometry.alphaRuns).toEqual([
      { startY: 0, endY: 135, startX: 0, endX: 160 },
      { startY: 135, endY: 149, startX: 96, endX: 160 },
      { startY: 149, endY: 160, startX: 112, endX: 144 },
    ]);
    expect(geometry.opaquePixelsByTile[4]).toEqual([224, 224, 224, 848, 848]);

    const first = renderPaneledHouseGeometryProbe(raw);
    const second = renderPaneledHouseGeometryProbe(raw);
    expect(second).toEqual(first);
    const probe = PNG.sync.read(first);
    expect({ width: probe.width, height: probe.height }).toEqual({
      width: 976,
      height: 480,
    });
  });

  it("extracts only the exact reviewed credit stanza", () => {
    const stanza = [
      "Paneled House A",
      "-------------------",
      "  ARTIST(S): Lanea Zimmerman, Eliza Wyatt (DeathsDarling)",
      "  LICENSE: OGA-BY 3.0",
      "  NOTE: Some details hand-painted by Eliza Wyatt",
      "  ASSETS USED: ",
      "\t- Walls: Siding, Plain",
      "\t- Door: Doorframe A (32x48px)",
      "\t- Window: Ornamental Windows A (resized)",
      "\t- Roof: Gable Shingle Roof A",
      "\t- Steps: Short Steps A",
      "",
    ].join("\n");
    expect(extractPaneledHouseCreditStanza(`Earlier\n\n${stanza}`)).toBe(stanza);
    expect(() => extractPaneledHouseCreditStanza(stanza.replace("OGA-BY 3.0", "unknown"))).toThrow(
      /credit stanza drifted/,
    );
  });

  it("declares a non-colliding 5x5 curated runtime pack", () => {
    expect(PACK_LPCR_PANELED_HOUSE.source.image).toMatch(
      /assets[/\\]lpcr-paneled-house[/\\]paneled-house-a\.png$/,
    );
    expect(PACK_LPCR_PANELED_HOUSE.pack).toMatchObject({
      name: "lpcr-paneled-house",
      imageWidth: 160,
      imageHeight: 160,
      columns: 5,
      tileCount: 25,
      collides: [],
      wangSets: [],
    });
    expect(LPCR_PANELED_HOUSE_BINDING).toEqual({
      packName: "lpcr-paneled-house",
      sourceColumn: 0,
      sourceRow: 0,
      widthTiles: 5,
      heightTiles: 5,
    });
  });
});

describe("materialized static exterior renderer", () => {
  it("paints every source cell into explicit depth slices without touching collision", () => {
    const paintPlan = plan();
    expect(paintPlan.writes).toHaveLength(25);
    expect(paintPlan.collisionAuthority).toEqual(
      cellMaskFromPoints(FRAME, rectPoints(ORIGIN.x, ANCHOR_ROW, 3, 1)),
    );

    const room = new RoomBuilder(FRAME.width, FRAME.height);
    room.registerPack(PACK_LPCR_PANELED_HOUSE.pack);
    room.registerPack(SYNTHETIC_PACK);
    room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
    room.collide(0, 0);

    paintMaterializedStaticExteriorV1(room, paintPlan);

    const map = room.build();
    const above = tileLayer(map, `above-props@${ANCHOR_ROW}`)!;
    const structures = tileLayer(map, `structures@${ANCHOR_ROW}`)!;
    const collision = tileLayer(map, "collisions")!;
    expect(above.data.filter((gid) => gid !== 0)).toHaveLength(15);
    expect(structures.data.filter((gid) => gid !== 0)).toHaveLength(10);
    expect(above.data[ORIGIN.y * FRAME.width + ORIGIN.x]).toBe(1);
    expect(structures.data[(ORIGIN.y + 4) * FRAME.width + ORIGIN.x + 4]).toBe(25);
    expect(collision.data.filter((gid) => gid !== 0)).toEqual([
      room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE),
    ]);
    expect(collision.data[0]).not.toBe(0);
  });

  it("requires an exact, non-overlapping render partition and independent collision subset", () => {
    const full = rectPoints(ORIGIN.x, ORIGIN.y, 5, 5);
    const baseInput = {
      frame: FRAME,
      pack: PACK_LPCR_PANELED_HOUSE.pack,
      binding: LPCR_PANELED_HOUSE_BINDING,
      origin: ORIGIN,
      collisionAuthority: cellMaskFromPoints(FRAME, []),
    };

    expect(() =>
      planMaterializedStaticExteriorV1({
        ...baseInput,
        renderSlices: [
          {
            band: "structures",
            anchorRow: ANCHOR_ROW,
            mask: cellMaskFromPoints(FRAME, full.slice(1)),
          },
        ],
      }),
    ).toThrow(/cover 24\/25|omit/);

    expect(() =>
      planMaterializedStaticExteriorV1({
        ...baseInput,
        renderSlices: [
          {
            band: "structures",
            anchorRow: ANCHOR_ROW,
            mask: cellMaskFromPoints(FRAME, full),
          },
          {
            band: "above-props",
            anchorRow: ANCHOR_ROW,
            mask: cellMaskFromPoints(FRAME, [full[0]!]),
          },
        ],
      }),
    ).toThrow(/more than one slice/);

    expect(() =>
      planMaterializedStaticExteriorV1({
        ...baseInput,
        collisionAuthority: cellMaskFromPoints(FRAME, [{ x: 0, y: 0 }]),
        renderSlices: [
          {
            band: "structures",
            anchorRow: ANCHOR_ROW,
            mask: cellMaskFromPoints(FRAME, full),
          },
        ],
      }),
    ).toThrow(/collision authority.*outside/);
  });

  it("rejects colliding art and fails atomically when the pack is not registered", () => {
    const full = rectPoints(ORIGIN.x, ORIGIN.y, 5, 5);
    expect(() =>
      planMaterializedStaticExteriorV1({
        frame: FRAME,
        pack: { ...PACK_LPCR_PANELED_HOUSE.pack, collides: [0] },
        binding: LPCR_PANELED_HOUSE_BINDING,
        origin: ORIGIN,
        renderSlices: [
          {
            band: "structures",
            anchorRow: ANCHOR_ROW,
            mask: cellMaskFromPoints(FRAME, full),
          },
        ],
        collisionAuthority: cellMaskFromPoints(FRAME, []),
      }),
    ).toThrow(/must not carry collision/);

    const room = new RoomBuilder(FRAME.width, FRAME.height);
    expect(() => paintMaterializedStaticExteriorV1(room, plan())).toThrow(/not registered/);
    expect(tileLayer(room.build(), `structures@${ANCHOR_ROW}`)).toBeUndefined();
    expect(tileLayer(room.build(), `above-props@${ANCHOR_ROW}`)).toBeUndefined();
    expect(tileLayer(room.build(), "collisions")).toBeUndefined();
  });
});
