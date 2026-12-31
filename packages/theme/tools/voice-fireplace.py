#!/usr/bin/env python3
"""Place the original LPC lit hearth in the voice scene without changing its people.

    python3 packages/theme/tools/voice-fireplace.py

Uses only the engine's baked, credited tiles. Needs Pillow and the installed workspace.
The reset patch makes repeated exports identical and removes the old left plant.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "packages/theme/manytowns/voice-demo"
with tempfile.TemporaryDirectory(prefix="voice-hearth-") as temporary:
    scratch = Path(temporary)
    subprocess.run([str(ROOT / "packages/api/node_modules/.bin/tsx"),
                    str(Path(__file__).with_name("voice-scene.mts")), str(scratch)], check=True)
    subprocess.run(["python3", str(ROOT / "packages/wa-maps/tools/render-preview.py"),
                    str(scratch / "hall.tmj"), str(scratch / "hall.png"), "1"], check=True)
    metadata = json.loads((scratch / "metadata.json").read_text())
    hearth = metadata["props"]["BRICK_HEARTH_BURNING_A"]
    atlas_path = scratch / "tilesets" / f"{hearth['pack']}.png"
    atlas = Image.open(atlas_path).convert("RGBA")
    x, y = hearth["x"] * 34 + 1, hearth["y"] * 34 + 1
    sprite = atlas.crop((x, y, x + 32, y + 32))
    scene = Image.open(OUT / "scene.webp").convert("RGBA")
    hall = Image.open(scratch / "hall.png").convert("RGBA")
    scene.paste(hall.crop((32, 80, 80, 144)), (32, 80))
    scene.alpha_composite(sprite, (48, 96))
    scene.convert("RGB").save(OUT / "scene.webp", lossless=True, method=6)
    provenance = json.loads((OUT / "art-sources.json").read_text())
    if hearth["pack"] not in provenance["tiles"]:
        provenance["tiles"].append(hearth["pack"])
    provenance["fire"] = {
        "prefab": "BRICK_HEARTH_BURNING_A", "at": [64, 120],
        "bounds": [48, 96, 32, 32],
        "source": str(atlas_path.resolve().relative_to(ROOT)),
        "sha256": hashlib.sha256(atlas_path.read_bytes()).hexdigest(),
        "crop": [x, y, 32, 32], "license": "CC-BY-SA-3.0",
        "url": "https://opengameart.org/content/lpc-house-interior-and-decorations",
        "creditFile": "assets/map-sheets/credits/lpc-house-interior-and-decorations/LPC_house_interior/credits.txt",
        "changes": "Native lit hearth replaces the left plant against the hall's north wall.",
    }
    (OUT / "art-sources.json").write_text(json.dumps(provenance, indent=2) + "\n")
subprocess.run([str(ROOT / "node_modules/.bin/prettier"), "--write",
                str(OUT / "art-sources.json")], check=True)
print("Placed the lit LPC hearth at (48,96), with fire sound source at (64,120).")
