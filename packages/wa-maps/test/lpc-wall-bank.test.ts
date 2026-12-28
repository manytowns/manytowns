import { describe, expect, it } from "vitest";
import { PACK_LPCT_WALLS } from "../packs/lpc-imported.ts";
import type { TilesetPack } from "../src/pack.ts";
import {
  LpcWallBindingError,
  resolveLpcWallBank,
  type LpcCompositeWallBinding,
} from "../src/interiors/lpc-wall-bank.ts";
import { CEILING_SIGNATURES, FACE_ROLES } from "../src/interiors/lpc-wall-plan.ts";
import {
  assertLpcWallMaterialCatalog,
  LPC_WALL_MATERIALS,
  lpcCompositeBindingFor,
} from "../src/interiors/lpc-wall-materials.ts";

const WALLS = PACK_LPCT_WALLS.pack;

function binding(overrides: Partial<LpcCompositeWallBinding> = {}): LpcCompositeWallBinding {
  return {
    pack: WALLS.name,
    ceilingsWangSet: "Ceilings",
    wallsWangSet: "Walls",
    ceilingsColor: 1,
    wallsColor: 1,
    faceRows: 1,
    facePlacement: "overhang",
    ...overrides,
  };
}

describe("lpct-walls pack facts", () => {
  it("ships the two corner wangsets", () => {
    const names = WALLS.wangSets.map((set) => `${set.name}:${set.type}:${set.colors.length}`);
    expect(names).toContain("Walls:corner:255");
    expect(names).toContain("Ceilings:corner:32");
  });
});

describe("resolveLpcWallBank against every material", () => {
  it("resolves a complete 12-signature ceiling bank for all 32 materials and a 9-role face bank for the 30 with drawn faces", () => {
    expect(LPC_WALL_MATERIALS).toHaveLength(32);
    for (const material of LPC_WALL_MATERIALS) {
      const bank = resolveLpcWallBank(
        WALLS,
        lpcCompositeBindingFor(material, material.facesDrawn ? {} : { faceRows: 0 }),
      );
      expect(bank.ceiling.size, material.id).toBe(CEILING_SIGNATURES.length);
      expect(bank.face.size, material.id).toBe(material.facesDrawn ? FACE_ROLES.length : 0);
      const ceilingTiles = new Set(bank.ceiling.values());
      expect(ceilingTiles.size, `${material.id} ceiling tiles collide`).toBe(12);
      for (const tileId of [...bank.ceiling.values(), ...bank.face.values()]) {
        expect(tileId).toBeGreaterThanOrEqual(0);
        expect(tileId).toBeLessThan(WALLS.tileCount);
      }
    }
  });

  it("rejects RAW face bindings for blank-face walls colors at the resolver boundary (review B1)", () => {
    // Raw LpcCompositeWallBinding values that never touch lpcCompositeBindingFor.
    for (const color of [16, 32]) {
      expect(() =>
        resolveLpcWallBank(WALLS, binding({ ceilingsColor: color, wallsColor: color })),
      ).toThrow(/BLANK face block/);
      expect(() =>
        resolveLpcWallBank(
          WALLS,
          binding({ ceilingsColor: color, wallsColor: color, faceRows: 2 }),
        ),
      ).toThrow(/BLANK face block/);
      // faceRows: 0 stays valid for both.
      const topsOnly = resolveLpcWallBank(
        WALLS,
        binding({ ceilingsColor: color, wallsColor: color, faceRows: 0 }),
      );
      expect(topsOnly.ceiling.size).toBe(12);
      expect(topsOnly.face.size).toBe(0);
    }
    // The documented future alias — ceilings 32 paired with DRAWN walls 13 —
    // resolves a full face bank.
    const alias = resolveLpcWallBank(WALLS, binding({ ceilingsColor: 32, wallsColor: 13 }));
    expect(alias.ceiling.size).toBe(12);
    expect(alias.face.size).toBe(9);
  });

  it("pins the two blank-face materials and fails closed on face requests for them", () => {
    const faceless = LPC_WALL_MATERIALS.filter((material) => !material.facesDrawn);
    expect(faceless.map((material) => material.id)).toEqual([
      "wall.lpc.brick-gray",
      "wall.lpc.brick-dark-2",
    ]);
    for (const material of faceless) {
      expect(() => lpcCompositeBindingFor(material)).toThrow(/blank face block/);
      expect(() => lpcCompositeBindingFor(material, { faceRows: 2 })).toThrow(/blank face block/);
      const bank = resolveLpcWallBank(WALLS, lpcCompositeBindingFor(material, { faceRows: 0 }));
      expect(bank.ceiling.size).toBe(12);
    }
  });

  it("verifies the frozen material catalog against the live pack", () => {
    expect(() => assertLpcWallMaterialCatalog(WALLS)).not.toThrow();
  });

  it("disambiguates the duplicate 'Brick Dark' ceilings color", () => {
    const dark = LPC_WALL_MATERIALS.filter((material) => material.displayName === "Brick Dark");
    expect(dark.map((material) => material.id)).toEqual([
      "wall.lpc.brick-dark",
      "wall.lpc.brick-dark-2",
    ]);
    expect(dark.map((material) => material.ceilingsColor)).toEqual([13, 32]);
  });
});

describe("resolveLpcWallBank fail-closed validation", () => {
  it("rejects a missing wangset by name", () => {
    expect(() => resolveLpcWallBank(WALLS, binding({ ceilingsWangSet: "NoSuchSet" }))).toThrow(
      LpcWallBindingError,
    );
    expect(() => resolveLpcWallBank(WALLS, binding({ ceilingsWangSet: "NoSuchSet" }))).toThrow(
      /NoSuchSet/,
    );
  });

  it("rejects colors outside the wangset", () => {
    expect(() => resolveLpcWallBank(WALLS, binding({ ceilingsColor: 0 }))).toThrow(/outside/);
    expect(() => resolveLpcWallBank(WALLS, binding({ ceilingsColor: 33 }))).toThrow(/outside/);
    expect(() => resolveLpcWallBank(WALLS, binding({ wallsColor: 256 }))).toThrow(/outside/);
  });

  it("rejects the wrong pack instance", () => {
    const other = { ...WALLS, name: "someone-else" } as TilesetPack;
    expect(() => resolveLpcWallBank(other, binding())).toThrow(/handed pack/);
  });

  it("names every missing ceiling signature when a bank is incomplete", () => {
    const stripped: TilesetPack = {
      ...WALLS,
      wangSets: WALLS.wangSets.map((set) =>
        set.name === "Ceilings"
          ? {
              ...set,
              tiles: set.tiles.filter((tile) => {
                const tr = tile.wangId[1] ?? 0;
                const tl = tile.wangId[7] ?? 0;
                const br = tile.wangId[3] ?? 0;
                const bl = tile.wangId[5] ?? 0;
                const mine = [tr, br, bl, tl].some((corner) => corner === 1);
                const signature = `${tl ? 1 : 0}${tr ? 1 : 0}${br ? 1 : 0}${bl ? 1 : 0}`;
                return !(mine && signature === "1100");
              }),
            }
          : set,
      ),
    };
    expect(() => resolveLpcWallBank(stripped, binding())).toThrow(/1100/);
  });

  it("rejects duplicate signature annotations inside one color", () => {
    const ceilings = WALLS.wangSets.find((set) => set.name === "Ceilings")!;
    const first = ceilings.tiles.find((tile) => (tile.wangId[7] ?? 0) === 1)!;
    const duplicated: TilesetPack = {
      ...WALLS,
      wangSets: WALLS.wangSets.map((set) =>
        set.name === "Ceilings"
          ? { ...set, tiles: [...set.tiles, { ...first, tileId: first.tileId + 1 }] }
          : set,
      ),
    };
    expect(() => resolveLpcWallBank(duplicated, binding())).toThrow(/twice/);
  });

  it("rejects banks that resolve through colliding art tiles", () => {
    const ceilings = WALLS.wangSets.find((set) => set.name === "Ceilings")!;
    const someTile = ceilings.tiles.find((tile) => (tile.wangId[7] ?? 0) === 1)!.tileId;
    const colliding: TilesetPack = { ...WALLS, collides: [someTile] };
    expect(() => resolveLpcWallBank(colliding, binding())).toThrow(/colliding art tile/);
  });

  it("skips face validation entirely when faceRows is 0", () => {
    const bank = resolveLpcWallBank(WALLS, binding({ faceRows: 0, wallsWangSet: "DoesNotMatter" }));
    expect(bank.face.size).toBe(0);
    expect(bank.ceiling.size).toBe(12);
  });

  it("rejects malformed faceRows and facePlacement", () => {
    expect(() => resolveLpcWallBank(WALLS, binding({ faceRows: -1 }))).toThrow(/non-negative/);
    expect(() =>
      resolveLpcWallBank(
        WALLS,
        binding({ facePlacement: "sideways" as LpcCompositeWallBinding["facePlacement"] }),
      ),
    ).toThrow(/facePlacement/);
  });
});
