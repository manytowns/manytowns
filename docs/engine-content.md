# Engine and game map content

This inventory records the content boundary at engine source
`ca2001cc105998e865bbeed6f66a33fd47649348` on `next`. The engine supplies building tools; a game supplies
the playable town. No stored or published map is migrated or removed by this change.

| Source at that commit                                                                    | Ownership and treatment                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/api/src/map-templates/starter-town.ts`                                         | Move the full plan to Anytown: ground, six buildings and interiors, homes/shop claims, notices, tables, sound zones, trees, props, spawn, names and descriptions. Remove the engine factory.                                 |
| `packages/api/src/map-templates/starter-street.ts`                                       | Move the road, three houses, cottage interior, trees, objects and spawn to Anytown. Keep only the generic `withWayOut` helper in its own API module.                                                                         |
| `packages/api/src/routes/manager/map-plans-routes.ts`                                    | Remove the implicit starter offer and concrete template selection. The starter copy's exit rectangle `{ x: 1, y: 17, w: 1, h: 2 }` belongs with Anytown's factory. Keep one-time `offered` maps and generic blank-map exits. |
| `packages/api/src/routes/manager/map-plans-page.ts`                                      | Replace fixed street/town labels, sizes and descriptions with game-supplied template metadata. Keep empty ground, size controls and generic editing.                                                                         |
| `packages/api/src/config.ts`                                                             | Replace the concrete starter arrival fallback with a neutral address. Preserve every explicit `START_ROOM_URL`. The game must publish its own arrival room.                                                                  |
| `packages/api/src/first-start/first-start.ts`                                            | Keep the generic, explicitly called `FirstTown`/`Greeter` installer. It has no built-in plan, person, lines, look or location. Replace the content-specific test with a small synthetic plan.                                |
| `packages/api/src/routes/manager/map-plans.ts`                                           | Keep saved plans, built/previous versions and the game's `withRooms` adapter unchanged. No template lookup is needed to reopen stored plans.                                                                                 |
| `packages/db/migrations/engine`                                                          | No town seeds: inserts install shared avatar assets and audit/notification machinery. Released migrations stay unchanged. Test worlds live only in API test support.                                                         |
| `assets/map-sheets`, `assets/lpc-everyday-garden`, pack catalogs and generated manifests | Keep shared sheets, sprite regions and credits. These are generic editor building blocks and are also needed by saved maps. They contain no starter placement plan. No art is added, removed or relicensed.                  |
| `rpgjs/src/server/settings.ts`                                                           | Already reads the game's explicit `START_ROOM_URL`; has no town plan or greeter fallback. Generic room/player runtime remains.                                                                                               |
| `scripts/gen-env.sh`, Compose and hosting defaults                                       | Separate hosting workstream owns these changes. The starter arrival URL in the environment generator must follow the game-supplied value.                                                                                    |

The starter plan tests move with their content to Anytown. Engine regressions use small synthetic plans
to cover zero/multiple templates, async factories, exact supplied exits/rooms, no-town startup,
unknown choices, old forms and legacy room adapters. The full no-game API suite continues to cover
papers, doors, tables, staff characters and Guide calls.

## Compiler rooms

`packages/wa-maps/src/build-lib.ts` also assembles developer and system rooms: the generator/spatial
tests, the art gallery and lobby, the module lobby/antechambers and event lounge. Its sandbox has six
claimable plots; `legacy` additionally includes the old hub and outpost, and `blockoutSpec` can add a
walkable concept preview. These are distinct from the removed starter town/street. Their builders,
fixed placements and emission policy require separate inspection when moving compiler content;
changing the compiler source closure also requires its two-commit golden update. The template
contract does not silently rewrite those rooms or any game's `GameMaps` implementation.

## Branch compatibility

This work starts from `next` at the commit above. At audit time `main` was
`58e9a68822dbc450607a9022397b1475f4ed6ea3`. `main` contains v0.4.3, navigation picture layer accounting,
home/shop draft retention, phone look-editor labels and setting artwork/hostname fixes that are not
all in `next`; `next` contains placed-figure controls and routing changes absent from `main`.

Do not replace one branch with the other to extract content. The API package version differs across
them and stays with its branch. No settings package or deployment configuration is changed here.
Integrators must reconcile those independent fixes before choosing a combined release.
