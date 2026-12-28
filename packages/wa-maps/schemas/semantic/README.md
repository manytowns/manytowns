# Semantic JSON Schemas

These Draft-07 schemas validate normalized wire objects before TypeScript
normalizers or hashing. Every object is closed with `additionalProperties:
false`; adding an environment-derived or authored field therefore requires an
explicit schema review.

JSON Schema covers structural shape and basic ranges. Cross-field invariants
remain in the corresponding runtime validators, including:

- unsigned UTF-8 set ordering and Unicode NFC;
- canonical/maximal cell spans and full-frame rules;
- parameter-slot/resource closure;
- rectangular-shell sizing equality and opening geometry;
- RoomSpec dependency, room-boundary, endpoint, wall-face, circulation, furnishing,
  authority-anchored exterior site-prop cluster, hydrology/elevation (including nonempty
  four-neighbor connectivity and bounded in-band cliff-face projection),
  required-route, foundation, and external-connection closure;
- MapIR re-materialized boundary/binding/placement/port/render/circulation/furnishing/
  authority-anchored site-prop/hydrology/elevation/route/foundation provenance,
  direction/approach geometry,
  perimeter-opening ownership, and navigation;
- module-row digest equality;
- rollout gate policy;
- exact WAM compatibility collection strings;
- fixture file byte-length and digest checks.

The schemas cover the closed BuildInputs root and its compiler, catalog,
runtime, compatibility-oracle, rollout, and external-module children, as well
as canonical masks, corrected success/failure fixtures, the normative fixture
manifest envelope, and the separately executable WorldSpec room-inventory
shadow. The executable `room-spec@1` and `map-ir@1` schemas close the fixed
parameterized rectangular shell or the one reviewed static Paneled House
exterior, explicit open, sealed, or gated-sealed room boundary, typed wall-face
projection, optional circulation, deterministic furnishing-zone, authored
anchor-relative site-prop clusters bound to pre-route
structure/port/hydrology/elevation authority, ground-surface, single required ground-route,
single impassable-water-body, single impassable-cliff-mass with optional
south-facing face projection, and single
structure-foundation slice alongside its materializer and semantic gate.
`buildAllRooms` now selects that path for Shelter, with the retained legacy
builder serving as an independent exact-byte oracle and rollback
implementation. The shadow Shelter-v2 candidate proves the LPC interior
contracts without joining build selection. BuildInputs still carries
WorldSpec, RoomSpec, and policy payloads as recursive canonical JSON until a
later authority-integration gate gives those payloads build-selection
authority. The inventory shadow and the Shelter-v2 candidate remain
outside registry selection, publication, deployment, and runtime activation.
