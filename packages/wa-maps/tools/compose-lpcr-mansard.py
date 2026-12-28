#!/usr/bin/env python3
"""Compose the lpcr-mansard fascia tiles.

The LPC-Revised mansard recipe (derived pixel-exact from the upstream Test
Landscape house; see docs in packs/building-bands.ts) needs exactly one
sub-tile composite: the horizontal deck fascia strip (roof-trim rel (5,0))
renders at dy=-8, straddling the deck-bottom row and the row below it. Tile
layers cannot express sub-tile offsets, so this tool bakes the straddle into
tile-aligned cells:

  col 0..2: flat-deck bottom row rel (1..3, 2)  +  fascia TOP 8px at cell foot
  col 3:    fascia BODY (strip rows 8..31 at cell top, foot transparent)

One row per roof family (6). Trim colorway per family is chosen by mean-color
distance between the family's gable block and each trim strip, seeded with the
ground-truth pairing (gable block 2 -> trim strip 1).

Reads  assets/lpcr-roofing/{flat-shingle-a,gable-shingle-a,roof-trim}.png
Writes assets/lpc-composed/lpcr-mansard.png (4 cols x 6 rows; gitignored,
       dev-composed + rsynced like the prefab atlases)
Prints the family -> trim strip mapping for packs/building-bands.ts.
"""

from pathlib import Path

import numpy as np
from PIL import Image

T = 32
ROOT = Path(__file__).resolve().parents[1] / ".." / ".." / "assets"
SRC = (ROOT / "lpcr-roofing").resolve()
OUT = (ROOT / "lpc-composed").resolve()

flat = Image.open(SRC / "flat-shingle-a.png").convert("RGBA")
gable = Image.open(SRC / "gable-shingle-a.png").convert("RGBA")
trim = Image.open(SRC / "roof-trim.png").convert("RGBA")

FLAT_ORIGINS = [(0, 0), (12, 0), (0, 4), (12, 4), (0, 8), (12, 8)]
GABLE_ORIGINS = [(0, 0), (12, 0), (0, 5), (12, 5), (0, 10), (12, 10)]
TRIM_ORIGINS = [(c, r) for r in (0, 3, 6) for c in (0, 12, 24, 36)]
# ground truth: gable block index 2 (0,5) pairs with trim origin (12,0)
TRUTH_PAIR = (2, TRIM_ORIGINS.index((12, 0)))


def tile(img: Image.Image, c: int, r: int) -> Image.Image:
    return img.crop((c * T, r * T, (c + 1) * T, (r + 1) * T))


def mean_color(img: Image.Image, box) -> np.ndarray:
    a = np.asarray(img.crop(box)).astype(np.float64)
    mask = a[:, :, 3] > 40
    return a[:, :, :3][mask].mean(axis=0)


def block_mean(img: Image.Image, origin, cols, rows) -> np.ndarray:
    c0, r0 = origin
    return mean_color(img, (c0 * T, r0 * T, (c0 + cols) * T, (r0 + rows) * T))


gable_means = [block_mean(gable, o, 5, 5) for o in GABLE_ORIGINS]
trim_means = [block_mean(trim, o, 12, 3) for o in TRIM_ORIGINS]

mapping: list[int] = []
for fi, gm in enumerate(gable_means):
    if fi == TRUTH_PAIR[0]:
        mapping.append(TRUTH_PAIR[1])
        continue
    dists = [float(np.linalg.norm(gm - tm)) for tm in trim_means]
    mapping.append(int(np.argmin(dists)))

sheet = Image.new("RGBA", (4 * T, 6 * T), (0, 0, 0, 0))
for fi in range(6):
    fo = FLAT_ORIGINS[fi]
    to = TRIM_ORIGINS[mapping[fi]]
    fascia = tile(trim, to[0] + 5, to[1] + 0)
    # fascia TOP 8px, positioned at the foot of the deck-bottom cell
    top8 = fascia.crop((0, 0, T, 8))
    # fascia BODY: strip rows 8..31 at the top of the cell
    body = Image.new("RGBA", (T, T), (0, 0, 0, 0))
    body.paste(fascia.crop((0, 8, T, T)), (0, 0))
    for dx in range(3):
        cell = tile(flat, fo[0] + 1 + dx, fo[1] + 2).copy()
        cell.alpha_composite(top8, (0, T - 8))
        sheet.alpha_composite(cell, (dx * T, fi * T))
    sheet.alpha_composite(body, (3 * T, fi * T))

OUT.mkdir(parents=True, exist_ok=True)
sheet.save(OUT / "lpcr-mansard.png")
print("wrote", OUT / "lpcr-mansard.png", sheet.size)
print("family -> trim strip mapping:", mapping)
print("trim origins:", [TRIM_ORIGINS[m] for m in mapping])
