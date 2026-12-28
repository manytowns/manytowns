import { isBuiltRoomOf } from "./plan/built-paths.ts";
import { townSlug } from "./plan/map-plan.ts";
import { compareUtf8 } from "./spec/canonical-json.ts";
import { assertWorldSpecV1, type WorldSpecV1 } from "./spec/world-spec.ts";
import {
  plotTypeFromWam,
  validatePlotClassificationManifest,
  type PlotClassificationManifestV1,
  type PlotTypeV1,
} from "./plot-classification-contract.ts";

export * from "./plot-classification-contract.ts";

/** Project the independent plot authority from one validated WorldSpec. */
export function buildPlotClassificationManifest(
  worldSpec: WorldSpecV1,
): PlotClassificationManifestV1 {
  assertWorldSpecV1(worldSpec);
  const rooms = worldSpec.rooms
    .filter(
      (room): room is typeof room & { plotType: PlotTypeV1 } => room.plotType !== undefined,
    )
    .map((room) => {
      if (room.role === "sandbox") {
        throw new TypeError(
          `WorldSpec plot classification must not include sandbox room ${room.path}`,
        );
      }
      return { path: room.path, plotType: room.plotType };
    })
    .sort((left, right) => compareUtf8(left.path, right.path));
  return validatePlotClassificationManifest({
    schemaVersion: "plot-classification-manifest@1",
    rooms,
  });
}

/**
 * The rooms with homes in one build. Staff draw the town on the Maps page and may add a
 * house of homes or take one away, so the town's come from its own built rooms. Every
 * other room's are the WorldSpec's.
 */
export function builtPlotClassificationManifest(
  /** Every built room, by its address. */
  wams: ReadonlyMap<string, unknown>,
  world: WorldSpecV1,
): PlotClassificationManifestV1 {
  const town = [...wams].flatMap(([path, wam]) => {
    const plotType = isBuiltRoomOf(townSlug(), path) && plotTypeFromWam(wam, path);
    return plotType ? [{ path, plotType }] : [];
  });
  return validatePlotClassificationManifest({
    schemaVersion: "plot-classification-manifest@1",
    rooms: [
      ...buildPlotClassificationManifest(world).rooms.filter(
        ({ path }) => !isBuiltRoomOf(townSlug(), path),
      ),
      ...town,
    ].sort((left, right) => compareUtf8(left.path, right.path)),
  });
}
