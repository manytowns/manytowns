#!/usr/bin/env python3
"""Contact sheets of current markup extents — the naming work surface.

Each surviving extent is cropped out of its sheet and laid on a grid with
its CURRENT name printed below, so semantic renames can be decided sprite
by sprite without overlapping-label archaeology. Output pages are capped
near 1024px tall for inline review.

Usage: python3 tools/contact-sheet.py [sheet ...]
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

PAGE_W = 1024
PAGE_H = 1080
PAD = 6
LABEL_H = 10


def build(sheet):
    cfg = marker.SHEETS[sheet]
    tmx = ET.parse(marker.MARKUP / f"{sheet}.tmx").getroot()
    img = Image.open(cfg["image"]).convert("RGBA")
    ext = [g for g in tmx.findall("objectgroup") if g.get("name") == "extents"][0]
    items = []
    for o in ext.findall("object"):
        x, y = (
            round(float(o.get("x"))),
            round(float(o.get("y"))),
        )
        w, h = round(float(o.get("width"))), round(float(o.get("height")))
        crop = img.crop((x, y, x + w, y + h))
        scale = 2 if max(w, h) <= 120 else 1
        crop = crop.resize((w * scale, h * scale), Image.NEAREST)
        items.append((o.get("name"), crop))
    items.sort(key=lambda t: t[0])

    pages, row, rows = [], [], []
    row_w = 0
    for name, crop in items:
        cell_w = max(crop.width, len(name) * 6) + PAD
        if row and row_w + cell_w > PAGE_W:
            rows.append(row)
            row, row_w = [], 0
        row.append((name, crop))
        row_w += cell_w
    if row:
        rows.append(row)

    page_rows, cur_h = [], 0
    for r in rows:
        rh = max(c.height for _, c in r) + LABEL_H + PAD
        if page_rows and cur_h + rh > PAGE_H:
            pages.append(page_rows)
            page_rows, cur_h = [], 0
        page_rows.append(r)
        cur_h += rh
    if page_rows:
        pages.append(page_rows)

    outs = []
    for pi, prs in enumerate(pages):
        h = sum(max(c.height for _, c in r) + LABEL_H + PAD for r in prs) + PAD
        board = Image.new("RGBA", (PAGE_W, h), (34, 32, 40, 255))
        draw = ImageDraw.Draw(board)
        y = PAD
        for r in prs:
            rh = max(c.height for _, c in r)
            x = PAD
            for name, crop in r:
                board.alpha_composite(crop, (x, y + rh - crop.height))
                draw.text((x, y + rh + 1), name, fill=(80, 250, 123, 255))
                x += max(crop.width, len(name) * 6) + PAD
            y += rh + LABEL_H + PAD
        out = marker.PREVIEW / f"{sheet}-contact{pi}.png"
        board.convert("RGB").save(out)
        outs.append(out.name)
    print(f"{sheet}: {len(items)} items -> {', '.join(outs)}")


if __name__ == "__main__":
    for sheet in sys.argv[1:] or list(marker.SHEETS):
        build(sheet)
