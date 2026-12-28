# Interior curation — reviewed source

`interior-curation.json` is the LIVE reviewed authority for the 122 interior
prop keys. The review log below says how it came to be what it is.
`tools/generate-interior-curation.ts` regenerates the production module
(`packs/interior-curation.generated.ts`) and the readable table
(`interior-curation.md`) from it; `--check` proves both match byte-for-byte.

## Review log

### 2026-07-26 — validation-track pixel review of the 16 low-confidence keys

All 16 keys were rendered in place at zoom 4 (`tools/validation/review-shortlist-room.ts`):
wall-mounts on a real band, floor keys on open floor.

- **8 horse-head keys** (`DARK_HORSE_HEAD_LEFT`, `GREY_HORSE_HEAD`,
  `GREY_HORSE_HEAD_FRONT_HAY_MOUTH`, `GREY_HORSE_HEAD_FRONT_VIEW`,
  `HORSE_HEAD_FRONT`, `HORSE_HEAD_FRONT_EATING`,
  `HORSE_HEAD_MOUNT_EATING_HAY`, `HORSE_HEAD_RIGHT`): CONFIRMED mounted
  stable-feeder horse heads (hay wisps visible on the eating variants).
  Remain **low + EXCLUDE** — they are correct art in the wrong room type;
  hold for a future stable scene. Exclusion text now records the review.
- **`HOUSEHOLD_OBJECT_AZ` / `BA` / `BB` / `BC`**: a coherent family of small
  filled bowls/pots (gold/ember contents; `BA` pale/liquid). Promoted
  low→medium, groups `cooking/decor` — tabletop vessel clutter alongside the
  bottles and plates.
- **`HOUSEHOLD_OBJECT_O`**: a small mantel CLOCK (case + white face).
  Reclassified freestanding→**on-surface** (host-surface support, facing S),
  medium confidence — it sits on furniture, not on the floor.
- **`HOUSEHOLD_OBJECT_SKULL`**: a human skull. Stays freestanding/floor
  (remains read correctly on the ground); promoted to medium with
  a place-sparingly note.
- **`TAN_GREY_PAPERS`**: two scattered sheets; stays on-surface (desk
  scatter); promoted to medium.
- **`WOOD_FRAMED_HOLE_2`**: a framed wall hatch/opening; stays wall-mount;
  promoted to medium as utility wall decor.

Distribution after review: confidence **76 high / 38 medium / 8 low**;
anchors **56 against-wall / 31 wall-mount / 13 on-surface / 8 floor-decal /
8 freestanding / 6 corner**. The planner's default exclusion set is now
exactly the 8 horse heads.

### 2026-07-31 — modular iron stove composition review

Evidence: the promoted source crops for `STOVE_PIPE_STRAIGHT_CLOSED`,
`IRON_STOVETOP`, and `IRON_STOVE_BURNING_A`, composited at common tile scale.

- **`IRON_STOVE_BURNING_A`** keeps its legacy against-wall role so omitted and
  automatic v1 recipe pools remain byte-stable. It also gains one reviewed
  exact-placement role: as the front firebox immediately south of an earlier
  `IRON_STOVETOP`. That alternate role is floor-supported and colliding; the
  named relation may not target counters, tables, or another hearth family.
- **`STOVE_PIPE_STRAIGHT_CLOSED`** is the matching ceiling-continuing pipe.
  Its lower opaque span matches the range stub; the open-ended straight
  variant is not used for this assembly.

The production candidate owns the pipe/range/firebox offsets through one
same-column helper. This preserves legacy automatic selection while making the
reviewed modular composition fail closed.
