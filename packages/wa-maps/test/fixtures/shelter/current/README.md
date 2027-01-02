# Shelter compatibility oracle

This directory freezes the enumerable Shelter output at the procedural-map
migration boundary. It is deliberately a byte-level oracle, not a snapshot that
the test runner rewrites automatically.

The capture reproduces the production pack state by applying
`rewritePackGeometry` to Shelter's two art packs, then calling `buildShelter`
with the production return URL. It stops before `stampBuildId`, because that
property is a unique deployment fingerprint rather than room content. Files use
the output writer's exact `JSON.stringify(value, null, 1)` serialization, with
no trailing newline.

The checked-in WAM retains the exact absolute Furniture then Office collection
URLs derived from the capture's normalized `http://play.manytowns.localhost`
base. The URLs and their order are runtime behavior and byte-level compatibility
data, not incidental fixture formatting.

`golden.json` is the normative `shelter-golden@1` manifest. Its TMJ and WAM
records are literal repository-relative `JsonGoldenArtifactV1` values, so path,
byte length, and SHA-256 are all reviewed together. It also records the closed
semantic assertions required by RFC-0001 Rev 2.1.1.

The golden embeds the reviewed compiler fingerprint from the sibling
`compiler/current` fixture. Regenerate that fingerprint first after any source
closure change.

The compatibility test validates the checked-in raw artifacts and digests
before asking the retained legacy procedural and semantic oracles to reproduce
them. Production `buildAllRooms` no longer owns any Shelter recipe. Historical structural and
furnished recipes live only in the sibling `source` fixture directory; a game supplies any playable
copy. The
golden test still locks the legacy WAM key profile and collection order, proves
`door-to-lobby` is WAM-only, requires the empty `floorLayer`, and runs one
independent reachability proof for each of the two one-cell start markers. This
fixture therefore remains the lowerer compatibility and rollback oracle rather
than the current production composition.

To propose an intentional compatibility change:

1. Change the implementation and review the semantic impact.
2. Run `pnpm --filter @manytowns/wa-maps exec tsx test/fixtures/shelter/generate-current.ts`.
3. Review the raw TMJ/WAM diff and the updated SHA-256 values in
   `golden.json`.
4. Run the focused compatibility test before committing all affected files
   together.

Never regenerate these files merely to make a failing test pass.
