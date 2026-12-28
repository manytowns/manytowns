#!/usr/bin/env python3
"""Apply semantic names to the markup tmx files (in place, edit-safe).

Two sources, hand map first:
1. markup/prop-extents/names.json — curated names keyed by current object
   name or its positional RxxCxx tail (doors/trees/cars are fully hand
   mapped; windows/containers carry spot overrides for hero pieces).
2. Programmatic namer for the remaining windows/containers — dominant
   material color from the sprite pixels + form class from geometry +
   letter series in sheet order. Names read like CHEST_GOLD_B or
   BOTTLE_BLUE_TALL_C: honest, consistent, and typeable in room code.

Renames both the extent and its same-named footprint. Validates per-sheet
uniqueness and refuses to write on collision.
"""

import importlib.util
import json
import re
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("marker", HERE / "mark-prop-extents.py")
marker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(marker)

TAIL = re.compile(r"(R\d\dC\d\d(?:_\d+)?)$")


def dominant_material(rgba, rect, cls):
    """Material word from the sprite's dominant color mass."""
    x0, y0, x1, y1 = rect
    px = rgba[y0:y1, x0:x1].reshape(-1, 4).astype(np.float32)
    px = px[px[:, 3] > 128]
    if not len(px):
        return "PLAIN"
    r, g, b = px[:, 0], px[:, 1], px[:, 2]
    mx = px[:, :3].max(axis=1)
    mn = px[:, :3].min(axis=1)
    lum = px[:, :3].mean(axis=1)
    sat = (mx - mn) / np.maximum(mx, 1)
    d = np.maximum(mx - mn, 1)
    hue = np.where(
        mx == r,
        (60 * (g - b) / d) % 360,
        np.where(mx == g, 60 * (b - r) / d + 120, 60 * (r - g) / d + 240),
    )
    sel = sat > 0.18
    if sel.mean() < 0.25:
        m = float(lum.mean())
        if m < 70:
            return "BLACK"
        if m > 175:
            return "WHITE"
        return "IRON" if m < 120 else "STONE"
    h = float(np.median(hue[sel]))
    l = float(lum[sel].mean())
    if h < 15 or h >= 340:
        return "RED"
    if h < 45:  # the big brown/orange family — split by class + lightness
        if cls in ("POT", "VESSEL"):
            return "COPPER" if l < 130 else "CLAY"
        if l > 150:
            return "PALE"
        return "OAK" if l > 92 else "DARKOAK"
    if h < 70:
        return "GOLD" if l > 110 else "BRASS"
    if h < 165:
        return "GREEN"
    if h < 260:
        return "BLUE"
    return "VIOLET"


def form_flag(w, h):
    if h >= 1.5 * w:
        return "TALL"
    if w >= 1.6 * h:
        return "WIDE"
    if max(w, h) >= 88:
        return "BIG"
    return ""


def windows_features(rgba, rect):
    x0, y0, x1, y1 = rect
    px = rgba[y0:y1, x0:x1].reshape(-1, 4).astype(np.float32)
    px = px[px[:, 3] > 128]
    if not len(px):
        return {}
    r, g, b = px[:, 0], px[:, 1], px[:, 2]
    lum = px[:, :3].mean(axis=1)
    green = ((g > r * 1.15) & (g > b * 1.15) & (g > 60)).mean()
    flower = ((r > 140) & (r > g * 1.5) & (r > b * 1.5)).mean()
    lit = ((r > 170) & (g > 140) & (b < 120)).mean()
    white = (lum > 190).mean()
    return {"green": green, "flower": flower, "lit": lit, "white": white}


def programmatic_name(sheet, rgba, rect, cls):
    w, h = rect[2] - rect[0], rect[3] - rect[1]
    if sheet == "windows":
        f = windows_features(rgba, rect)
        if f.get("green", 0) > 0.15 and f.get("flower", 0) > 0.02:
            return "FLOWERBOX"
        if f.get("lit", 0) > 0.12:
            base = "WINDOW_LIT"
        elif f.get("white", 0) > 0.28:
            base = "WINDOW_CURTAIN"
        else:
            base = f"WINDOW_{dominant_material(rgba, rect, 'WINDOW')}"
        flag = form_flag(w, h)
        return f"{base}_{flag}" if flag else base
    # containers
    mat = dominant_material(rgba, rect, cls)
    if cls == "CHEST":
        x0, y0, x1, y1 = rect
        px = rgba[y0:y1, x0:x1].reshape(-1, 4).astype(np.float32)
        px = px[px[:, 3] > 128]
        if len(px):
            dark = (px[:, :3].mean(axis=1) < 45).mean()
            if dark > 0.25:  # open-state frame: interior reads black
                cls = "CHEST_OPEN"
    flag = form_flag(w, h)
    return f"{cls}_{mat}_{flag}" if flag else f"{cls}_{mat}"


def main():
    names = json.loads((marker.MARKUP / "names.json").read_text())
    for sheet, cfg in marker.SHEETS.items():
        hand = names.get(sheet, {})
        tmx_path = marker.MARKUP / f"{sheet}.tmx"
        tree = ET.parse(tmx_path)
        root = tree.getroot()
        groups = {g.get("name"): g for g in root.findall("objectgroup")}
        extents, footprints = groups["extents"], groups["footprints"]
        rgba = np.asarray(Image.open(cfg["image"]).convert("RGBA"))

        objs = sorted(
            extents.findall("object"),
            key=lambda o: (float(o.get("y")), float(o.get("x"))),
        )
        mapping = {}
        series = defaultdict(list)
        for o in objs:
            old = o.get("name")
            m = TAIL.search(old)
            key_tail = m.group(1) if m else None
            key_pos = "@" + "_".join(
                str(round(float(o.get(k))))
                for k in ("x", "y", "width", "height")
            )
            if key_pos in hand or old in hand or (key_tail and key_tail in hand):
                target = (
                    hand[key_pos]
                    if key_pos in hand
                    else hand[old] if old in hand else hand[key_tail]
                )
                if target is None:  # null in names.json = delete the box
                    extents.remove(o)
                    for fp in list(footprints.findall("object")):
                        if fp.get("name") == old:
                            footprints.remove(fp)
                    continue
                mapping[old] = target
                continue
            if old.endswith("_LID"):
                series[f"CHEST_LID"].append(old)
                continue
            if sheet in ("windows", "containers"):
                rect = (
                    round(float(o.get("x"))),
                    round(float(o.get("y"))),
                    round(float(o.get("x")) + float(o.get("width"))),
                    round(float(o.get("y")) + float(o.get("height"))),
                )
                cls = old.split("_")[0]
                base = programmatic_name(sheet, rgba, rect, cls)
                series[base].append(old)
            # trees/doors/cars not in the hand map keep their names

        for base, olds in series.items():
            if len(olds) == 1:
                mapping[olds[0]] = base
            else:
                for i, old in enumerate(olds):
                    letter = chr(ord("A") + i % 26)
                    n = i // 26
                    mapping[old] = f"{base}_{letter}{n if n else ''}"

        new_names = list(mapping.values()) + [
            o.get("name") for o in objs if o.get("name") not in mapping
        ]
        dupes = [n for n in set(new_names) if new_names.count(n) > 1]
        if dupes:
            raise SystemExit(f"{sheet}: name collision after rename: {dupes}")

        for g in (extents, footprints):
            for o in g.findall("object"):
                old = o.get("name")
                if old in mapping:
                    o.set("name", mapping[old])
        ET.indent(tree, space=" ")
        tree.write(tmx_path, encoding="UTF-8", xml_declaration=True)
        print(f"{sheet}: renamed {len(mapping)} objects")


def freeze():
    """Rewrite names.json as a geometry-keyed snapshot of current names.
    Asserts geometry uniqueness — two boxes with identical @x_y_w_h would
    silently drop an entry and desync names from boxes."""
    out = {
        "_comment": (
            "Frozen name snapshot applied by tools/apply-names.py. Keys are "
            "stable box geometry (@x_y_w_h of the extent); values are the "
            "canonical prefab names. Edit values freely; geometry pins "
            "identity. Re-freeze with: apply-names.py --freeze"
        )
    }
    for sheet in marker.SHEETS:
        root = ET.parse(marker.MARKUP / f"{sheet}.tmx").getroot()
        ext = [
            g for g in root.findall("objectgroup")
            if g.get("name") == "extents"
        ][0]
        m = {}
        for o in ext.findall("object"):
            key = "@" + "_".join(
                str(round(float(o.get(k))))
                for k in ("x", "y", "width", "height")
            )
            assert key not in m, f"{sheet}: geometry collision {key}"
            m[key] = o.get("name")
        out[sheet] = dict(sorted(m.items(), key=lambda t: t[1]))
        print(f"{sheet}: froze {len(m)} names")
    (marker.MARKUP / "names.json").write_text(json.dumps(out, indent=2))


if __name__ == "__main__":
    import sys

    if "--freeze" in sys.argv:
        freeze()
    else:
        main()
