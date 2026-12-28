# Map-generation compatibility fixtures

Fixtures in this tree are immutable evidence for the procedural-map migration.
Tests read them; tests never rewrite them. A generator is a deliberate review
tool, not a snapshot-update step in the normal test command.

## Inventory

| Fixture              | Authority captured                                                                                                 | Executable evidence                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| `compiler/current/`  | Exact compiler closure identity shared by compatibility manifests                                                  | `test/compiler-golden.test.ts`         |
| `shelter/current/`   | Exact pre-`buildId` Shelter TMJ/WAM bytes, serialization profile, digests, and compatibility facts                 | `test/shelter-golden.test.ts`          |
| `legacy/`            | Exact structured failure from the real empty-module `legacy=true` build                                            | `test/legacy-golden.test.ts`           |
| `build/two-modules/` | Complete successful module-lobby BuildInputs, manifest, runtime/metadata inventory, validation, and credit closure | `test/two-module-build-golden.test.ts` |

The registry fixture belongs to the game, since the hubs and rooms in it are the game's.

The successful two-module fixture contains `build-inputs.json`,
`build-manifest.json`, `validation-report.json`, and
`artifact-digests.json`, with explicit runtime/metadata arrays and no globs or
ellipses. Its generator executes the side-effect-free runtime-writing seam also
used by production `writeDist`; it never writes production `dist/` or the neutral
runtime-data handoff.
The legacy failure fixture remains separate evidence and does not substitute
for this successful build closure.

## Review and regeneration rules

1. Reproduce a fixture only through its checked-in generator or an explicitly
   documented capture command.
2. Review the source behavior change before updating expected bytes. Never
   regenerate solely because a test failed.
3. Review raw artifact diffs, manifest metadata, byte lengths, and SHA-256
   changes together.
4. Record the exact `CompilerFingerprintV1` that produced a compatibility
   golden. A branch name, short commit, or prose source label is insufficient.
5. Keep deployment-only values such as `buildId`, timestamps, credentials,
   host-local paths, and database URLs out of deterministic fixtures.
6. Commit the behavior change, generator change, artifacts, manifest, and test
   assertions as one reviewable unit.

Focused commands:

```bash
pnpm --filter @manytowns/wa-maps exec vitest run \
  test/compiler-golden.test.ts \
  test/shelter-golden.test.ts \
  test/legacy-golden.test.ts
```

Regenerate `compiler/current/compiler-fingerprint.json` first, after the source
closure is frozen. Shelter's intentional regeneration command and exact
serialization rules are documented in `shelter/current/README.md`. The
registry generator and its rules are documented in the API fixture directory
linked above.
