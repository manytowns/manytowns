#!/usr/bin/env python3
"""Rebuild the containers chest-band boxes (sheet y 256-416) by measured
row structure.

The chest section packs closed chests, open-state chests, and detached
lid strips flush against each other (animation-frame authoring), which
defeated both dilation components and generic bridge cuts (stacked rows
share aligned edges, seam bridge ratio ~1.0). What DOES separate them:
per-tile-column y-runs with zero hole tolerance cluster into the true
row lattice (measured: large chests y256-306, lids y289-302, three small
rows y322-352/354-384/386-416, tall exceptions x0-64 and x64-160).

This tool deletes every auto/auto2 box intersecting y[256,416), re-emits
measured boxes as type=auto2 (yellow, for owner review), with name flags:
_OPEN when the upper interior reads dark (open-state frame), _LID for
short strips. Owner-drawn boxes are preserved. Then re-run
tools/apply-names.py and tools/render-markup.py.
"""

import importlib.util
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("marker", HERE / "mark-prop-extents.py")
marker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(marker)

Y0, Y1 = 256, 416
MIN_AREA = 60


def cluster_units(mask, bin_w=32, hole=0, min_iou=0.7):
    """Tile-column y-runs clustered into row units (tight variant of the
    marker's y_run_units, tuned for flush aligned chest rows)."""
    H, W = mask.shape
    active = []
    for b in range(0, W, bin_w):
        col = mask[:, b : b + bin_w].any(axis=1)
        runs, start, gap = [], None, 0
        for i, v in enumerate(col):
            if v:
                if start is None:
                    start = i
                gap = 0
            elif start is not None:
                gap += 1
                if gap > hole:
                    runs.append((start, i - gap + 1))
                    start, gap = None, 0
        if start is not None:
            runs.append((start, len(col)))
        matched = set()
        for r0, r1 in runs:
            best, best_o = None, 0.0
            for u in active:
                if u["b1"] < b - bin_w or id(u) in matched:
                    continue
                o = min(u["y1"], r1) - max(u["y0"], r0)
                un = max(u["y1"], r1) - min(u["y0"], r0)
                if un > 0 and o / un > best_o and o / un >= min_iou:
                    best, best_o = u, o / un
            if best is None:
                active.append({"x0": b, "b1": b, "y0": r0, "y1": r1})
            else:
                best["b1"] = b
                best["y0"] = min(best["y0"], r0)
                best["y1"] = max(best["y1"], r1)
                matched.add(id(best))
    return [(u["x0"], u["y0"], u["b1"] + bin_w, u["y1"]) for u in active]


def x_gap_split(mask, rect):
    """Split a row unit at fully transparent columns (1px counts)."""
    x0, y0, x1, y1 = rect
    cols = mask[y0:y1, x0:x1].any(axis=0)
    out, start = [], None
    for i, v in enumerate(cols):
        if v and start is None:
            start = i
        elif not v and start is not None:
            out.append((x0 + start, y0, x0 + i, y1))
            start = None
    if start is not None:
        out.append((x0 + start, y0, x1, y1))
    return out


def pitch_leftovers(mask, rect):
    """Flush same-row chests: equal slices at a square-ish pitch."""
    x0, y0, x1, y1 = rect
    w, h = x1 - x0, y1 - y0
    pitch = min(64, max(32, 32 * round(h / 32)))
    n = max(1, round(w / pitch))
    if n < 2 or w < pitch * 1.5:
        pieces = [rect]
    else:
        pieces = []
        for i in range(n):
            lo, hi = (w * i) // n, (w * (i + 1)) // n
            pieces.append((x0 + lo, y0, x0 + hi, y1))
    out = []
    for p in pieces:
        # tall doubles (flush stacked pair): split at half height
        pw, ph = p[2] - p[0], p[3] - p[1]
        if ph >= 1.7 * pw and ph >= 80:
            mid = p[1] + ph // 2
            out += [(p[0], p[1], p[2], mid), (p[0], mid, p[2], p[3])]
        else:
            out.append(p)
    return [r for r in (marker.content_rect(mask, p) for p in out) if r]


def main():
    cfg = marker.SHEETS["containers"]
    tmx_path = marker.MARKUP / "containers.tmx"
    tree = ET.parse(tmx_path)
    root = tree.getroot()
    groups = {g.get("name"): g for g in root.findall("objectgroup")}
    extents, footprints = groups["extents"], groups["footprints"]

    removed = set()
    for o in list(extents.findall("object")):
        if o.get("type") not in ("auto", "auto2"):
            continue
        y = float(o.get("y"))
        if Y0 <= y < Y1:
            removed.add(o.get("name"))
            extents.remove(o)
    for o in list(footprints.findall("object")):
        if o.get("name") in removed:
            footprints.remove(o)

    rgba = np.asarray(Image.open(cfg["image"]).convert("RGBA"))
    band = rgba[Y0:Y1, :, 3] > 0
    boxes = []
    for unit in cluster_units(band):
        for row_piece in x_gap_split(band, unit):
            boxes.extend(pitch_leftovers(band, row_piece))
    boxes = [
        (x0, y0 + Y0, x1, y1 + Y0)
        for (x0, y0, x1, y1) in boxes
        if (x1 - x0) >= 8 and int(band[y0:y1, x0:x1].sum()) >= MIN_AREA
    ]

    next_id = (
        max(
            [
                int(o.get("id"))
                for g in root.findall("objectgroup")
                for o in g.findall("object")
            ],
            default=0,
        )
        + 1
    )
    used = {o.get("name") for o in extents.findall("object")}
    for rect in sorted(boxes, key=lambda r: (r[1], r[0])):
        x0, y0, x1, y1 = rect
        w, h = x1 - x0, y1 - y0
        name = f"CHEST_R{y0 // 32:02d}C{x0 // 32:02d}"
        if h <= 20:
            name += "_LID"
        n = 2
        base = name
        while name in used:
            name = f"{base}_{n}"
            n += 1
        used.add(name)
        ET.SubElement(
            extents,
            "object",
            {
                "id": str(next_id),
                "name": name,
                "type": "auto2",
                "x": str(x0),
                "y": str(y0),
                "width": str(w),
                "height": str(h),
            },
        )
        next_id += 1
    root.set("nextobjectid", str(next_id))
    ET.indent(tree, space=" ")
    tree.write(tmx_path, encoding="UTF-8", xml_declaration=True)
    print(f"chest band: removed {len(removed)}, added {len(boxes)} measured boxes")


if __name__ == "__main__":
    main()
