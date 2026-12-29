/** The lists of the props of a setting and a game (their `props` folders), put together with the
 * engine's. */
import { REPO_ROOT } from "@manytowns/wa-maps/src/env.ts";
import {
  gameFolder,
  propLayers,
  readyProps,
  type GameProps,
} from "@manytowns/wa-maps/src/game-props.ts";
import { gamePropFile } from "@manytowns/wa-maps/src/read-game-props.ts";
import { join } from "node:path";
import {
  loadWorldPropManifest,
  withMoreWorldProps,
  WorldPropManifestError,
  type WorldPropManifest,
} from "./prop-manifest.ts";
import {
  loadPropPresentationTaxonomy,
  withMorePropPresentation,
  type PropPresentationTaxonomy,
} from "./prop-taxonomy.ts";

export interface PropLists {
  manifest: WorldPropManifest;
  taxonomy: PropPresentationTaxonomy;
}

export function withPropsOf(props: GameProps, engine: PropLists): PropLists {
  // It says best what is wrong with them.
  readyProps(props);
  return propLayers(props).reduce(withLayer, engine);
}

function withLayer(engine: PropLists, props: GameProps): PropLists {
  // It brings only ground.
  if (props.sheets.length === 0) return engine;
  const file = (name: "manifest.json" | "taxonomy.json") =>
    join(REPO_ROOT, gamePropFile(props.game, name));
  const own = loadWorldPropManifest(file("manifest.json"));
  const drawn = new Set(props.sheets.flatMap(({ prefabs }) => Object.keys(prefabs)));
  const listed = new Set(own.items.map(({ prefabName }) => prefabName));
  const apart = [...drawn].filter((name) => !listed.has(name));
  if (apart.length > 0 || drawn.size !== listed.size) {
    throw new WorldPropManifestError([
      `the lists in ${gameFolder(props.game)}/props are of different props: make them again with game:props`,
    ]);
  }
  const manifest = withMoreWorldProps(engine.manifest, own);
  return {
    manifest,
    taxonomy: withMorePropPresentation(
      manifest,
      engine.taxonomy,
      loadPropPresentationTaxonomy(own, file("taxonomy.json")),
    ),
  };
}
