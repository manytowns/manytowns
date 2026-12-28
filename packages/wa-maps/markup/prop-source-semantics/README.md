# Prop source semantics

These hash-bound records preserve trusted semantic fields independently from
crop and collision geometry. The candidate gallery resolves them before falling
back to source-family and geometry heuristics.

Do not edit the generated JSON files by hand. Adjust naming and classification
in the localhost prefab reviewer, regenerate the bounded gallery, then run:

```bash
python3 packages/wa-maps/tools/seed_prop_semantics.py
pnpm --filter @manytowns/wa-maps preview:prefabs
```

The seeder carries only current approved crops. Until a reviewer explicitly
accepts the whole semantic bundle, it records only fields that differ from the
heuristic fallback. Every entry is bound to the source SHA-256, exact source
rectangle, and selected-pixel SHA-256; collision-only retries keep the same
semantic identity. Passing `--check` verifies that the committed catalog matches
the current manifest and decision file without writing.
