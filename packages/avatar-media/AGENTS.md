# Avatar Media Package Instructions

- This package owns the shared LPC compositor, marker preprocessing, creator
  catalog generators, their tests, and the generated catalog/swatch data, which Git ignores.
- `generated/lpc-catalog.json` is the API appearance-input allow-list. Both JSON
  files are generated outputs: do not hand-edit them. Regenerate through the
  package's tools against the hydrated private LPC source library.
- `tools/process-undead-pack.py` is hashed into every marker preprocessing
  manifest. Moving it may preserve its bytes; changing it requires a tool-version
  decision and regeneration/verification of the ignored marker manifest before
  any roster generation.
- The licensed Universal LPC library and raw undead pack remain under ignored
  `assets/`. Do not copy them here, commit them, or admit them to Docker context.
- Keep `lpc2woka.py` and `process-undead-pack.py` adjacent: runtime provenance
  verifies the exact processor file beside the compositor.
- Preserve the roster CLI's default output at `packages/wa-maps/.lpc-wokas` unless
  the map/world-release consumer changes in the same separately reviewed slice.
- API startup and avatar deployment readiness must fail closed when their required
  catalog is missing or invalid. Docker context exceptions must remain exact-file
  allow-lists.
- The thin `packages/wa-maps/tools/` entrypoints are compatibility adapters only;
  shared implementation and generated data belong here.
