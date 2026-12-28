# Hermetic two-module build mechanics fixture

This is the bounded clean-clone mechanics substitute for the RFC-0001 Rev 2.1.1
§5.2 fixture. It freezes a real checked-module input snapshot and canonical
mechanics evidence for a module lobby plus two generated antechambers. It does
not satisfy literal elected credit-file byte parity. The four evidence documents
are:

- `build-inputs.json`
- `build-manifest.json`
- `validation-report.json`
- `artifact-digests.json`

The `inputs/` directory is their immutable file closure. It contains the exact
module rows, selected catalog/binding/prefab snapshots, palettes, live registry
oracle, individual `sameWorld` responses, and WAM ordering profile referenced by
`build-inputs.json`. It also contains `runtime-source-manifest.json`, which names
every production atlas/credit consumer identity while explicitly mapping it to
a bounded fixture substitute. Every substitute has a versioned generator ID,
real byte length, and SHA-256 digest. Catalog capture is a transitive closure:
every folder named by an ordered `creditFiles` reference is itself captured,
including cross-folder and nested notice targets. The authoritative
`CHARACTER_SOURCE_FOLDERS` set is represented by two explicit dependencies: the
undead marker-preprocessing source and the Universal LPC WOKA source.
BuildInputs uses the schema-safe semantic selection ID `undead-lpc-pack`, while
the captured catalog record and every physical path retain the authoritative
folder name `undead lpc pack`.

The manifest is self-contained and clean-clone-safe. For each of all 40
`SHIPPED_PACKS` entries, the harness generates a low-entropy, sparse,
project-owned PNG with the exact declared source geometry and unique
deterministic marker pixels. For each exact, source/target-deduplicated credit
identity, it generates project-owned proxy text solely from the captured
catalog metadata for the physical source folder (not the composed record that
points at it). Legacy `creditsFile` and ordered multi-file `creditFiles` records
use the same production resolver. It never opens ignored production files below
`assets/`. Its own byte
length and digest are captured in `BuildInputs.policies.fixtureHarness`, and
execution proves exact consumer-set equality plus canonical manifest ordering
against current `SHIPPED_PACKS` and captured attribution consumers before
generating bytes. Omissions, extras, order drift, owner/source confusion,
descriptor drift, and digest drift all fail closed. The registered lobby
packs have their own independent exact-order oracle.

The current captured closure contains the same 22 unique credit targets as the
hydrated production writer. In particular, the undead source contributes both
`credits/universal-lpc-generator/CREDITS.csv` and
`credits/universal-lpc-generator/LICENSE`; the shared CSV target is still emitted
only once.

The fixture captures `https://play.two-module-fixture.invalid` as its normalized
`playBaseUrl`. Every generated WAM receives, in exact order, the absolute
Furniture and Office collection URLs derived from that captured base; those
final strings are part of BuildInputs identity and the byte evidence.

This fixture proves compiler mechanics, production consumer-set/order closure,
source geometry handling, target paths, transforms, and physical output
inventory. It deliberately does **not** claim production-art pixel parity or
production credit-file byte parity; Shelter remains the exact current-art
compatibility golden. `build-manifest.json` therefore records
`fixtureProfile: "hermetic-substitute"` and `publishable: false`.

The normal test suite also verifies the complete catalog credit-source to
emitted-target mapping without opening `assets/**`. A hydrated environment may
separately enable the legacy fail-closed production credit-file existence
preflight:

```sh
WA_MAPS_V5B_H_VERIFY_CREDITS=1 \
  pnpm --filter @manytowns/wa-maps exec vitest run test/attribution.test.ts
```

Only the exact value `1` enables this preflight. Unset or `0` leaves that
filesystem test visibly skipped; any other value fails the suite. When enabled,
every detailed credit source elected by the shipped catalog must exist as a
regular file at its exact
`assets/<creditFiles.folder>/<creditFiles.path>` path. This check does not make
the V5b-S fixture publishable and does not satisfy, prove, or capture the
publishable V5b-H evidence bundle.

Execution uses one immutable byte snapshot rather than a verify-then-reopen
sequence. It reads the complete `inputs/` tree once, copies those captured bytes
to a private temporary verification root for the standard BuildInputs/WAM
semantic checks, and serves every later palette, LUT, collision, WAM, and
metadata read from the same in-memory snapshot. `build-inputs.json` bytes are
also parsed as the execution authority and must canonically equal the supplied
object.

Each substitute is regenerated from its captured descriptor and checked against
the manifest digest and length. Synthetic atlas buffers are written to a private
temporary source tree, and cloned pack descriptors point the path-based PNG
decoder only at that tree. Generated credit-proxy buffers pass directly through
the production writer's optional `creditSourceBytes` seam; production leaves
that option unset and retains its existing direct-copy behavior.

Checked-input and harness-source capture is link-safe. The fixture rejects a
symlinked input root or any intermediate/final symlink, opens regular files with
`O_NOFOLLOW`, validates the descriptor with `fstat`, proves its
`/proc/self/fd` real path remains at the exact confined path, and reads from that
same descriptor.

This makes V5b-S an explicitly Linux-only mechanics-evidence gate. There is no
weaker portable fallback: authoritative regeneration and verification must run
on a Linux host or inside the Linux release container. Platform-specific Vitest
suites skip cleanly on macOS and Windows; such a skip is not V5b-S evidence and
cannot substitute for the separate publishable V5b-H hydrated gate.

Because PNG bytes depend on the encoder runtime, `fixtureHarness` also captures
and enforces the Linux architecture and exact Node and zlib versions used for
synthesis. The pngjs version is covered by the compiler's lockfile fingerprint. A different runtime
must not silently bless different hashes; it requires an intentional toolchain
review and fixture refresh.

## What the executable capture does

The generator uses the production pure helpers to build the lobby and both
antechambers, rewrite shipped geometry, and process every entry in
`SHIPPED_PACKS`. The fixture calls the side-effect-bounded production
`writeMapRuntimeArtifacts` seam against an OS temporary directory. That is the
same function used by `writeDist` for:

- one-space TMJ/WAM serialization;
- the generated lobby door script;
- all 40 processed atlases and the synthetic atlas in every emitted map
  directory;
- generated main attribution; and
- every elected credit target at its actual nested emitted path, populated with
  the checked catalog-metadata proxy bytes.

The manifest's lobby compatibility section separately retains the exact eight
registered lobby packs. Distributed dependency closure is broader: it records
all 43 processed shipped packs plus the generated synthetic pack, assigns every
emitted per-room atlas path to exactly one dependency, preserves composed-pack
upstream markup provenance, and rejects any shipped attribution row not
reachable from a distributed or explicit pipeline dependency. Each dependency
record embeds the resolved ordered `creditFiles` list for every captured catalog
record and its exact deduplicated emitted attribution paths.

The fixture deliberately does not call the complete `writeDist` wrapper. That
wrapper also consumes local `.lpc-wokas` roster inputs, emits WOKA PNGs under
`dist`, and writes the manifest through an explicit neutral runtime-data
handoff outside the requested output directory. The shared runtime seam
excludes deployment-only
`BUILD_ID`, WOKA output, and unrelated zoo metadata. It never writes production
`dist`, uploads, restarts services, or deploys. Its temporary tree is removed in
a `finally` block. The remaining fixture orchestration lives outside the
production compiler closure, so `BuildInputs`, `artifact-digests.json`, and the
manifest each pin its source file and generator SHA-256 values separately.

The validation report checks every runtime artifact plus all pre-report input
and digest metadata. The manifest then records the report digest. The report,
manifest, and digest document name their self-reference exclusions explicitly;
none attempts an impossible self-hash.

The focused test also carries adversarial regressions for the independent lobby
collision oracle, synthetic atlas/credit-proxy descriptors and digests,
consumer-set completeness, cross-folder and nested target closure, physical
source-folder proxy authority, ordering, and the lobby TMJ's single safe
relative `script` property. That property must resolve to and digest-match the exact emitted
`lobby/module-lobby.js` artifact; path traversal is rejected.

The production atlas transform pass is real rather than mocked, but its inputs
are the bounded synthetic fixtures described above.

## Intentional refresh procedure

From the repository root, run:

```sh
pnpm --filter @manytowns/wa-maps exec tsx test/fixtures/build/two-modules/generate-current.ts
pnpm --filter @manytowns/wa-maps exec vitest run test/two-module-build-golden.test.ts
```

Then review all input, manifest, validation, and digest diffs. Do not regenerate
the fixture merely to silence a parity failure. Pack-order, script, atlas
inventory, collection URL, license, credit-path, graph, or artifact changes need
the corresponding implementation review.
