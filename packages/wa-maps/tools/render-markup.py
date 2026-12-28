#!/usr/bin/env python3
"""Render review overlays from the CURRENT markup tmx state.

Unlike the overlay baked by mark-prop-extents (which renders what that
tool just emitted), this reads whatever is in the tmx now — surviving
first-pass boxes, owner-drawn boxes, and second-pass candidates — so it
stays truthful after owner edits. Colors:

  green  = auto (first pass, owner-approved by survival)
  yellow = auto2 (second-pass candidates awaiting review)
  blue   = owner-drawn
  orange = footprints (any origin)

Usage: python3 tools/render-markup.py [sheet ...]
"""

import importlib.util
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("marker", HERE / "mark-prop-extents.py")
marker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(marker)

COLORS = {
    "auto": (80, 250, 123, 255),
    "auto2": (255, 235, 60, 255),
    "owner": (120, 180, 255, 255),
}


def render(sheet):
    cfg = marker.SHEETS[sheet]
    tmx = ET.parse(marker.MARKUP / f"{sheet}.tmx").getroot()
    img = Image.open(cfg["image"]).convert("RGBA")
    S = 2
    base = img.resize((img.width * S, img.height * S), Image.NEAREST)
    board = Image.new("RGBA", base.size, (34, 32, 40, 255))
    board.alpha_composite(base)
    draw = ImageDraw.Draw(board)
    groups = {g.get("name"): g for g in tmx.findall("objectgroup")}
    for o in groups["footprints"].findall("object"):
        x, y = float(o.get("x")) * S, float(o.get("y")) * S
        w, h = float(o.get("width")) * S, float(o.get("height")) * S
        draw.rectangle([x, y, x + w - 1, y + h - 1], outline=(255, 160, 40, 255))
    for o in groups["extents"].findall("object"):
        kind = o.get("type") or "owner"
        color = COLORS.get(kind, COLORS["owner"])
        x, y = float(o.get("x")) * S, float(o.get("y")) * S
        w, h = float(o.get("width")) * S, float(o.get("height")) * S
        draw.rectangle(
            [x, y, x + w - 1, y + h - 1],
            outline=color,
            width=2 if kind == "owner" else 1,
        )
        name = o.get("name")
        tx, ty = x + 2, max(0, y - 11)
        draw.rectangle(
            [tx - 1, ty - 1, tx + len(name) * 6 + 1, ty + 10], fill=(0, 0, 0, 180)
        )
        draw.text((tx, ty), name, fill=color)
    marker.PREVIEW.mkdir(parents=True, exist_ok=True)
    out = marker.PREVIEW / f"{sheet}-marked.png"
    board.convert("RGB").save(out)
    if board.height > 2100:
        for i in range((board.height + 1023) // 1024):
            board.crop(
                (0, i * 1024, board.width, min((i + 1) * 1024, board.height))
            ).convert("RGB").save(marker.PREVIEW / f"{sheet}-band{i}.png")
    n = len(groups["extents"].findall("object"))
    print(f"{sheet}: {n} extents -> preview/markup/{sheet}-marked.png")


if __name__ == "__main__":
    for sheet in sys.argv[1:] or list(marker.SHEETS):
        render(sheet)
