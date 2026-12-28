import { describe, expect, it } from "vitest";
import { validateWam } from "../src/validate.ts";
import { areaProps, buildWam } from "../src/wam.ts";

const EDITOR_ENTITY = {
  x: 64,
  y: 96,
  id: "served-editor-entity",
  width: 64,
  height: 96,
  modifyProperties: true,
  prefabRef: {
    collectionName: "PropCollection",
    id: "props/authored-colonial/BELL_MEDIUM.png",
  },
};

/** A home nobody has yet. */
const claim = { type: "personalAreaPropertyData", accessClaimMode: "dynamic", allowedTags: [] };

function wamWithEditorEntity(overrides: Record<string, unknown> = {}) {
  const wam = buildWam({
    mapUrl: "./editor-entity.tmj",
    name: "editor-entity-schema-fixture",
    entityCollections: [],
    areas: [],
  });

  return {
    ...wam,
    entities: {
      "editor-entity": {
        ...EDITOR_ENTITY,
        ...overrides,
      },
    },
  };
}

describe("served map-editor entity schema compatibility", () => {
  it("accepts the four editor-emitted fields with their observed types", () => {
    expect(validateWam(wamWithEditorEntity())).toEqual([]);
  });

  it.each([
    ["id", 123],
    ["width", "64"],
    ["height", null],
    ["modifyProperties", "true"],
  ])("rejects the wrong type for editor field %s", (field, value) => {
    const errors = validateWam(wamWithEditorEntity({ [field]: value }));

    expect(errors.join("\n")).toContain(`/entities/editor-entity/${field}:`);
  });

  it("continues to reject unknown editor entity fields", () => {
    const errors = validateWam(wamWithEditorEntity({ futureEditorField: "unexpected" }));

    expect(errors.join("\n")).toMatch(
      /\/entities\/editor-entity: must NOT have additional properties/,
    );
  });
});

describe("what an area does", () => {
  const roomWith = (...properties: ReturnType<typeof areaProps.start>[]) =>
    buildWam({
      mapUrl: "./room.tmj",
      name: "room",
      entityCollections: [{ url: "https://maps.example.test/props.json", type: "file" }],
      vendor: { manytowns: { plotType: "home" } },
      areas: [{ name: "here", tiles: { x: 1, y: 2, width: 3, height: 1 }, properties }],
    });

  it("accepts everything the compiler can write", () => {
    const wam = roomWith(
      areaProps.start(),
      areaProps.exit("../town.wam", "gate"),
      areaProps.personalArea("static", ["member"]),
      areaProps.jitsi("hall", { closable: true, width: 50, trigger: "onaction" }),
      areaProps.openWebsite("https://example.test/", { trigger: "onicon", allowAPI: false }),
      areaProps.speakerMegaphone("stage"),
      areaProps.listenerMegaphone("stage", true),
      areaProps.spatialAudioPoint("https://example.test/fire.ogg", { source: { x: 4, y: 5 } }),
      areaProps.spatialAudioZone("https://example.test/rain.ogg", { volume: 0 }),
    );
    expect(validateWam(wam)).toEqual([]);
  });

  it.each([
    ["a kind nobody knows", { type: "portal" }],
    ["a way out that leads nowhere", { type: "exit" }],
    ["a field nobody reads", { type: "start", color: "red" }],
    ["an owner that is not an id", { ...claim, ownerId: 7 }],
  ])("refuses %s", (_, property) => {
    const wam = roomWith();
    wam.areas[0]!.properties = [{ id: "one", ...property }];
    expect(validateWam(wam).join("\n")).toContain("/areas/0/properties/0");
  });

  it("refuses an area that is not a rectangle, and a room without its drawing", () => {
    const wam = roomWith();
    wam.areas[0]!.width = -32;
    expect(validateWam(wam).join("\n")).toContain("/areas/0/width");
    const { mapUrl: _, ...rest } = roomWith();
    expect(validateWam(rest).join("\n")).toContain("mapUrl");
  });
});
