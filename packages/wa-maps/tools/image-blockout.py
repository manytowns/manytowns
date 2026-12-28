#!/usr/bin/env python3
"""AI-concept -> walkable blockout: snap pseudo-pixels, quantize, slice to a
throwaway tileset + grid JSON that src/rooms/blockout.ts consumes.

Usage: image-blockout.py <concept.png> <out-dir> [map-w-tiles] [map-h-tiles] [art-px]

Pipeline (pixeldetector-style, self-contained):
  1. resample the concept DIRECTLY to the true-pixel target: art-px per tile
     (default 16 — matches Direction A's 16px-at-2x density standard, so
     blockouts sit at the same chunkiness as our pack art). Use a >=2K source:
     a 1K image over a 40-tile map leaves <32 source px per tile and smears.
  2. palette-quantize (64 colors) for cohesion
  3. upscale nearest to 32px tiles (crisp pixels, no AA mush)
  4. slice into 32px cells, dedupe identical tiles -> compact tileset PNG
  5. emit blockout-grid.json (tile index per cell) for the TS room builder

Output is a PLACEHOLDER-ONLY artifact (AI terrain stays banned for shipped
maps).
"""

import json
import sys
from pathlib import Path

from PIL import Image

TILE = 32
COLORS = 64


def main() -> None:
    src = Path(sys.argv[1])
    out = Path(sys.argv[2])
    map_w = int(sys.argv[3]) if len(sys.argv) > 3 else 40
    map_h = int(sys.argv[4]) if len(sys.argv) > 4 else 28
    art_px = int(sys.argv[5]) if len(sys.argv) > 5 else 16
    if TILE % art_px != 0:
        raise SystemExit(f"art-px {art_px} must divide {TILE}")
    out.mkdir(parents=True, exist_ok=True)

    im = Image.open(src).convert("RGB")
    if im.width < map_w * art_px:
        print(
            f"WARN: source {im.width}px wide < true-pixel target {map_w * art_px}px — "
            "result will smear; use a higher-resolution concept (2K/4K).",
        )
    # one resample straight to the true-pixel grid, then quantize + upscale
    small = im.resize((map_w * art_px, map_h * art_px), Image.LANCZOS)
    small = small.quantize(COLORS, method=Image.MEDIANCUT).convert("RGB")
    im = small.resize((map_w * TILE, map_h * TILE), Image.NEAREST)

    # slice + dedupe
    tiles: dict[bytes, int] = {}
    order: list[Image.Image] = []
    grid: list[int] = []
    for ty in range(map_h):
        for tx in range(map_w):
            cell = im.crop((tx * TILE, ty * TILE, (tx + 1) * TILE, (ty + 1) * TILE))
            key = cell.tobytes()
            if key not in tiles:
                tiles[key] = len(order)
                order.append(cell)
            grid.append(tiles[key])

    columns = 24
    rows = (len(order) + columns - 1) // columns
    sheet = Image.new("RGB", (columns * TILE, rows * TILE), (0, 0, 0))
    for i, cell in enumerate(order):
        sheet.paste(cell, ((i % columns) * TILE, (i // columns) * TILE))
    sheet.save(out / "blockout-tileset.png")

    (out / "blockout-grid.json").write_text(
        json.dumps(
            {
                "width": map_w,
                "height": map_h,
                "columns": columns,
                "tileCount": columns * rows,
                "imageWidth": columns * TILE,
                "imageHeight": rows * TILE,
                "grid": grid,
                "source": src.name,
            },
        ),
    )
    print(
        f"{len(order)} unique tiles ({columns}x{rows} sheet) from {map_w}x{map_h} map"
    )


if __name__ == "__main__":
    main()
