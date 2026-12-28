import { describe, expect, it } from "vitest";
import {
  assertPlotClassificationParity,
  parsePlotClassificationManifestBytes,
  renderPlotClassificationManifest,
  type PlotClassificationManifestV1,
} from "../src/plot-classification.ts";

const HOME_PATH = "maps/interiors/millbrook/tenement-48.wam";
const SHOP_PATH = "maps/interiors/millbrook/shop-12.wam";
const MANIFEST: PlotClassificationManifestV1 = {
  schemaVersion: "plot-classification-manifest@1",
  rooms: [
    { path: "maps/interiors/millbrook/shop-12.wam", plotType: "shop" },
    { path: "maps/interiors/millbrook/shop-32.wam", plotType: "shop" },
    { path: "maps/interiors/millbrook/shop-38.wam", plotType: "shop" },
    { path: "maps/interiors/millbrook/shop-55.wam", plotType: "shop" },
    { path: "maps/interiors/millbrook/tenement-22.wam", plotType: "home" },
    { path: "maps/interiors/millbrook/tenement-30.wam", plotType: "home" },
    { path: HOME_PATH, plotType: "home" },
  ],
};

function wam(options: { plotType?: unknown; ownerId?: string } = {}): Buffer {
  const vendor =
    options.plotType === undefined ? {} : { vendor: { manytowns: { plotType: options.plotType } } };
  return Buffer.from(
    JSON.stringify({
      version: "1.0.0",
      mapUrl: "./tenement-48.tmj?v=test",
      entities: {},
      areas: [
        {
          id: "1af64c34-9c11-5aa6-95a1-c23cc23b1a55",
          name: "unit-1",
          properties: [
            {
              type: "personalAreaPropertyData",
              ownerId: options.ownerId ?? null,
            },
          ],
        },
      ],
      entityCollections: [],
      ...vendor,
    }),
  );
}

function snapshot(path: string, bytes: Buffer) {
  return {
    inventoryPaths: [path],
    snapshotBytes: new Map([[path, bytes]]),
  };
}

describe("plot classification authority", () => {
  it("round-trips only canonical manifest bytes", () => {
    const bytes = renderPlotClassificationManifest(MANIFEST);
    expect(parsePlotClassificationManifestBytes(bytes)).toEqual(MANIFEST);
    expect(() =>
      parsePlotClassificationManifestBytes(Buffer.from(JSON.stringify(MANIFEST))),
    ).toThrow(/not canonical/);
    expect(() =>
      renderPlotClassificationManifest({
        schemaVersion: "plot-classification-manifest@1",
        rooms: [
          {
            path: `maps/${"x".repeat(504)}.wam`,
            plotType: "home",
          },
        ],
      }),
    ).toThrow(/canonical WAM path/);

    const everyType: PlotClassificationManifestV1 = {
      schemaVersion: "plot-classification-manifest@1",
      rooms: [
        { path: "maps/plots/home.wam", plotType: "home" },
        { path: "maps/plots/market.wam", plotType: "market" },
        { path: "maps/plots/shop.wam", plotType: "shop" },
      ],
    };
    expect(
      parsePlotClassificationManifestBytes(renderPlotClassificationManifest(everyType)),
    ).toEqual(everyType);
  });

  it.each([
    ["home", HOME_PATH],
    ["shop", SHOP_PATH],
    ["market", "maps/markets/millbrook-square.wam"],
  ] as const)("accepts exact %s parity", (plotType, path) => {
    expect(() =>
      assertPlotClassificationParity(
        {
          schemaVersion: "plot-classification-manifest@1",
          rooms: [{ path, plotType }],
        },
        snapshot(path, wam({ plotType })),
      ),
    ).not.toThrow();
  });

  it("rejects a missing marker even when the WAM still carries a claimed area", () => {
    expect(() =>
      assertPlotClassificationParity(MANIFEST, snapshot(HOME_PATH, wam({ ownerId: "player-1" }))),
    ).toThrow(/missing WAM marker home/);
  });

  it("rejects an extra marker outside the independent manifest", () => {
    const path = "maps/demo/mainstreet.wam";
    expect(() =>
      assertPlotClassificationParity(
        { schemaVersion: "plot-classification-manifest@1", rooms: [] },
        snapshot(path, wam({ plotType: "home" })),
      ),
    ).toThrow(/extra WAM marker home/);
  });

  it("rejects supported type drift and malformed or unsupported WAM metadata", () => {
    expect(() =>
      assertPlotClassificationParity(MANIFEST, snapshot(HOME_PATH, wam({ plotType: "shop" }))),
    ).toThrow(/marker mismatch.*expected home, found shop/);
    expect(() =>
      assertPlotClassificationParity(
        MANIFEST,
        snapshot(HOME_PATH, wam({ plotType: "industrial" })),
      ),
    ).toThrow(/unsupported vendor\.manytowns\.plotType/);
    expect(() =>
      assertPlotClassificationParity(
        MANIFEST,
        snapshot(
          HOME_PATH,
          Buffer.from(
            JSON.stringify({
              version: "1.0.0",
              mapUrl: "./tenement-48.tmj?v=test",
              vendor: { manytowns: "home" },
            }),
          ),
        ),
      ),
    ).toThrow(/malformed vendor\.manytowns metadata/);
  });
});
