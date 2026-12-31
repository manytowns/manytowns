#!/usr/bin/env python3
"""Export the listener's idle poses and four-direction walk sheet from existing LPC layers.

    python3 packages/theme/tools/voice-listener.py --sprites assets/universal-lpc-generator

Needs Pillow and the original ULPC checkout used to compose the voice scene.
The poses keep the scene's 64-pixel canvas, native pixels and bottom-center feet.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import subprocess

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[3]
LAYERS = (
    "body/bodies/male/walk/olive.png",
    "head/heads/human/male/walk/olive.png",
    "eyes/human/adult/default/walk/brown.png",
    "legs/pants/male/walk/charcoal.png",
    "feet/shoes/basic/male/walk/brown.png",
    "torso/clothes/longsleeve/longsleeve/male/walk/teal.png",
    "hair/plain/adult/walk/light_brown.png",
)


def pose(parts: Path, row: int, column: int = 0) -> Image.Image:
    figure = Image.new("RGBA", (64, 64))
    for name in LAYERS:
        with Image.open(parts / name) as source:
            if source.size != (576, 256):
                raise ValueError(f"Unexpected walk sheet size for {name}: {source.size}")
            figure.alpha_composite(source.convert("RGBA").crop(
                (column * 64, row * 64, (column + 1) * 64, (row + 1) * 64)))
    bounds = figure.getbbox()
    if bounds is None:
        raise ValueError("The selected listener frame is empty")
    grounded = Image.new("RGBA", (64, 64))
    ImageDraw.Draw(grounded).ellipse((22, 59, 45, 63), fill=(42, 23, 34, 120))
    grounded.alpha_composite(figure, (0, 64 - bounds[3]))
    return grounded


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sprites", type=Path, default=ROOT / "assets/universal-lpc-generator")
    parser.add_argument("--out", type=Path, default=ROOT / "packages/theme/manytowns/voice-demo")
    args = parser.parse_args()
    parts = args.sprites / "spritesheets"
    args.out.mkdir(parents=True, exist_ok=True)
    for name, row in (("north", 0), ("east", 3), ("west", 1)):
        pose(parts, row).save(args.out / f"listener-{name}.png")
    walking = Image.new("RGBA", (576, 256))
    for row in range(4):
        for column in range(9):
            walking.alpha_composite(pose(parts, row, column), (column * 64, row * 64))
    walking.save(args.out / "listener-walk.png")
    source_manifest = args.out / "art-sources.json"
    if source_manifest.is_file():
        provenance = json.loads(source_manifest.read_text())
        provenance.setdefault("listenerFrames", {})["north"] = "listener-north.png"
        provenance["listenerWalk"] = {
            "file": "listener-walk.png", "frameWidth": 64, "frameHeight": 64,
            "columns": 9, "rows": 4,
            "directions": ["north", "west", "south", "east"],
            "idleColumn": 0, "walkingColumns": list(range(1, 9)),
            "changes": "Additional native frames from the same seven credited listener layers, with consistent feet and ground shadow.",
        }
        source_manifest.write_text(json.dumps(provenance, indent=2) + "\n")
        subprocess.run([str(ROOT / "node_modules/.bin/prettier"), "--write",
                        str(source_manifest)], check=True)
    for name in LAYERS:
        print(f"{hashlib.sha256((parts / name).read_bytes()).hexdigest()}  {name}")


if __name__ == "__main__":
    main()
