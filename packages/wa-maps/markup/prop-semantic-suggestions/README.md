# Prop semantic suggestions

These generated records are review starting points, not accepted asset metadata.
They bind a deterministic source-atlas classification to the source SHA-256,
candidate rectangle, and selected-pixel SHA-256. The owner catalog in
`../prop-source-semantics/` overrides this layer field by field.

Regenerate the bounded candidate gallery first, then run:

```bash
python3 packages/wa-maps/tools/suggest_prop_semantics.py
pnpm --filter @manytowns/wa-maps preview:prefabs
python3 packages/wa-maps/tools/suggest_prop_semantics.py --check
```

Do not edit generated JSON by hand. Improve source-atlas rules in
`tools/suggest_prop_semantics.py`, regenerate, and accept or adjust each bundle
in the localhost reviewer. Batch suggestions never set `metadataDecision`.
