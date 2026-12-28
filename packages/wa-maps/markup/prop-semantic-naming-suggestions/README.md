# Open prop naming suggestions

These generated, hash-bound records contain open-set visual naming proposals for
crops whose geometry has already passed owner review. They are layered with the
closed-set benchmark classifier suggestions and below
`prop-source-semantics/`, so owner-authored names remain authoritative.

Generate a bounded queue, record provider responses, and import them with:

```bash
pnpm --filter @manytowns/wa-maps preview:prefabs
pnpm --filter @manytowns/wa-maps classify:prefab-naming:plan
pnpm --filter @manytowns/wa-maps classify:prefab-naming:import
pnpm --filter @manytowns/wa-maps classify:prefab-naming:check
```

Do not edit the generated JSON files manually. Review, adjust, and accept names
through the localhost prefab reviewer. A future queue run skips crops already
covered here and prunes entries whose approved crop is no longer current.
If a provider truncates batched text, query each numbered contact-sheet cell
individually and assemble only complete responses; never infer a missing suffix.
