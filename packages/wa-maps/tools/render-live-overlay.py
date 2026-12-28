#!/usr/bin/env python3
"""Lay a room's hand-placed editor props over its rendered tiles.

A compiled room is only half of what players see: staff dress it in the
in-game editor and those props live in the served WAM, not in the build. This
pastes each WAM entity's picture onto a render-preview.py image so a ground or
layout change can be judged against the dressing it will sit under.

Usage:
  render-live-overlay.py <room.png> <room.wam> <collections-dir> <out.jpg>
                         [--crop name=x0,y0,x1,y1 ...] [--zoom N]

<room.png> is a zoom-1 render (render-preview.py <tmj> <png> 1). <room.wam> is
a local file: fetch the live one first, for example with
  curl -s https://<maps-host>/maps/<room>.wam -o room.wam
<collections-dir> is dist/collections. Crops are in tiles and are written
beside <out.jpg> as <out>-<name>.jpg at --zoom (default 2). Read-only apart
from the files it writes.
"""

import glob
import json
import os
import sys

from PIL import Image

TILE = 32


def load_catalog(collections_dir: str) -> dict:
    catalog = {}
    pattern = os.path.join(collections_dir, "**", "*.json")
    for path in glob.glob(pattern, recursive=True):
        try:
            with open(path, encoding="utf-8") as handle:
                data = json.load(handle)
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict):
            continue
        for entry in data.get("collection", []):
            if "id" in entry and "imagePath" in entry:
                catalog[entry["id"]] = (os.path.dirname(path), entry["imagePath"])
    return catalog


def resolve_image(collections_dir: str, folder: str, image_path: str):
    for candidate in (
        os.path.join(folder, image_path),
        os.path.join(collections_dir, image_path),
        os.path.join(collections_dir, "props", image_path),
    ):
        if os.path.exists(candidate):
            return candidate
    return None


def main() -> None:
    args = sys.argv[1:]
    crops = {}
    zoom = 2
    positional = []
    index = 0
    while index < len(args):
        if args[index] == "--crop":
            name, box = args[index + 1].split("=")
            crops[name] = tuple(int(v) for v in box.split(","))
            index += 2
        elif args[index] == "--zoom":
            zoom = int(args[index + 1])
            index += 2
        else:
            positional.append(args[index])
            index += 1
    if len(positional) != 4:
        sys.exit(__doc__)
    room_png, wam_path, collections_dir, out_path = positional

    with open(wam_path, encoding="utf-8") as handle:
        wam = json.load(handle)
    catalog = load_catalog(collections_dir)
    canvas = Image.open(room_png).convert("RGBA")

    missing = 0
    entities = list(wam.get("entities", {}).values())
    entities.sort(key=lambda e: e["y"] + e.get("height", TILE))
    for entity in entities:
        hit = catalog.get(entity.get("prefabRef", {}).get("id"))
        path = resolve_image(collections_dir, *hit) if hit else None
        if not path:
            missing += 1
            continue
        sprite = Image.open(path).convert("RGBA")
        canvas.paste(sprite, (int(entity["x"]), int(entity["y"])), sprite)

    flat = canvas.convert("RGB")
    flat.save(out_path, quality=88)
    stem, _ = os.path.splitext(out_path)
    for name, (x0, y0, x1, y1) in crops.items():
        crop = flat.crop((x0 * TILE, y0 * TILE, x1 * TILE, y1 * TILE))
        crop = crop.resize((crop.width * zoom, crop.height * zoom), Image.NEAREST)
        crop.save(f"{stem}-{name}.jpg", quality=88)
    print(f"{out_path}: {len(entities)} props, {missing} without a picture")


if __name__ == "__main__":
    main()
