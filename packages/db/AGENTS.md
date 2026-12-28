# DB Package Notes

- **`packages/db/src` is inside the compiler closure.** `COMPILER_SOURCE_CLOSURE_V1`
  (`packages/wa-maps/src/spec/compiler-fingerprint.ts`) fingerprints this
  package's `src/` alongside the map compiler's own sources, so a schema or type
  change here fails `packages/wa-maps/test/compiler-golden.test.ts` until the
  goldens are re-blessed. Run `pnpm --filter @manytowns/wa-maps test` for
  any change under `src/`, not just the db suite — treating this package as
  outside the closure has reddened `main`.
- Re-blessing is **two commits, never amended**: (1) commit the source change,
  (2) from that clean commit regenerate the compiler, shelter, and two-modules
  fixtures and commit them separately. The golden pins its ancestry, so amending
  the source commit invalidates it. Full procedure and the authoritative closure
  description live in `packages/wa-maps/AGENTS.md` and
  `packages/wa-maps/test/fixtures/compiler/README.md`.
- Expect an identity-only fixture delta for a pure schema change: the artifact
  digests move but no map bytes do. A changed `runtimeArtifacts` entry means the
  change reached map output and deserves review before it ships.
- **Every change here needs two migrations.** `migrations/engine/` makes a database with only the
  engine's tables, and is recorded in its own table (`drizzle.__engine_migrations`). A game
  with tables of its own keeps its database's migrations in its own folder, and has these tables too.
  Run `db:generate:engine` here and `db:generate` there, with the same hand-written triggers and
  grants. That folder says how to stage, number and grant, and tests that none is missing.
- `db:start:engine` refuses a database that already has other tables. Never point it at the live one.
