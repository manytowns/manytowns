#!/usr/bin/env python3
"""Check that a prop's views agree with each other, and with the wall behind it.

    python3 tools/check_prop_shapes.py               # every piece in assets/generated/drawn
    python3 tools/check_prop_shapes.py FOLDER        # the pictures in a folder, and below it

Exit status 1 when any piece breaks a rule. check_drawn_art.py looks at one
picture's colours; this looks at sizes, and at a piece's views side by side:

  pair   the east and west views are one size, and so are the north and south
  turn   turning a piece keeps its real size: what it loses in width going from
         the front view to the side view comes back as height, at the camera's
         three quarters
  wall   a piece that fills part of its square stands against its wall: the
         east view touches the left edge, the west view the right edge and the
         north view the bottom edge, and the game cuts it as it was drawn
  lying  a bed, cot or stretcher is as long as a person

It cannot see the viewing angle. A picture drawn at the wrong angle can have
all the right sizes, so a person still looks for that (docs/art.md,
rule 2). Scoring how much top a piece shows was tried on the pieces the owner
had turned down and the ones that replaced them; both got the same score.

The camera (rule 3): across, 32 px is 3 ft; up the screen, 24 px is 3 ft for
depth and for height alike.

Needs Pillow and numpy.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image

import check_drawn_art as art

# Pieces that stand in the open, so no edge of their square is a wall. A new
# piece with a north, east or west view goes against its wall or on this list.
STANDS_ALONE = {
    "AMMO_BOX": "a small box set down anywhere",
    "ARMY_COT": "stands out in a ward or tent",
    "CHAIN_LINK_FENCE": "a fence in the open",
    "COMMAND_TABLE": "people stand all round it",
    "GUARD_BOOTH": "a building of its own",
    "QUARANTINE_SIGN": "a post in the ground",
    "WATCH_POST": "a building of its own",
}
STANDS_ALONE_KINDS = re.compile(r"^CAR_|CHAIR|SOFA")  # pulled up to a table, or parked

# Families the turn rule cannot measure, each looked at by the owner.
TURN_BY_EYE = {
    "AMMO_CRATES": "the stack is stepped, so its side view hides the lower crates",
    "QUARANTINE_SIGN": "a flat board on a post has no depth to turn",
}

# Names whose last letters say which edge or end a part is for, not which way
# a piece faces.
NOT_FACINGS = {"BARBED_WIRE_CORNER", "BARBED_WIRE_END", "PLASTIC_SHEETING_NS"}

DEPTH = 24 / 32  # a foot up the screen against a foot across
TURN_SLACK = 12  # the most an approved family is off by
FLUSH = 1  # px of gap still read as touching
PERSON_LONG = 70  # px, about 6 ft 6 in across; the approved cot is 78

FACING = re.compile(r"^(.+)_(NS|EW|N|S|E|W)$")
VARIANT = re.compile(r"^(.+)_([A-Z])$")
LYING = re.compile(r"(^|_)(BED|COT|STRETCHER)(_|$)")
WALL_EDGE = {"E": "left", "W": "right", "N": "bottom"}


class Box:
    """The solid part of a picture. The shadow is see-through, so it is left out."""

    def __init__(self, image: Image.Image):
        solid = np.asarray(image.convert("RGBA"))[..., 3] == 255
        if not solid.any():
            raise ValueError("the picture has no solid pixels")
        rows, columns = np.nonzero(solid)
        self.gaps = {
            "left": int(columns.min()),
            "right": int(solid.shape[1] - 1 - columns.max()),
            "bottom": int(solid.shape[0] - 1 - rows.max()),
        }
        # a lone handle or aerial is not the body: a row counts from 3 px up
        self.width = _span(solid.sum(axis=0) >= 3)
        self.height = _span(solid.sum(axis=1) >= 3)


def _span(filled) -> int:
    at = np.nonzero(filled)[0]
    return int(at[-1] - at[0] + 1) if len(at) else 0


def families(names) -> dict[str, dict[str, str]]:
    """{family: {facing: name}} for the pieces drawn from more than one side.

    CRATE_A, CRATE_B ... CRATE_N are fourteen crates and not a crate seen from
    the north, so a family with any other single letter is left out.
    """
    names = set(names)
    lettered = {found[1] for found in map(VARIANT.match, names) if found and found[2] not in "NSEW"}
    found: dict[str, dict[str, str]] = {}
    for name in sorted(names):
        match = FACING.match(name)
        if match and match[1] not in lettered and match[1] not in NOT_FACINGS:
            found.setdefault(match[1], {})[match[2]] = name
    for family, views in found.items():
        # SANDBAG_BARRIER is the front of SANDBAG_BARRIER_NS
        if family in names and not {"S", "EW"} & set(views):
            views["S"] = family
    return {family: views for family, views in found.items() if len(views) > 1}


def check_family(family: str, boxes: dict[str, Box], cut_as_drawn: bool = True) -> list[str]:
    """The rules a piece's views break together, as sentences."""
    faults = []
    for one, other, across_only in (("E", "W", False), ("N", "S", True)):
        if one not in boxes or other not in boxes:
            continue
        a, b = boxes[one], boxes[other]
        # a back view may show less or more standing up, but is as wide as the front
        if abs(a.width - b.width) > 2 or (not across_only and abs(a.height - b.height) > 2):
            faults.append(
                f"pair: the {one} view is {a.width}x{a.height} and the {other} view "
                f"{b.width}x{b.height}; they are one thing seen from two sides"
            )

    front = boxes.get("S") or boxes.get("EW") or boxes.get("N")
    side = boxes.get("E") or boxes.get("NS") or boxes.get("W")
    if front and side and family not in TURN_BY_EYE:
        want = front.height + DEPTH * (front.width - side.width)
        off = side.height - want
        if abs(off) > TURN_SLACK:
            faults.append(
                f"turn: the side view is {side.height} px tall; from the front view "
                f"({front.width}x{front.height}) it should be about {round(want)}"
            )

    facing_walls = {facing: edge for facing, edge in WALL_EDGE.items() if facing in boxes}
    alone = family in STANDS_ALONE or STANDS_ALONE_KINDS.search(family)
    if facing_walls and not alone:
        for facing, edge in facing_walls.items():
            gap = boxes[facing].gaps[edge]
            if gap > FLUSH:
                faults.append(
                    f"wall: the {facing} view stands {gap} px off the {edge} edge; put it "
                    "against its wall, or add it to STANDS_ALONE"
                )
        if not cut_as_drawn:
            faults.append(
                "wall: its art source trims and centres each piece again; it needs "
                '"keepFrame": True'
            )
    return faults


def check_lying(name: str, box: Box) -> list[str]:
    """A bed is as long as a person, whichever way it lies."""
    longest = max(box.width, box.height)
    if LYING.search(name) and longest < PERSON_LONG:
        return [f"lying: {longest} px long; a person needs {PERSON_LONG}"]
    return []


def check_pieces(paths: dict[str, Path], trimmed: set[str] = frozenset()) -> dict[str, list[str]]:
    """{piece or family: faults}. `trimmed` names the pieces the cutter re-centres."""
    boxes = {}
    for name, path in paths.items():
        with Image.open(path) as image:
            boxes[name] = Box(image)
    faults = {name: check_lying(name, box) for name, box in boxes.items()}
    for family, views in families(paths).items():
        seen = {facing: boxes[name] for facing, name in views.items()}
        as_drawn = not trimmed & set(views.values())
        faults[family] = faults.get(family, []) + check_family(family, seen, as_drawn)
    return {name: found for name, found in sorted(faults.items()) if found}


def drawn_paths() -> dict[str, Path]:
    return {Path(name).stem: art.DRAWN / name for name in art.drawn_pieces()}


def trimmed_pieces() -> set[str]:
    """Drawn pieces whose art source is trimmed and centred again when it is cut."""
    config = json.loads(art.REGIONS.read_text(encoding="utf-8"))
    names = set()
    for source in config["sources"]:
        if source.get("keepFrame"):
            continue
        prefabs = source["prefabs"]
        for entry in prefabs.values() if isinstance(prefabs, dict) else prefabs:
            if entry.get("sourceImage"):
                names.add(Path(entry["sourceImage"]).stem)
    return names


def main(argv: list[str]) -> int:
    if argv:
        paths = {path.stem: path for path in sorted(Path(argv[0]).rglob("*.png"))}
        faults = check_pieces(paths)
    else:
        paths = drawn_paths()
        faults = check_pieces(paths, trimmed_pieces())
    for name, found in faults.items():
        print(name)
        for fault in found:
            print("  " + fault)
    print(
        f"{len(paths)} pictures, {len(families(paths))} pieces drawn from more than one "
        f"side: {len(faults)} to look at"
    )
    return 1 if faults else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
