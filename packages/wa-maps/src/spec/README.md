# Semantic map-generation contracts

This directory holds the contracts of the map generator. It is intentionally
side-effect free except for explicit compiler-source and artifact verification
functions. Importing a module does not read environment variables, query the
database, generate rooms, write `dist/`, or deploy anything.

## Modules

- `canonical-json.ts` implements `dystopia-cjson-v1` and domain-separated
  framed SHA-256. It is for semantic identity, not WAM/TMJ serialization.
- `cell-mask.ts` validates and normalizes full-frame `row-spans-v1` masks.
  Its frame-safe algebra composes masks without expanding them into dense room
  grids and projects prefab-local masks into complete room frames.
- `prng.ts` implements the exact `xoshiro256ss-sha256-v1` framing, forking,
  transition, rejection sampling, and golden vector.
- `compiler-fingerprint.ts` fingerprints the reviewed compiler closure directly
  from HEAD plus working-tree files. Production mode rejects dirty closure
  state.
- `rollout-flags.ts` captures closed rollout switches and the one discriminated
  external-module authority. Downstream code must not reread these values from
  the environment.
- `schema-types.ts` contains the corrected normalized contracts.
  The rectangular shell type intentionally has one parameterization authority.
- `validate-inputs.ts` provides cross-field validation and binding closure that
  JSON Schema alone cannot express.
- `rect-shell.ts` executes the one rectangular-shell parameterization program;
  masks and threshold/passage/approach ports produced here are authoritative
  for later materialization.
- `rect-room-shell-prefab.ts` is the production semantic definition of that
  rectangular shell; it contains no pack names, Wang colors, tile IDs, or GIDs.
- `room-spec.ts` closes the authored fixed-placement RoomSpec slice, including
  explicit TMJ/WAM metadata, one through sixteen fixed non-variant structural
  placements and one default start, canonical prefab-role/identity placement, named
  placement-port arrivals, external connection intent, wall-face projection,
  optional circulation reservations, deterministic furnishing zones, complete
  optional ground-surface coverage, one optional impassable water body, one
  optional impassable cliff mass, and exact semantic dependency closure. The
  bounded structural slice accepts the parameterized rectangular shell or the
  reviewed static Paneled House exterior revisions; it is not a general
  static-sprite registry. Terrain-free rooms and furnishing stay restricted to
  one full-frame rectangular shell.
- `map-ir.ts` closes the renderer-independent materialized slice: projected
  placement/port masks, render contributions, endpoints, connections, and
  aggregate spatial authority plus circulation, exact furnishing claims, and
  planner-owned hydrology/elevation/route/foundation records.
- `wall-face-projection.ts` derives disjoint primary-ceiling and projected-face
  masks from physical wall authority through the pure LPC wall planner.
- `materialize-room-spec.ts` performs the fixed structural-placement
  `RoomSpecV1 -> MapIRV1` transition. Shell parameters or reviewed static masks,
  openings, wall geometry, collision, clearance, ports, endpoints, render
  masks, circulation, hydrology, elevation, furnishings, routes, and
  foundations derive before lowering.
- `validate-map-ir.ts` is the early semantic/navigation gate. It checks visible
  occupancy, collision, clearance, re-materialized binding/placement/port/render
  provenance, direction-matched thresholds, contiguous inward approaches,
  exact perimeter-opening ownership, single-rectangle emission policy, required
  ports, projected wall faces, optional connected circulation reservations,
  deterministic multi-zone furnishing claims, independently replayed
  hydrology/elevation/route/foundation provenance, a default start outside port
  clearance, every endpoint area, and isolated walkable cells before
  RoomBuilder or GIDs exist. It also caps dense connectivity work before
  allocation.
- `surface-patches.ts` validates and composes the first active terrain family:
  complete room-frame ground corner masks with deterministic priority and
  equal-priority ambiguity rejection.
- `hydrology-planner.ts` derives collision, corner geometry, and exact
  shoreline write authority from one canonical, nonempty,
  four-neighbor-connected impassable-water mask.
- `connected-cell-mass.ts` contains the renderer-neutral connected-mask
  derivation shared by hydrology and solid cliffs.
- `elevation-planner.ts` closes the first elevation subset: one canonical,
  connected, corner-faithful impassable cliff mask derives exact collision,
  corner geometry, and paths-band write authority. The opt-in T5b subset may
  derive one rectangular south-facing in-band face from an authored row count;
  that face remains inside unchanged cliff collision. It deliberately rejects
  walkable tops, ramps, shelves, stepped faces without reviewed roles, and
  visually filled non-colliding gaps.
- `route-planner.ts` performs bounded deterministic orthogonal corridor search
  between functional terminals. Fixed-width footprint states avoid structural
  occupancy/collision, and the selected route mask is the sole source of its
  canonical corner-vertex surface geometry. Every room's route searches share
  one exact aggregate state budget.
- `foundation-planner.ts` derives each structure ground plan from independently
  materialized placement bounds and proves its route enters only through the
  target placement-port threshold.
- `current-shelter.ts` is the first executable authored RoomSpec and retains the
  approved 32-pixel, 16-by-12-cell Shelter contract.
- `current-shelter-v2-candidate.ts` is the unselected executable LPC interior
  proof: a deep north wall, two exits, one connected circulation reservation,
  and three deterministic furnishing zones.
- `current-shelter-v3-production-candidate.ts` retains the owner-approved
  validation identity and composition source for the production Shelter: one
  20-by-18 shell divided into four
  avatar-scaled rooms by semantic partitions, with three internal passages,
  partition-backed furnishing support, one protected circulation network, and
  exact named-host countertop composition. Selected zones opt into reviewed
  per-sprite north-wall projection so upright furniture overlaps its support
  wall while floor-deep beds retain their physical depth; omission preserves
  the legacy art-edge contract. Its validation identity remains unselected;
  `current-shelter-production.ts` performs the exact nine-leaf canonical
  identity adaptation used by `buildAllRooms`.
- `planning-identity.ts` closes planned instance-key ordering and structural
  variant member/selection signatures without implementing spatial search.
- `wam-properties.ts` lowers corrected spatial-audio templates to the exact
  ordered WAM extension shape, including null omission and fixed-point units.
- `json-schema.ts` compiles the wire schemas under `schemas/semantic/` and
  reports deterministic input errors.
- `world-spec.ts` closes the shadow room-inventory, lifecycle, registry-intent,
  publication-profile, and cross-room topology contract. It is not the complete
  WorldSpec terrain/RoomSpec/MapIR surface.
- A game's `src/spec/current-world-spec.ts` classifies its rooms,
  including conditional legacy and development-only rooms.
- `world-room-catalog.ts` derives the rich audit catalog and its explicit
  shadow selection candidate set, plus a one-way compatibility projection to
  the existing `room-manifest@1` shape.
- `world-topology-shadow.ts` compares emitted WAM exits with one declared
  profile and returns deterministic, non-enforcing inventory/start/topology
  diagnostics.
- `build-inputs.ts` assembles the immutable input root, verifies its file
  closure, and computes `inputSnapshotHash` while deliberately excluding only
  the executing compiler fingerprint.

## Validation order

Callers should use this order:

1. call `validateBuildInputs` and retain its normalized return value;
2. capture every typed referenced file with `verifyBuildInputFiles` and retain
   its immutable byte-snapshot return;
3. compute `inputSnapshotHash` from that same value;
4. only then invoke a materializer or planner with that same normalized value
   and the captured bytes (or a private staging tree written from those bytes).

`validateBuildInputs` includes closed-schema and cross-field validation; callers
must not discard its normalized return. No invalid or partially normalized
object may be hashed or consumed as a build input.
Reopening a live source pathname after verification is not permitted: it would
reintroduce a check/use race in which verified bytes and consumed bytes differ.
`build-inputs.schema.json` closes every currently typed BuildInputs boundary.
Its WorldSpec, RoomSpec, and policy payload slots remain canonical JSON until
the complete compiler-facing families land. The separately validated
`world-spec@1` room-inventory shadow is deliberately not wired into that slot:
doing so would imply build-selection authority before dynamic-module and
registry parity gates exist. A recursive field-name guard rejects credential
and host/deployment metadata inside the opaque slots.

Full-frame mask identity is explicit. Room frames use `room/<roomId>`, static
prefab-local frames use `prefab/<prefabId>`, and transformed local frames use
`prefab/<prefabId>/transform/<transform>`. Translation into a room produces a
room-frame mask rather than inventing another local coordinate identity.

## Compatibility boundary

WAM collection URLs are derived from the normalized captured `playBaseUrl`.
The exact absolute Furniture then Office strings, in that order, participate in
BuildInputs identity and WAM bytes. Production supplies the runtime base to
room assembly explicitly; pure room builders consume the resolved pair and do
not read environment state.

`buildAllRooms` selects the owner-accepted four-room Shelter provider:

```text
RoomSpec -> MapIR -> semantic validation -> RoomBuilder lowering -> TMJ/WAM validation
```

The selected RoomSpec is produced by a fail-closed production adapter over the
retained Shelter-v3 validation source. It rewrites only the canonical room ID,
WAM path, four display strings, and three room-frame identities. Normalizing
those nine leaves makes RoomSpec, MapIR, TMJ, and WAM byte-identical to the
owner-reviewed candidate. The retained 16-by-12 procedural and semantic
Shelter builders plus their checked-in goldens remain independent exact-byte
lowerer oracles and an unselected rollback implementation.

The active terrain families compose authored ground corner-vertex patches,
planner-owned route patches, and structure-owned foundation patches by
priority, then lower that ground once before structural art. One optional
hydrology body derives collision and shoreline geometry from its authored
water mask; its renderer overlays water vertices onto the final effective
ground grid and writes only the derived mask on the `water` band. One solid
cliff similarly derives collision and corner geometry from its authored mask,
writes only its derived extent on `paths`, and remains below the avatar. An
explicit T5b projection may resolve that surface through a composite reviewed
top/rim plus lip/strata/base backend, but its painter cannot add collision and
its exact face mask must remain inside the authored cliff.
Route search consumes semantic endpoints and replayed authoritative spatial
masks plus cliff visual clearance; foundations derive from materialized
structural-occupancy hulls and the route target threshold, excluding semantic
approach padding from the footprint. Neither path lets backend art choose
geometry. Surface materials, routes, and foundations never mutate
occupancy, collision, or clearance; hydrology and elevation contribute
collision only through MapIR mask algebra. The LPC interior slice similarly
keeps physical walls as collision authority while declared face projection and
exact furnishing claims own art; the lowerer applies MapIR collision once.
Both Shelter validation identities stay outside
`buildAllRooms`, WorldSpec selection, registry authority, upload allowlists,
and publication. The accepted Shelter-v3 composition enters production only
through its canonical identity adapter. These types and fixtures do not by
themselves activate map generation, retirement, upload, manifest publication,
or runtime artifact activation.

The outdoor cardinality slice bounds structures, required routes, and
foundations at sixteen each. Prefab uniqueness, pairwise physical spacing,
disjoint thresholds, target/priority uniqueness, aggregate route-search cost,
same-material shared-route cells, and unrelated-route/foundation exclusion are
validated before lowering. Multiple structural paint plans initially require
reviewed static-exterior bindings; exact write claims are preflighted as one
canonical set. This capability does not select or re-author Main Street.
