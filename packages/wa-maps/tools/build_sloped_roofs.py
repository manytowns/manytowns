#!/usr/bin/env python3
"""Make the sheets of the engine's sloped roofs for blocks, one for each kind of shingle.

    build_sloped_roofs.py

They are cut from the finished sheet of LPC Roofs in assets/map-sheets, so they are never retoned
again, and laid out as sloped_roofs.py says. The same input always gives the same files.
"""

from build_city_art import REPO, finished, tile
from sloped_roofs import sloped_roof

OUT = REPO / "assets/lpc-sloped-roofs"
# Where each family begins on the sheet, as ROOF_FAMILIES in packs/building-bands.ts has it.
FAMILIES = {
    "slate-mauve": 0, "slate-pale": 5, "cobalt": 10, "green-shingle": 15, "red-tile": 20,
    "brown-shingle": 25, "white-shake": 30, "dark-slate": 35, "maroon": 40, "dark-green": 45,
}  # fmt: skip


def main() -> None:
    roofs = finished("lpct-roofs")
    OUT.mkdir(parents=True, exist_ok=True)
    for name, column in FAMILIES.items():
        ridge = tile(roofs, column + 2, 2)
        sheet = sloped_roof(
            {
                "south": tile(roofs, column + 2, 5),
                "west": tile(roofs, column + 1, 2),
                "east": tile(roofs, column + 3, 2),
                "ridge": ridge,
                "lip": tile(roofs, column + 2, 20),
            },
            # From across its ridge, the light side to the dark one.
            {
                kind: ridge.getpixel((x, 8))
                for kind, x in (("light", 15), ("mid", 13), ("dark", 12), ("black", 19))
            },
        )
        sheet.save(OUT / f"sloped-{name}.png", optimize=True)


if __name__ == "__main__":
    main()
