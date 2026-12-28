# Compiler fingerprint golden

`current/compiler-fingerprint.json` identifies the exact reviewed compiler
source closure used by the compatibility fixtures. Its `gitCommitSha` is the
**source commit**, not necessarily the fixture commit that later adds this
file. This avoids an impossible commit-hash self-reference: the test compares
every fingerprint field except the commit and the version string made from it.

Development fixtures may temporarily record an exact dirty fingerprint while
the feature worktree is uncommitted. Such a fixture is not publishable.

Regenerate only after reviewing a compiler-closure change:

```bash
pnpm --filter @manytowns/wa-maps exec tsx test/fixtures/compiler/generate-current.ts
```

Shelter's `current` manifest and the two-module fixture's top-level `.compiler`
object track this current compiler fingerprint. Generate it first, then
regenerate those dependent fixtures. The API registry oracle, including the
two-module fixture's `compatibilityOracle.compiler`, owns an independent frozen
compiler snapshot and must not be reblessed for an unrelated compiler-closure
change.

For a publishable update, use two commits:

1. commit the reviewed compiler-closure source changes;
2. from that clean source commit, regenerate this fingerprint and all dependent
   fixtures, then commit only fixture/test/documentation paths.

The second commit must not change any path in `COMPILER_SOURCE_CLOSURE_V1`.
