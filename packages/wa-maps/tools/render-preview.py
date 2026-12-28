#!/usr/bin/env python3
"""Render a generated TMJ to PNG for visual QA (composites visible tile layers).

Usage: render-preview.py <map.tmj> <out.png> [zoom]
Tileset images resolve relative to the map file, exactly as the game loads them.
Also emits <out>-collision.png with a translucent red overlay on every
colliding cell, so prefab footprints are visually checkable.
"""

import sys
from pathlib import Path

from tmj_render import TmjRenderer, nearest


def main() -> None:
    map_path = Path(sys.argv[1])
    out_path = Path(sys.argv[2])
    zoom = int(sys.argv[3]) if len(sys.argv) > 3 else 2

    renderer = TmjRenderer(map_path)
    canvas = renderer.render()
    big = nearest(canvas, zoom)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    big.save(out_path)
    print(f"{out_path} ({big.width}x{big.height})")

    # Footprint QA overlay: translucent red on every colliding cell
    if renderer.collision_cells():
        cv_big = nearest(renderer.collision_overlay(canvas), zoom)
        cv_path = out_path.with_name(out_path.stem + "-collision" + out_path.suffix)
        cv_big.save(cv_path)
        print(f"{cv_path} (collision overlay)")


if __name__ == "__main__":
    main()
