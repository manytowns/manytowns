#!/usr/bin/env python3
"""Check the props the project draws itself against the LPC style guides.

    python3 tools/check_drawn_art.py                 # every piece in assets/generated/drawn
    python3 tools/check_drawn_art.py path/to/A.png   # one or more pieces, Liberated Palette
    python3 tools/check_drawn_art.py --master A.png  # pieces drawn in the game's master palette

Exit status 1 when any piece breaks a rule. The rules are the ones a program
can see; docs/art.md has the whole list, with the ones only an eye
can judge (the viewing angle, where the light falls, whether a piece stands the
way it is drawn).

What is checked:

  tiles    the canvas is whole 32 pixel tiles
  glass    see-through pixels are only the guide's shadow and glass, at its strength
  shadow   the shadow is flat: no dither, in see-through or in opaque pixels
  palette  every solid pixel is on the piece's palette
  black    nothing is pure black
  outline  a warm piece is not ringed in the cool outline shade

Needs Pillow.
"""

from __future__ import annotations

import colorsys
import json
import sys
from collections import Counter
from pathlib import Path

from PIL import Image

import drawn_art_kit as kit

PKG = Path(__file__).resolve().parent.parent
REPO = PKG.parent.parent
DRAWN = REPO / "assets" / "generated" / "drawn"
REGIONS = PKG / "markup" / "authored-prop-regions.json"
ORTHOGONAL = ((1, 0), (-1, 0), (0, 1), (0, -1))

LIBERATED = "liberated"
MASTER = "master"


def palette_colours(name: str) -> set[tuple[int, int, int]]:
    if name == LIBERATED:
        return set(kit.load_palette())
    if name == MASTER:
        return set(kit.load_master_palette())
    raise ValueError(f"unknown palette {name!r}")


def see_through_allowed(name: str) -> set[tuple[int, int, int, int]]:
    if name == LIBERATED:
        return {kit.SHADOW, kit.GLASS}
    return {kit.MASTER_SHADOW, kit.MASTER_GLASS}


def hex_of(colour) -> str:
    return "%02x%02x%02x" % tuple(colour[:3])


def check_image(image: Image.Image, palette: str = LIBERATED) -> list[str]:
    """The rules a drawing breaks, as sentences; empty when it keeps them all."""
    image = image.convert("RGBA")
    width, height = image.size
    px = image.load()
    faults: list[str] = []

    def at(x, y):
        return px[x, y] if 0 <= x < width and 0 <= y < height else kit.CLEAR

    if width % kit.TILE or height % kit.TILE:
        faults.append(f"tiles: the canvas is {width}x{height}, not whole 32 pixel tiles")

    allowed = see_through_allowed(palette)
    shadow = kit.SHADOW if palette == LIBERATED else kit.MASTER_SHADOW
    strange = Counter()
    solid = Counter()
    for y in range(height):
        for x in range(width):
            pixel = px[x, y]
            if pixel[3] == 255:
                solid[pixel[:3]] += 1
            elif pixel[3] > 0 and pixel not in allowed:
                strange[pixel] += 1
    if strange:
        shown = ", ".join(f"{hex_of(c)} at {c[3]} x{n}" for c, n in strange.most_common(3))
        faults.append(
            "glass: see-through pixels other than the guide's shadow "
            f"({hex_of(shadow)} at {shadow[3]}) or glass: {shown}"
        )

    # a dither leaves one pixel holes: clear with shadow on both sides
    holes = 0
    boxed = 0
    for y in range(height):
        for x in range(width):
            if px[x, y][3] != 0:
                continue
            left, right = at(x - 1, y), at(x + 1, y)
            if 0 < left[3] < 255 and 0 < right[3] < 255:
                holes += 1
            around = [at(x + dx, y + dy) for dx, dy in ORTHOGONAL]
            same = around[0][3] == 255 and all(c == around[0] for c in around)
            if same and kit.luminance(around[0]) < 48:
                boxed += 1
    if holes >= 2:
        faults.append(f"shadow: dithered ({holes} one pixel holes); the guide's shadow is flat")
    if boxed >= 4:
        faults.append(
            f"shadow: a checkerboard of solid dark pixels ({boxed} holes); "
            "draw the shadow see-through and flat"
        )

    on_palette = palette_colours(palette)
    off = Counter({colour: n for colour, n in solid.items() if colour not in on_palette})
    if off:
        shown = ", ".join(f"{hex_of(c)} x{n}" for c, n in off.most_common(4))
        faults.append(f"palette: {sum(off.values())} pixels off the {palette} palette: {shown}")
    if solid.get((0, 0, 0)):
        faults.append("black: pure black pixels; use a dark shade of the colour beside them")

    if palette == LIBERATED:
        edge = Counter()
        body = Counter()
        for y in range(height):
            for x in range(width):
                pixel = px[x, y]
                if pixel[3] != 255:
                    continue
                outside = any(at(x + dx, y + dy)[3] != 255 for dx, dy in ORTHOGONAL)
                (edge if outside else body)[pixel[:3]] += 1
        warm = cool = 0
        for colour, n in body.items():
            hue, saturation, value = colorsys.rgb_to_hsv(*(channel / 255 for channel in colour))
            if saturation < 0.18 or value < 0.2:
                continue
            if hue < 0.17 or hue > 0.9:
                warm += n
            elif 0.45 < hue < 0.8:
                cool += n
        edge_total = sum(edge.values())
        navy = edge.get(kit.OUTLINE_COOL[:3], 0)
        mostly_warm = warm > 0.6 * (warm + cool + 1) and warm > 0.3 * sum(body.values())
        if edge_total > 40 and navy > 0.6 * edge_total and mostly_warm:
            faults.append(
                "outline: a warm piece ringed in the cool outline shade; an outline is "
                "a dark shade of what it encloses (kit: finish())"
            )
    return faults


def check_file(path: Path, palette: str = LIBERATED) -> list[str]:
    with Image.open(path) as image:
        return check_image(image, palette)


def drawn_pieces() -> dict[str, str]:
    """Every drawn piece the game cuts, with the palette it is drawn in.

    A source whose atlas is retoned through the exact table ("lut") is drawn in
    the game's master palette already; the others are drawn in the Liberated
    Palette and retoned when the atlas is built.
    """
    config = json.loads(REGIONS.read_text(encoding="utf-8"))
    pieces: dict[str, str] = {}
    prefix = "assets/generated/drawn/"
    for source in config["sources"]:
        palette = MASTER if source["promotion"]["retone"] == "lut" else LIBERATED
        prefabs = source["prefabs"]
        entries = prefabs.values() if isinstance(prefabs, dict) else prefabs
        for entry in entries:
            image = entry.get("sourceImage", "")
            if image.startswith(prefix):
                pieces[image[len(prefix) :]] = palette
    return pieces


def main(argv: list[str]) -> int:
    palette = LIBERATED
    if argv and argv[0] == "--master":
        palette, argv = MASTER, argv[1:]
    if argv:
        targets = [(Path(arg), palette) for arg in argv]
    else:
        targets = [(DRAWN / name, which) for name, which in sorted(drawn_pieces().items())]
    bad = 0
    for path, which in targets:
        faults = check_file(path, which)
        if faults:
            bad += 1
            print(path.name)
            for fault in faults:
                print("  " + fault)
    print(f"{len(targets) - bad} of {len(targets)} pieces keep the checked rules")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
