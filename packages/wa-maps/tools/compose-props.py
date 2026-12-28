#!/usr/bin/env python3
"""Compose upstream LPC one-object-per-file sprites into a single props
atlas. Upstream
ships each object as its own variant sheet; this picks one variant each and
seats them tile-aligned into assets/lpc-composed/props.png (OGA-BY sources).

Atlas layout (32px tiles, 8 cols x 2 rows):
  (0,1) CRATE_LARGE   (1,1) CRATE_SMALL  (2,1) CAMPFIRE_LIT  (3,1) CAMPFIRE_UNLIT
  (4,0)-(4,1) TABLE_ROUND (1x2)          (5,1) CHAIR_S       (6,1) CHAIR_N
"""

from pathlib import Path

from PIL import Image

REPO = Path(__file__).resolve().parent.parent.parent.parent
UP = REPO / "assets/lpc-revised-upstream/Objects"
OUT = REPO / "assets/lpc-composed/props.png"
T = 32

atlas = Image.new("RGBA", (8 * T, 2 * T), (0, 0, 0, 0))


def put(src: Image.Image, sx, sy, w, h, dx, dy):
    atlas.alpha_composite(src.crop((sx * T, sy * T, (sx + w) * T, (sy + h) * T)), (dx * T, dy * T))


crate = Image.open(UP / "Furniture/Crate.png").convert("RGBA")
put(crate, 0, 1, 1, 1, 0, 1)  # big crossed crate
put(crate, 2, 1, 1, 1, 1, 1)  # small crate
fire = Image.open(UP / "Small Items/Fire, Camp.png").convert("RGBA")
put(fire, 0, 1, 1, 1, 2, 1)  # lit (frame 1)
put(fire, 0, 0, 1, 1, 3, 1)  # unlit wood pile
table = Image.open(UP / "Furniture/Table, Rough Wood.png").convert("RGBA")
put(table, 4, 0, 1, 2, 4, 0)  # round table, 1x2
chair = Image.open(UP / "Furniture/Seating/Chair, Dining A.png").convert("RGBA")
put(chair, 0, 4, 1, 1, 5, 1)  # brown, facing S
put(chair, 1, 4, 1, 1, 6, 1)  # brown, facing N

OUT.parent.mkdir(parents=True, exist_ok=True)
atlas.save(OUT)
print(f"wrote {OUT}")
