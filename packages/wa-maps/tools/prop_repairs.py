"""Clean up props that were cut badly from their source sheet.

`markup/prop-repairs.json` names each prop and the part of its own source sheet
it should have been cut from:

    "CAN_STACK": {"keepLargest": true}
        drop every loose bit that is not joined to the main thing
    "POT_BLUE_TALL_C": {"layers": [{"rect": [192, 1217, 32, 31]}]}
        cut this rectangle of the sheet instead, standing at the bottom centre
    {"rect": [...], "at": [x, y]}
        the same, with its top left corner at a place in the prop's block

A repair changes pixels only. The block keeps its size in tiles, so no atlas is
packed again, no map moves, and a prop already placed is repaired where it
stands. A prop that needs more room is a new prop.
"""

from __future__ import annotations

import json
from pathlib import Path

from PIL import Image

REPAIRS = Path(__file__).resolve().parents[1] / "markup" / "prop-repairs.json"


def load_repairs(path: Path = REPAIRS) -> dict[str, dict]:
    """The repairs by prefab name; a malformed one is an error, not a skip."""
    document = json.loads(path.read_text(encoding="utf-8"))
    if document.get("schemaVersion") != "prop-repairs@1":
        raise ValueError(f"{path}: unsupported prop repairs schema")
    repairs = document["repairs"]
    for name, repair in repairs.items():
        layers = repair.get("layers")
        if set(repair) - {"reason", "layers", "keepLargest"} or not repair.get("reason"):
            raise ValueError(f"{name}: a repair has a reason, and layers or keepLargest")
        if not layers and not repair.get("keepLargest"):
            raise ValueError(f"{name}: the repair does nothing")
        for layer in layers or []:
            x, y, width, height = layer["rect"]
            if min(x, y) < 0 or min(width, height) < 1:
                raise ValueError(f"{name}: {layer['rect']} is not a rectangle of the sheet")
    return repairs


def largest_piece(image: Image.Image) -> Image.Image:
    """The image without the bits that do not touch its largest solid part.

    Shadow is see-through and joins what it touches; the size that counts is
    the solid part, so a big loose shadow never wins.
    """
    width, height = image.size
    alpha = image.getchannel("A").load()
    label: dict[tuple[int, int], int] = {}
    sizes: list[int] = []
    for start_y in range(height):
        for start_x in range(width):
            if not alpha[start_x, start_y] or (start_x, start_y) in label:
                continue
            number, solid, queue = len(sizes), 0, [(start_x, start_y)]
            label[start_x, start_y] = number
            while queue:
                x, y = queue.pop()
                solid += alpha[x, y] == 255
                for near_x in range(max(0, x - 1), min(width, x + 2)):
                    for near_y in range(max(0, y - 1), min(height, y + 2)):
                        if alpha[near_x, near_y] and (near_x, near_y) not in label:
                            label[near_x, near_y] = number
                            queue.append((near_x, near_y))
            sizes.append(solid)
    if not sizes:
        raise ValueError("the picture is empty")
    keep = sizes.index(max(sizes))
    out = Image.new("RGBA", image.size)
    for (x, y), number in label.items():
        if number == keep:
            out.putpixel((x, y), image.getpixel((x, y)))
    return out


def repaired(block: Image.Image, sheet: Image.Image, repair: dict | None) -> Image.Image:
    """The prop's block of tiles after its repair; the block itself without one."""
    if not repair:
        return block
    if repair.get("layers"):
        out = Image.new("RGBA", block.size)
        for layer in repair["layers"]:
            x, y, width, height = layer["rect"]
            at = layer.get("at", [(block.width - width) // 2, block.height - height])
            if (
                x + width > sheet.width
                or y + height > sheet.height
                or min(at) < 0
                or at[0] + width > block.width
                or at[1] + height > block.height
            ):
                raise ValueError(f"{layer}: does not fit the sheet or the prop's block")
            out.alpha_composite(sheet.crop((x, y, x + width, y + height)), tuple(at))
        block = out
    return largest_piece(block) if repair.get("keepLargest") else block
