# Engine and game map content

This inventory records the content boundary at engine source
`ca2001cc105998e865bbeed6f66a33fd47649348` on `next`. The engine supplies building tools; a game supplies
the playable town. No stored or published map is migrated or removed by this change.

| Source at that commit                                                                    | Ownership and treatment                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/api/src/map-templates/starter-town.ts`                                         | Move the full plan to Anytown: ground, six buildings and interiors, homes/shop claims, notices, tables, sound zones, trees, props, spawn, names and descriptions. Remove the engine factory.                                           |
| `packages/api/src/map-templates/starter-street.ts`                                       | Move the road, three houses, cottage interior, trees, objects and spawn to Anytown. Keep only the generic `withWayOut` helper in its own API module.                                                                                   |
| `packages/api/src/routes/manager/map-plans-routes.ts`                                    | Remove the implicit starter offer and concrete template selection. The starter copy's exit rectangle `{ x: 1, y: 17, w: 1, h: 2 }` belongs with Anytown's factory. Keep one-time `offered` maps and generic blank-map exits.           |
| `packages/api/src/routes/manager/map-plans-page.ts`                                      | Replace fixed street/town labels, sizes and descriptions with game-supplied template metadata. Keep empty ground, size controls and generic editing.                                                                                   |
| `packages/api/src/config.ts`                                                             | Replace the concrete starter arrival fallback with a neutral address. Preserve every explicit `START_ROOM_URL`. The game must publish its own arrival room.                                                                            |
| `packages/api/src/first-start/first-start.ts`                                            | Keep the generic, explicitly called `FirstTown`/`Greeter` installer. It has no built-in plan, person, lines, look or location. Only fresh maps get retryable setup receipts; existing towns never regain a missing or retired greeter. |
| `packages/api/src/routes/manager/map-plans.ts`                                           | Keep saved plans, built/previous versions and the game's `withRooms` adapter unchanged. No template lookup is needed to reopen stored plans.                                                                                           |
| `packages/db/migrations/engine`                                                          | No town seeds: inserts install shared avatar assets and audit/notification machinery. Released migrations stay unchanged. Test worlds live only in API test support.                                                                   |
| `assets/map-sheets`, `assets/lpc-everyday-garden`, pack catalogs and generated manifests | Keep shared sheets, sprite regions and credits. These are generic editor building blocks and are also needed by saved maps. They contain no starter placement plan. No art is added, removed or relicensed.                            |
| `rpgjs/src/server/settings.ts`                                                           | Already reads the game's explicit `START_ROOM_URL`; has no town plan or greeter fallback. Generic room/player runtime remains.                                                                                                         |
| `scripts/gen-env.sh`, Compose and hosting defaults                                       | Separate hosting workstream owns these changes. The starter arrival URL in the environment generator must follow the game-supplied value.                                                                                              |

The starter plan tests move with their content to Anytown. Engine regressions use small synthetic plans
to cover zero/multiple templates, async factories, exact supplied exits/rooms, no-town startup,
unknown choices, old forms and legacy room adapters. The full no-game API suite continues to cover
papers, doors, tables, staff characters and Guide calls.

## Compiler rooms

`packages/wa-maps/src/build-lib.ts` emits no rooms when neither a game nor a town plan supplies any.
An empty game's `town`/`rooms` callbacks also emit none. The former `legacy` flag never installs a
town, sandbox or outpost by itself.

Normal production builds emit the supplied town, the game's auxiliary rooms, and generic module
lobby/antechambers and event lounge facilities when there is a town. Generator/spatial proof rooms,
the art gallery and its lobby, and a supplied concept blockout require explicit `diagnostics: true`.
`build.ts` exposes that only as a typed development option, `main(game, { diagnostics: true })`;
ordinary and release builds leave it out. Ignored local files and the old legacy flag cannot enable it.

| Former runtime source                                                                     | Treatment                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/rooms/sandbox.ts`, `hub.ts`, `outpost.ts`                                            | Concrete layouts belong to a game. Exact historical source survives only in `test/fixtures/legacy/source`, for compatibility tests. Anytown receives the source references for optional game-owned copies.         |
| `src/rooms/shelter.ts`, `semantic-shelter.ts`                                             | Concrete authored room recipes move to `test/fixtures/shelter/source`; neither is a runtime export or default room.                                                                                                |
| `src/spec/current-shelter*.ts`, `src/lowering/shelter*compatibility.ts`                   | The fixed compositions, text, furnishings and visual bindings move beside their isolated Shelter oracles. Generic RoomSpec/MapIR types, materializers, lowerers, room shells and art packs stay in runtime source. |
| `src/rooms/{module-lobby,antechamber,lounge}.ts`                                          | Generic engine facilities remain. They never create a town or seed one without a supplied town.                                                                                                                    |
| `src/rooms/{test-room,test/spatial-bot,zoo/*}.ts`, `src/gallery`, `src/rooms/blockout.ts` | Explicit diagnostic tooling only; no implicit production emissions.                                                                                                                                                |

All paths in this table are under `packages/wa-maps`. The tracked map-file audit found no shipped
town WAM/TMJ outside test fixtures; seven other TMX files describe art-region extents, not towns.

`GameMaps.rooms` receives `{ entityCollections, viewerUrl, roomBuildings, legacy }`. `roomBuildings` retains all
saved constructor records keyed by paths without `maps/` and `.wam`, such as
`sandbox/build-sandbox`. A game-owned legacy builder consumes those records and keeps the same
canonical room paths, claim areas and overlay policy. No row, claim, NPC, overlay or saved map is
deleted or retired by this source change. Games that used the old rooms must adopt their source and
retain required room inventory before building a replacement world release. A source move does not
authorize dropping an existing room from a running world's inventory.

The compiler provenance is regenerated in two commits: source changes first, then compiler,
Shelter and two-module manifests from that clean source commit. The legacy failure oracle and
Shelter's raw compatibility map bytes remain unchanged; only their compiler identity is updated.

## Branch compatibility

This work starts from `next` at the commit above. At audit time `main` was
`58e9a68822dbc450607a9022397b1475f4ed6ea3`. `main` contains v0.4.3, navigation picture layer accounting,
home/shop draft retention, phone look-editor labels and setting artwork/hostname fixes that are not
all in `next`; `next` contains placed-figure controls and routing changes absent from `main`.

Do not replace one branch with the other to extract content. The API package version differs across
them and stays with its branch. No settings package or deployment configuration is changed here.
Integrators must reconcile those independent fixes before choosing a combined release.
