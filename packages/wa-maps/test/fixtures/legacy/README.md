# Legacy build failure fixture

`legacy=true` currently fails while constructing `hub/settlement`, before a
complete room inventory or world graph exists. The failure is retained as an
executable compatibility fact rather than pretending that a partial legacy
world can be validated.

`manifest.json` stores the fixture's expected-failure outcome and a literal
`JsonGoldenArtifactV1` record for `current-failure.json`: its checked-in
repository-relative path, byte length, and SHA-256. The test reads that record,
invokes the real `buildAllRooms` path, converts the thrown error into a stable
structured record, and compares the exact result with the artifact bytes.
The rollout object is complete and closed: only `includeLegacyRooms` differs
from the current legacy-oracle/direct-upload baseline.

A visual repair of the hub must be reviewed separately; that change may replace
this expected failure with a successful inventory fixture. Until then, this
fixture intentionally makes no inventory, exit, graph, or round-trip claim for
the world that failed during room construction.
