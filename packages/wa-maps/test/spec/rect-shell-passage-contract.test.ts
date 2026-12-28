import { describe, expect, it } from "vitest";
import { cellMaskContains, type TilePointV1 } from "../../src/spec/cell-mask.ts";
import { RECT_ROOM_SHELL_PREFAB_V1 } from "../../src/spec/rect-room-shell-prefab.ts";
import { materializeRectShell } from "../../src/spec/rect-shell.ts";
import type { PrefabParameterBindingV1 } from "../../src/spec/schema-types.ts";

function northDoorBindings(northWallDepth?: number): PrefabParameterBindingV1[] {
  const bindings: PrefabParameterBindingV1[] = [
    {
      slotId: "floor",
      value: { kind: "resource-id", value: "floor.square-brick-grey" },
    },
    { slotId: "height", value: { kind: "integer", value: 8 } },
    {
      slotId: "openings",
      value: {
        kind: "rect-shell-openings",
        value: [
          {
            id: "north-door",
            side: "north",
            offsetTiles: 3,
            widthTiles: 2,
            portType: "door",
            approachDepthTiles: 1,
            requiredConnection: true,
          },
        ],
      },
    },
    {
      slotId: "wall",
      value: { kind: "resource-id", value: "wall.brick-edging.grey" },
    },
    { slotId: "width", value: { kind: "integer", value: 8 } },
  ];
  if (northWallDepth !== undefined) {
    bindings.splice(2, 0, {
      slotId: "north-wall-depth",
      value: { kind: "integer", value: northWallDepth },
    });
  }
  return bindings;
}

describe("rect-shell north-door passage contract", () => {
  it("cuts the full two-row north-wall passage before reserving the inward approach", () => {
    const shell = materializeRectShell(RECT_ROOM_SHELL_PREFAB_V1, northDoorBindings(2));
    const port = shell.ports[0]!;

    expect(shell.ports).toHaveLength(1);
    expect(port.thresholdMask.spans).toEqual([{ rowOffset: 0, startOffset: 3, endOffset: 5 }]);
    expect(port.passageMask.spans).toEqual([
      { rowOffset: 0, startOffset: 3, endOffset: 5 },
      { rowOffset: 1, startOffset: 3, endOffset: 5 },
    ]);
    expect(port.approachMask.spans).toEqual([{ rowOffset: 2, startOffset: 3, endOffset: 5 }]);

    const passage: TilePointV1[] = [
      { x: 3, y: 0 },
      { x: 4, y: 0 },
      { x: 3, y: 1 },
      { x: 4, y: 1 },
    ];
    expect(passage.map((point) => cellMaskContains(shell.masks.occupancy, point))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(
      [
        { x: 2, y: 0 },
        { x: 5, y: 0 },
        { x: 2, y: 1 },
        { x: 5, y: 1 },
      ].map((point) => cellMaskContains(shell.masks.occupancy, point)),
    ).toEqual([true, true, true, true]);
  });

  it("keeps an omitted north-wall depth equivalent to the legacy explicit depth of one", () => {
    const defaultShell = materializeRectShell(RECT_ROOM_SHELL_PREFAB_V1, northDoorBindings());
    const explicitLegacyShell = materializeRectShell(
      RECT_ROOM_SHELL_PREFAB_V1,
      northDoorBindings(1),
    );
    const defaultPort = defaultShell.ports[0]!;

    expect(defaultShell.northWallDepth).toBe(1);
    expect(
      defaultShell.resolvedBindings.find((binding) => binding.slotId === "north-wall-depth"),
    ).toEqual({
      slotId: "north-wall-depth",
      value: { kind: "integer", value: 1 },
      source: "default",
    });
    expect(defaultPort.thresholdMask.spans).toEqual([
      { rowOffset: 0, startOffset: 3, endOffset: 5 },
    ]);
    expect(defaultPort.passageMask).toEqual(defaultPort.thresholdMask);
    expect(defaultPort.approachMask.spans).toEqual([
      { rowOffset: 1, startOffset: 3, endOffset: 5 },
    ]);
    expect(defaultShell.masks).toEqual(explicitLegacyShell.masks);
    expect(defaultShell.ports).toEqual(explicitLegacyShell.ports);
  });
});
