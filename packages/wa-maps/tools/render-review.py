#!/usr/bin/env python3
"""Render the current full-room visual-review set for generated maps.

Usage: render-review.py [out-dir]   (default: ./preview/rooms-current)

Produces, per room in dist/: a full-map render, plus 3x game-zoom crops of the
POIs declared in tools/review-pois.json (players see ~15x10 tiles, so full-map
renders hide legibility problems — always review the POI crops too). The output
directory is replaced on every run, so removed rooms cannot leave stale images.
"""

import shutil
import sys
from pathlib import Path

from review_pois import review_pois
from tmj_render import TmjRenderer, crop_with_background, nearest

PKG = Path(__file__).resolve().parent.parent
DIST = PKG / "dist"
CROP_W, CROP_H, ZOOM = 16, 11, 3


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else PKG / "preview" / "rooms-current"
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True, exist_ok=True)
    pois = review_pois()

    for tmj_path in sorted(DIST.rglob("*.tmj")):
        room = tmj_path.relative_to(DIST).with_suffix("")
        slug = str(room).replace("/", "-")
        renderer = TmjRenderer(tmj_path)
        canvas = renderer.render()
        collision = renderer.collision_overlay(canvas)
        tile = renderer.tile_width
        canvas.save(out / f"{slug}-full.png")
        if renderer.collision_cells():
            collision.save(out / f"{slug}-full-collision.png")
        for poi in pois.get(str(room), []):
            tx, ty = poi["x"], poi["y"]
            box = (tx * tile, ty * tile, (tx + CROP_W) * tile, (ty + CROP_H) * tile)
            nearest(crop_with_background(canvas, box), ZOOM).save(
                out / f"{slug}-poi-{poi['name']}.png"
            )
            nearest(crop_with_background(collision, box), ZOOM).save(
                out / f"{slug}-poi-{poi['name']}-collision.png"
            )
        print(f"{slug}: full + collision + " f"{len(pois.get(str(room), []))} POI crop pair(s)")
    print(f"review set in {out}")


if __name__ == "__main__":
    main()
