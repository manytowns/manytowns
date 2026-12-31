#!/usr/bin/env python3
"""Export the voice example's side-door overlays from existing LPC door art.

    python3 packages/theme/tools/voice-door.py

The live engine shows a side door edge-on and removes it when open. A narrow
wooden rail from the same LPC door leaf supplies its native-pixel texture here.
Needs Pillow and the installed workspace's Prettier. No original character
checkout is needed to regenerate these overlays.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import subprocess

from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "packages/theme/manytowns/voice-demo"
source = sorted((ROOT / "assets/map-sheets/tilesets").glob("props-doors.*.png"))[0]
sheet = Image.open(source).convert("RGBA")
# indoor-doors.ts uses this LPC wooden leaf for its front-facing doors. Keep a
# narrow rail upright; rotating the whole leaf would turn its perspective over.
rail = sheet.crop((68, 17, 78, 68))
edge = Image.new("RGBA", (10, 80))
edge.paste(rail.crop((0, 0, 10, 8)), (0, 0))
for y in range(8, 72):
    row = 8 + (y - 8) % 35
    edge.paste(rail.crop((0, row, 10, row + 1)), (0, y))
edge.paste(rail.crop((0, 43, 10, 51)), (0, 72))

closed = Image.new("RGBA", (640, 384))
closed.alpha_composite(edge, (323, 240))
# Keep the leaf's little iron handle visible on the courtyard face.
closed.alpha_composite(sheet.crop((97, 45, 100, 56)), (331, 277))
closed.save(OUT / "door-closed.png")
# The engine draws no leaf in the open state. Keep a matching transparent
# canvas so both states share the image's exact coordinates.
Image.new("RGBA", (640, 384)).save(OUT / "door-open.png")

manifest_path = OUT / "art-sources.json"
manifest = json.loads(manifest_path.read_text())
manifest["door"] = {
    "closed": "door-closed.png",
    "open": "door-open.png",
    "bounds": [323, 240, 11, 80],
    "source": str(source.relative_to(ROOT)),
    "sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
    "rail": [68, 17, 10, 51],
    "handle": [97, 45, 3, 11],
    "license": "CC-BY-SA-3.0",
    "url": "https://opengameart.org/content/lpc-windows-doors",
    "changes": "A native-pixel wooden rail is spliced vertically to the live engine's edge-on door size, with its original iron handle; the open state is transparent.",
}
if "props-doors" not in manifest["tiles"]:
    manifest["tiles"].append("props-doors")
manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
subprocess.run([str(ROOT / "node_modules/.bin/prettier"), "--write",
                str(manifest_path)], check=True)

credit_path = OUT / "CREDITS.txt"
credit = credit_path.read_text().split("\n\nDoor overlays\n", 1)[0].rstrip()
source_notice = ROOT / "assets/map-sheets/credits/lpc-windows-doors"
notices = [
    (source_notice / "SOURCE.txt").read_text(),
    (source_notice / "lpc-windows-doors-v2/CREDITS-windows-doors.txt").read_text(),
]
credit += "\n\nDoor overlays\n\n"
credit += "door-closed.png and door-open.png use the existing LPC wooden door leaf.\n"
credit += "A narrow upright rail and its iron handle are cropped at native pixel size to match\n"
credit += "the live engine's edge-on door; the open state clears that overlay.\n"
credit += "The source is used under CC BY-SA 3.0 and these derivatives under CC BY-SA 4.0.\n\n"
credit += "\n\n".join(notices)
credit_path.write_text("\n".join(line.rstrip() for line in credit.splitlines()) + "\n")
print("Exported matching open/closed 640x384 side-door overlays from LPC art.")
