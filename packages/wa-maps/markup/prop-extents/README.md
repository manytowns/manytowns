# Prop-extent markup (owner review loop)

Before creating or re-marking a production TMX, run the non-destructive candidate
review from the repository root:

```bash
pnpm --filter @manytowns/wa-maps preview:prefabs
pnpm --filter @manytowns/wa-maps review:prefabs
```

It replaces only `preview/prop-candidates-current/` and never edits this folder
or the generated prefab catalog. The report shows source context, the native 32px
authoring clip, the byte-equivalent 32px runtime result, proposed collision, and
front/behind avatar probes. `likely` means the alpha segmentation is compact,
not that the candidate is approved. The localhost review UI records approval,
rejection, split requests, combine requests for incomplete fragments,
independent collision dispositions, semantic names, runtime classes, placement
tags, and composition anchors in
`markup/prop-candidate-decisions.json`. Naming and classification are proposed
automatically from source family, source region, and geometry before review;
`Auto high/medium/low` is proposal confidence, not approval. Owner edits show as
`Adjusted`, and the card can be reset to the generated proposal. If
`Lasso removed` is nonzero, do not copy the rectangle alone: the current parser
would restore those excluded pixels. Persist the reviewed mask or isolated clip
as part of the promotion change.

Rerunning `preview:prefabs` consumes this decision file. Split requests become
lineage-tagged `_S##` retry cards, collision-only corrections inherit the accepted
crop with collision reset to pending, and structural-field exclusions remain
visible in the source report. Old parent hashes are retained as review history
and reported as `superseded`, not as source-drift failures; they are not
active approvals. Pass `-- --ignore-decisions` only when a first-detector
baseline is specifically needed.

`Needs combine` is intentionally non-destructive: it marks a valid fragment that
must be paired with adjacent art and leaves the candidate visible for a later
relationship-aware retry. Record the intended counterpart in the review note.

Layers per .tmx:

- **extents**: one rectangle per sprite, semantically named
  (`DOOR_RUSTIC_RED`, `TREE_AUT_TITAN`,
  `CHEST_GOLD_B`). Names live in names.json keyed by box geometry
  (@x_y_w_h) — edit names THERE (or in Tiled; then re-freeze) and re-run
  `tools/apply-names.py`.
- **footprints** (trees/containers): ground-contact area, same name.
  Omitted = bottom row, full width.

Box classes (Tiled Properties panel): none = owner-drawn; `auto` =
first-pass survivor; `auto2` = second-pass re-split of a merge that
was rejected, drawn in yellow. Pixel-identical duplicate art was removed (tools/dedup-markup.py);
the sheets repeat each door 3-5x, so 33 unique doors is the real count.

Tools (all safe on owner-edited files; none re-run mark-prop-extents):

- tools/dedup-markup.py — removes pixel-identical duplicates
- tools/apply-names.py — applies names.json (geometry-keyed, idempotent)
- tools/render-markup.py — refreshes preview/markup/<sheet>-marked.png
- tools/contact-sheet.py — per-sprite crops + names, the naming surface

Review surfaces: preview/markup/<sheet>-marked.png (in-situ boxes) and
<sheet>-contact<N>.png (isolated crops). What is left after the auto2
review becomes the prefab catalogs.
