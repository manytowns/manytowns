# Prop semantic classifier suggestions

These generated records are a hash-bound naming layer between deterministic
source-atlas suggestions and the owner semantic catalog. They are proposals,
not accepted runtime names.

The importer consumes compact classifier responses, preserves names marked as
owner-authored, carries abstentions into manual review, and allocates stable
variant suffixes when several crops classify to the same label. The localhost
reviewer is the only place where a proposal becomes owner metadata.

Generated suffixes such as `_A` and `_B` are collision-safe placeholders. Keep
one only when it is a useful variant name; otherwise type a better unique name in
the reviewer. Classifier abstentions always require manual naming.

```bash
pnpm --filter @manytowns/wa-maps classify:prefab-semantics:import
pnpm --filter @manytowns/wa-maps preview:prefabs
pnpm --filter @manytowns/wa-maps classify:prefab-semantics:check
```

Do not edit generated JSON files by hand. A new classifier run replaces this
bounded directory after validating corpus, source, candidate, and selected-pixel
hashes. `markup/prop-source-semantics/` remains authoritative.
