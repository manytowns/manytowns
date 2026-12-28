import {
  PACK_LPCT_FLOORS,
  PACK_LPCT_STREET,
  importedColors,
} from "../../../packs/lpc-imported.ts";
import { pickPromotedProp } from "../../../packs/prop-selection.ts";
import { defineCases } from "../case.ts";
import { accentResolved, assertBandArt, collidesAt } from "../util.ts";

const roadsideTire = pickPromotedProp(
  {
    packNames: ["props-reviewed-modern-tires"],
    classes: ["prop"],
    semanticRoles: ["salvage", "vehicle-part"],
    zoneTags: ["exterior", "roadside"],
    terrainTags: ["pavement"],
    maxWidth: 1,
    maxHeight: 2,
  },
  "semantic-gallery:roadside-tire",
);
const roadsideBin = pickPromotedProp(
  {
    packNames: ["props-reviewed-modern-trash-bins"],
    classes: ["prop"],
    semanticRoles: ["waste-container"],
    zoneTags: ["exterior", "roadside"],
    terrainTags: ["pavement"],
    maxWidth: 1,
    maxHeight: 2,
  },
  "semantic-gallery:roadside-bin",
);
const roadsideTireB = pickPromotedProp(
  {
    packNames: ["props-reviewed-modern-tires"],
    classes: ["prop"],
    semanticRoles: ["salvage", "vehicle-part"],
    zoneTags: ["exterior", "roadside"],
    terrainTags: ["pavement"],
    excludeNames: [roadsideTire.name],
    maxWidth: 1,
    maxHeight: 2,
  },
  "semantic-gallery:roadside-tire-b",
);
const roadsideCone = pickPromotedProp(
  {
    packNames: ["props-reviewed-modern-traffic-cones"],
    classes: ["prop"],
    semanticRoles: ["road-safety", "traffic-control"],
    zoneTags: ["exterior", "roadside"],
    terrainTags: ["pavement"],
    maxWidth: 1,
    maxHeight: 2,
  },
  "semantic-gallery:roadside-cone",
);
const roadsideConeB = pickPromotedProp(
  {
    packNames: ["props-reviewed-modern-traffic-cones"],
    classes: ["prop"],
    semanticRoles: ["road-safety", "traffic-control"],
    zoneTags: ["exterior", "roadside"],
    terrainTags: ["pavement"],
    excludeNames: [roadsideCone.name],
    maxWidth: 1,
    maxHeight: 2,
  },
  "semantic-gallery:roadside-cone-b",
);

const marketStall = pickPromotedProp(
  {
    packNames: ["props-reviewed-medieval"],
    classes: ["structure", "canopy"],
    semanticRoles: ["market-stall"],
    zoneTags: ["exterior", "market", "settlement"],
    maxWidth: 4,
    maxHeight: 5,
  },
  "semantic-gallery:market-stall",
);
const marketCounter = pickPromotedProp(
  {
    packNames: ["props-reviewed-medieval"],
    classes: ["prop", "structure"],
    semanticRoles: ["market-counter"],
    zoneTags: ["market", "settlement"],
    maxWidth: 2,
    maxHeight: 2,
  },
  "semantic-gallery:market-counter",
);
const marketFire = pickPromotedProp(
  {
    packNames: ["props-reviewed-medieval"],
    classes: ["prop"],
    semanticRoles: ["campfire"],
    zoneTags: ["exterior", "settlement"],
    maxWidth: 2,
    maxHeight: 2,
  },
  "semantic-gallery:market-fire",
);

const campShelter = pickPromotedProp(
  {
    packNames: ["props-reviewed-medieval"],
    classes: ["structure", "canopy"],
    semanticRoles: ["camp", "shelter-or-activity"],
    zoneTags: ["camp", "exterior"],
    maxWidth: 4,
    maxHeight: 5,
  },
  "semantic-gallery:camp-shelter",
);
const campFirewood = pickPromotedProp(
  {
    packNames: ["props-reviewed-medieval"],
    classes: ["prop"],
    semanticRoles: ["firewood"],
    zoneTags: ["exterior", "settlement"],
    maxWidth: 2,
    maxHeight: 2,
  },
  "semantic-gallery:camp-firewood",
);
const campFire = pickPromotedProp(
  {
    packNames: ["props-reviewed-medieval"],
    classes: ["prop"],
    semanticRoles: ["camp", "campfire"],
    zoneTags: ["camp", "exterior"],
    maxWidth: 2,
    maxHeight: 2,
  },
  "semantic-gallery:camp-fire",
);

const memorial = pickPromotedProp(
  {
    packNames: ["props-reviewed-medieval"],
    classes: ["prop", "structure"],
    semanticRoles: ["memorial"],
    zoneTags: ["cemetery", "exterior"],
    maxWidth: 2,
    maxHeight: 3,
  },
  "semantic-gallery:memorial",
);
const memorialFlowerA = pickPromotedProp(
  {
    packNames: ["props-reviewed-plants-wood"],
    classes: ["flora"],
    semanticRoles: ["flower", "vegetation"],
    zoneTags: ["garden", "exterior"],
    maxWidth: 1,
    maxHeight: 2,
  },
  "semantic-gallery:memorial-flower-a",
);
const memorialB = pickPromotedProp(
  {
    packNames: ["props-reviewed-medieval"],
    classes: ["prop", "structure"],
    semanticRoles: ["grave-marker", "memorial"],
    zoneTags: ["cemetery", "exterior"],
    excludeNames: [memorial.name],
    maxWidth: 2,
    maxHeight: 3,
  },
  "semantic-gallery:memorial-b",
);
const memorialC = pickPromotedProp(
  {
    packNames: ["props-reviewed-medieval"],
    classes: ["prop", "structure"],
    semanticRoles: ["grave-marker", "memorial"],
    zoneTags: ["cemetery", "exterior"],
    excludeNames: [memorial.name, memorialB.name],
    maxWidth: 2,
    maxHeight: 3,
  },
  "semantic-gallery:memorial-c",
);
const memorialFlowerB = pickPromotedProp(
  {
    packNames: ["props-reviewed-plants-wood"],
    classes: ["flora"],
    semanticRoles: ["flower", "vegetation"],
    zoneTags: ["garden", "exterior"],
    excludeNames: [memorialFlowerA.name],
    maxWidth: 1,
    maxHeight: 2,
  },
  "semantic-gallery:memorial-flower-b",
);

const homeShelf = pickPromotedProp(
  {
    packNames: ["props-reviewed-home-objects"],
    classes: ["prop"],
    semanticRoles: ["furnishing", "household"],
    zoneTags: ["interior", "settlement"],
    terrainTags: ["floor"],
    maxWidth: 1,
    maxHeight: 2,
  },
  "semantic-gallery:home-shelf",
);
const homeCabinet = pickPromotedProp(
  {
    packNames: ["props-reviewed-home-objects"],
    classes: ["prop"],
    semanticRoles: ["furnishing", "household"],
    zoneTags: ["interior", "settlement"],
    terrainTags: ["floor"],
    excludeNames: [homeShelf.name],
    maxWidth: 1,
    maxHeight: 2,
  },
  "semantic-gallery:home-cabinet",
);
const hearth = pickPromotedProp(
  {
    packNames: ["props-reviewed-interior"],
    classes: ["prop", "structure"],
    semanticRoles: ["hearth"],
    zoneTags: ["interior", "settlement"],
    terrainTags: ["floor"],
    maxWidth: 2,
    maxHeight: 2,
  },
  "semantic-gallery:hearth",
);

defineCases(
  {
    id: "semantic/roadside-repair",
    hall: "semantic",
    title: "roadside repair scatter",
    proves: "semantic selection composes reviewed salvage, waste, and traffic-control props",
    kind: "render",
    build: (r, o) => {
      const street = importedColors(PACK_LPCT_STREET, "Terrains (legacy)")["street"] ?? 1;
      const grid = Array.from({ length: r.height + 1 }, () =>
        new Array<number>(r.width + 1).fill(0),
      );
      for (let y = o.y + 3; y <= o.y + 9; y++)
        for (let x = o.x + 2; x <= o.x + 11; x++) grid[y]![x] = street;
      r.paintCornerTerrain(
        r.layer("paths"),
        PACK_LPCT_STREET.pack.name,
        "Terrains (legacy)",
        grid,
        { rect: { x: o.x + 2, y: o.y + 3, w: 9, h: 6 } },
      );
      r.stampPrefab(roadsideTire.prefab, o.x + 3, o.y + 7);
      r.stampPrefab(roadsideTireB.prefab, o.x + 4, o.y + 8);
      r.stampPrefab(roadsideBin.prefab, o.x + 6, o.y + 8);
      r.stampPrefab(roadsideCone.prefab, o.x + 9, o.y + 7);
      r.stampPrefab(roadsideConeB.prefab, o.x + 10, o.y + 8);
    },
    assert: (tmj, o) => {
      if (!accentResolved(tmj, "paths", [[o.x + 5, o.y + 5]]))
        throw new Error("roadside scene has no pavement");
      assertBandArt(tmj, [
        ["props", o.x + 3, o.y + 7],
        ["props", o.x + 4, o.y + 8],
        ["props", o.x + 6, o.y + 8],
        ["props", o.x + 9, o.y + 7],
        ["props", o.x + 10, o.y + 8],
      ]);
    },
  },
  {
    id: "semantic/market-stall",
    hall: "semantic",
    title: "settlement market stall",
    proves: "a coherent reviewed market palette supplies shelter, counter, and cooking fire",
    kind: "render",
    build: (r, o) => {
      r.stampPrefab(marketStall.prefab, o.x + 4, o.y + 7);
      r.stampPrefab(marketCounter.prefab, o.x + 8, o.y + 8);
      r.stampPrefab(marketFire.prefab, o.x + 2, o.y + 8);
    },
    assert: (tmj, o) => {
      assertBandArt(tmj, [
        ["structures", o.x + 4, o.y + 7],
        ["props", o.x + 8, o.y + 8],
        ["props", o.x + 2, o.y + 8],
      ]);
      if (!collidesAt(tmj, o.x + 4, o.y + 7))
        throw new Error("market stall footprint should collide");
    },
  },
  {
    id: "semantic/camp-shelter",
    hall: "semantic",
    title: "occupied camp shelter",
    proves: "camp tags produce a shelter-centered scene with fire and fuel",
    kind: "render",
    build: (r, o) => {
      r.stampPrefab(campShelter.prefab, o.x + 4, o.y + 7);
      r.stampPrefab(campFire.prefab, o.x + 2, o.y + 8);
      r.stampPrefab(campFirewood.prefab, o.x + 9, o.y + 8);
    },
    assert: (tmj, o) =>
      assertBandArt(tmj, [
        ["structures", o.x + 4, o.y + 7],
        ["props", o.x + 2, o.y + 8],
        ["props", o.x + 9, o.y + 8],
      ]),
  },
  {
    id: "semantic/memorial-garden",
    hall: "semantic",
    title: "memorial garden",
    proves: "cemetery and garden vocabularies combine without hard-coded atlas coordinates",
    kind: "render",
    build: (r, o) => {
      r.stampPrefab(memorial.prefab, o.x + 4, o.y + 7);
      r.stampPrefab(memorialB.prefab, o.x + 6, o.y + 7);
      r.stampPrefab(memorialC.prefab, o.x + 8, o.y + 7);
      r.stampPrefab(memorialFlowerA.prefab, o.x + 3, o.y + 8);
      r.stampPrefab(memorialFlowerB.prefab, o.x + 9, o.y + 8);
    },
    assert: (tmj, o) =>
      assertBandArt(tmj, [
        ["props", o.x + 4, o.y + 7],
        ["props", o.x + 6, o.y + 7],
        ["props", o.x + 8, o.y + 7],
        ["flora", o.x + 3, o.y + 8],
        ["flora", o.x + 9, o.y + 8],
      ]),
  },
  {
    id: "semantic/interior-hearth",
    hall: "semantic",
    title: "interior hearth",
    proves: "reviewed household and hearth palettes compose on an interior floor treatment",
    kind: "render",
    build: (r, o) => {
      const rug = Array.from({ length: r.height + 1 }, () =>
        new Array<number>(r.width + 1).fill(0),
      );
      for (let y = o.y + 4; y <= o.y + 9; y++)
        for (let x = o.x + 2; x <= o.x + 10; x++) rug[y]![x] = 1;
      r.paintCornerTerrain(r.layer("decals"), PACK_LPCT_FLOORS.pack.name, "Rugs", rug, {
        rect: { x: o.x + 2, y: o.y + 4, w: 8, h: 5 },
      });
      r.stampPrefab(homeShelf.prefab, o.x + 3, o.y + 7);
      r.stampPrefab(hearth.prefab, o.x + 6, o.y + 8);
      r.stampPrefab(homeCabinet.prefab, o.x + 9, o.y + 7);
    },
    assert: (tmj, o) => {
      assertBandArt(tmj, [
        ["decals", o.x + 5, o.y + 6],
        ["props", o.x + 3, o.y + 7],
        ["structures", o.x + 6, o.y + 8],
        ["props", o.x + 9, o.y + 7],
      ]);
      if (!collidesAt(tmj, o.x + 9, o.y + 7))
        throw new Error("interactive cabinet footprint should collide");
    },
  },
);
