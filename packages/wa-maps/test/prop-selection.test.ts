import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { PROP_SEMANTICS } from "../packs/prop-prefabs.ts";
import {
  findPromotedProps,
  pickPromotedProp,
  type PromotedPropQuery,
} from "../packs/prop-selection.ts";

const ROADSIDE_SALVAGE: PromotedPropQuery = {
  classes: ["prop"],
  semanticRoles: ["salvage"],
  zoneTags: ["exterior", "roadside"],
  terrainTags: ["pavement"],
  placementAnchors: ["freestanding"],
  maxWidth: 1,
  maxHeight: 2,
};

describe("semantic promoted-prop selection", () => {
  it("returns only promoted props in stable name order", () => {
    const matches = findPromotedProps();
    const names = matches.map(({ name }) => name);

    assert.equal(matches.length, Object.keys(PROP_SEMANTICS).length);
    assert.deepEqual(
      names,
      [...names].sort((left, right) => left.localeCompare(right)),
    );
    assert.ok(matches.every(({ name }) => PROP_SEMANTICS[name] !== undefined));
  });

  it("requires every requested semantic tag and respects geometry limits", () => {
    const matches = findPromotedProps(ROADSIDE_SALVAGE);

    assert.ok(matches.length > 1);
    for (const { prefab, semantics } of matches) {
      assert.equal(semantics.class, "prop");
      assert.ok(semantics.semanticRoles.includes("salvage"));
      assert.ok(semantics.zoneTags.includes("exterior"));
      assert.ok(semantics.zoneTags.includes("roadside"));
      assert.ok(semantics.terrainTags.includes("pavement"));
      assert.ok(semantics.placementAnchors.includes("freestanding"));
      assert.ok(prefab.w <= 1);
      assert.ok(prefab.h <= 2);
    }
  });

  it("can hold a composition to a reviewed source palette", () => {
    const matches = findPromotedProps({
      packNames: ["props-reviewed-modern-trash-bins"],
      semanticRoles: ["street-furnishing"],
    });

    assert.ok(matches.length > 1);
    assert.ok(matches.every(({ prefab }) => prefab.pack === "props-reviewed-modern-trash-bins"));
  });

  it("excludes prior choices without changing the query vocabulary", () => {
    const first = pickPromotedProp(ROADSIDE_SALVAGE, "repair-yard:first");
    const remaining = findPromotedProps({
      ...ROADSIDE_SALVAGE,
      excludeNames: [first.name],
    });

    assert.ok(!remaining.some(({ name }) => name === first.name));
    assert.equal(remaining.length, findPromotedProps(ROADSIDE_SALVAGE).length - 1);
  });

  it("selects deterministically for a stable key and candidate set", () => {
    const reordered: PromotedPropQuery = {
      ...ROADSIDE_SALVAGE,
      zoneTags: ["roadside", "exterior"],
    };

    const first = pickPromotedProp(ROADSIDE_SALVAGE, "repair-yard:hero");
    const second = pickPromotedProp(reordered, "repair-yard:hero");
    assert.equal(first.name, second.name);
  });

  it("uses the choice key as a deterministic composition fork", () => {
    const names = new Set(
      Array.from(
        { length: 16 },
        (_, index) => pickPromotedProp(ROADSIDE_SALVAGE, `repair-yard:slot-${index}`).name,
      ),
    );

    assert.ok(names.size > 1);
  });

  it("fails clearly when no promoted prop matches", () => {
    assert.deepEqual(findPromotedProps({ semanticRoles: ["missing-test-role"] }), []);
    assert.throws(
      () => pickPromotedProp({ semanticRoles: ["missing-test-role"] }, "empty"),
      /no promoted props match query/i,
    );
  });
});
