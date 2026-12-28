#!/usr/bin/env python3
"""Remove pixel-identical duplicate extents from the markup tmx files.

The upstream sheets repeat art for Tiled-layout convenience (each door
appears 3-5 times; window and container sections repeat rows). Identical
art adds nothing to a prefab catalog and pollutes the inventory, so per
md5-of-crop group this keeps ONE canonical box and deletes the rest.

Keeper preference: owner-drawn > first-pass survivor (type=auto) >
second-pass candidate (type=auto2); ties break to the topmost-leftmost
box (band-A positions, which the compose tools already reference).
Footprints of deleted extents go with them.
"""

import hashlib
import importlib.util
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("marker", HERE / "mark-prop-extents.py")
marker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(marker)

RANK = {None: 0, "auto": 1, "auto2": 2}  # lower = preferred keeper


def main():
    for sheet, cfg in marker.SHEETS.items():
        tmx_path = marker.MARKUP / f"{sheet}.tmx"
        tree = ET.parse(tmx_path)
        root = tree.getroot()
        groups = {g.get("name"): g for g in root.findall("objectgroup")}
        extents, footprints = groups["extents"], groups["footprints"]
        rgba = np.asarray(Image.open(cfg["image"]).convert("RGBA"))

        by_hash = defaultdict(list)
        for o in extents.findall("object"):
            x, y = round(float(o.get("x"))), round(float(o.get("y")))
            w, h = round(float(o.get("width"))), round(float(o.get("height")))
            key = hashlib.md5(rgba[y : y + h, x : x + w].tobytes()).hexdigest()
            by_hash[key].append(o)

        doomed = set()
        for objs in by_hash.values():
            if len(objs) < 2:
                continue
            objs.sort(
                key=lambda o: (
                    RANK[o.get("type")],
                    float(o.get("y")),
                    float(o.get("x")),
                )
            )
            for o in objs[1:]:
                doomed.add(o.get("name"))
                extents.remove(o)
        for o in list(footprints.findall("object")):
            if o.get("name") in doomed:
                footprints.remove(o)

        ET.indent(tree, space=" ")
        tree.write(tmx_path, encoding="UTF-8", xml_declaration=True)
        print(
            f"{sheet}: removed {len(doomed)} duplicate boxes, "
            f"{len(extents.findall('object'))} remain"
        )


if __name__ == "__main__":
    main()
