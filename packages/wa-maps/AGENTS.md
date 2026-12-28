# Maps Package Instructions

- This package is the engine. It names no game: a game's own towns, world and release
  rules live with the game and reach the build as `GameMaps`
  (`src/game-maps.ts`). `gen` and `release:prepare` are run from the game's package.
- This package generates `.tmj` + `.wam` rooms, map scripts, tileset
  atlases, and WOKA collection metadata.
- `pnpm gen` is side-effecting. It writes `dist/`, may read modules from the
  platform DB, and rewrites the neutral `runtime-data/world/lpc-collection.json` handoff.
  Do not run it casually in a dirty tree or on the deployed host.
- Prefer the typed builder APIs over hand-written TMJ/WAM JSON. The map grammar and
  lint expectations are documented in `docs/maps.md`.
- Art packs must remain cataloged/licensed/shippable through the pack catalog. Do
  not bypass catalog lints or hand-wire licensed assets without attribution data.
- Art the project draws or generates for the maps follows the LPC style guides:
  the rules are `docs/art.md`. Draw with `tools/drawn_art_kit.py`, check with
  `tools/check_drawn_art.py` (one picture) and `tools/check_prop_shapes.py`
  (sizes, and a piece's views side by side); their tests hold every piece in
  `assets/generated/drawn` to them, and look at a piece in place on its map
  before asking for a merge.
- `../avatar-media/` owns the LPC compositor, marker processor, creator catalog
  generators, tests, and tracked catalog/swatch outputs. The same-named Python
  files under `tools/` are compatibility entrypoints only.
- `markup/promoted-prop-places.json` keeps props where they are on sheets that others have left. Add a
  sheet to it, with its rows and places from the promoted catalog, before you take props off that sheet:
  otherwise the rest move, staff of running towns have to let them in again, and maps change.
- `review:prefabs` writes the owner decision ledger and, by default, regenerates
  the promoted prefab TypeScript catalog plus bounded ignored atlases. Use
  `--no-publish` only with a copied decision ledger for isolated UI tests.
- Upload/deploy scripts mutate map-storage and may restart services.
  Use only when the task explicitly asks for map deployment.
- Production release preparation requires a reviewed canonical
  `v5b-h-evidence@1` candidate from the exact clean hydrated Linux checkout.
  Create it only at a new ignored path with `evidence:v5b-h prepare`, inspect it,
  and reproduce it with `evidence:v5b-h check`. A game with props of its own is named in both,
  as `--game <game>`. The authorization reference is a
  nonsecret review identifier. V5b-S is nonpublishable mechanics evidence and
  cannot substitute for V5b-H.
- `release:prepare` requires `WA_MAPS_V5B_H_EVIDENCE_PATH`, reproduces the
  candidate from one immutable source snapshot, builds from those captured
  bytes, and embeds it at `evidence/v5b-h/v5b-h-evidence.json` in one strict,
  unchanged `world-release@2` bundle. The archive digest binds the evidence;
  one Authentik WebAuthn approval binds the exact SemVer, predecessor, source,
  target, record, and complete escrow/freeze/deploy/publication/activation/
  recovery/unfreeze action set. Never regenerate, rezip, or reread `dist/`
  afterward. The root versioned-release coordinator must consume that same
  durably escrowed bundle; do not invoke its low-level publication/activation
  helpers independently, copy the LPC manifest, or restart API/avatar/`back` by
  hand.
- Public map and WOKA bytes are cached outside the application. Keep WAM map URLs
  and TMJ tileset/room-script URLs build-versioned, keep static WOKAs
  content-versioned, and reject hydrated LPC sheets unless they are native
  `192x256`. Stable URLs may not be reused across tile/frame geometry changes.
  Map-storage validates bundled relative assets as literal ZIP paths, so atlas
  and room-script build versions belong in physical filenames, not query strings.
- Compiler goldens: `COMPILER_SOURCE_CLOSURE_V1`
  (`src/spec/compiler-fingerprint.ts`) is the authoritative list — read the
  constant rather than trusting any prose summary of it, including this one.
  Beyond this package's `src/`, `packs/`, `palette/` LUTs, `schemas/`, and
  manifest/tsconfig, it reaches ACROSS packages:
  `packages/db/{src,package.json,tsconfig.json}`,
  `packages/api/src/world-registry.ts`, and the root
  `package.json`/`pnpm-lock.yaml`/`pnpm-workspace.yaml`/`turbo.json`. Those
  cross-package members are the ones that surprise people: a db schema edit or
  a `world-registry.ts` change must run this package's suite, and assuming
  otherwise has reddened `main`. Any closure change fails
  `test/compiler-golden.test.ts`
  until the goldens are re-blessed in TWO commits: (1) commit the source
  change, (2) from that clean commit regenerate compiler → shelter →
  two-modules fixtures (`test/fixtures/*/generate-current.ts`) and commit
  them separately. Never amend the source commit afterward (the golden pins
  its ancestry), and keep game client runtime scripts in `client/`, not
  `src/`, so UI tweaks stay outside the closure. Full procedure:
  `test/fixtures/compiler/README.md`.
- Visual QA: `pnpm --filter @manytowns/wa-maps preview` reads the current
  `dist/` and writes only gitignored bounded outputs. Room/layer output replaces
  one current directory; gallery output retains the newest three build IDs. Look at
  the pictures, and walk the map in the game, before approving a
  pixel-affecting generator or asset change.
