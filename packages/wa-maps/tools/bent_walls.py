#!/usr/bin/env python3
"""Pieces for flat blocks whose corners are cut off at an angle or rounded.

A wall that turns away from the viewer is the same wall with each column of pixels moved up by as
much as the ground there lies further back. The roof over it has its edge along the same line. All
walls have their pieces in the same places on a sheet of their own, and so have all roofs, so one
table says where each piece is: packs/bent-walls.generated.ts, written by `python3 bent_walls.py`.
"""

import math
from collections.abc import Callable
from functools import cache
from pathlib import Path

from PIL import Image, ImageChops

T = 32
COLUMNS = 24
# The highest wall a block can have (BLOCK_WALL_ROWS in packs/building-bands.ts).
HIGHEST = 12
# How many tiles of each side a corner takes.
SHAPES = {"cut": (1, 2, 3), "round": (1, 2, 3, 4)}
SIDES = ("west", "east")
# How dark a wall gets that faces as far aside as it can: the light comes from the left.
SHADE = {"west": 0.08, "east": 0.24}
# The most a roof's edge takes of a tile, with what is seen of the wall round it.
DEEPEST = 24
# How many rows of pixels a ledge takes, with the shade under it.
LEDGE = 9
OUT_TS = Path(__file__).resolve().parents[1] / "packs/bent-walls.generated.ts"

Art = Callable[[str, str | None], Image.Image]


def lift(shape: str, size: int, x: int) -> int:
    """How far the front is moved back at this column of pixels, from the outer end."""
    whole = size * T
    if shape == "cut":
        return whole - 1 - x
    return round(whole - math.sqrt(whole**2 - (whole - x - 0.5) ** 2))


def turned(shape: str, size: int, x: int) -> float:
    """How far aside the wall faces there: 0 for a front, 1 for a side."""
    return 0.7 if shape == "cut" else 1 - (x + 0.5) / (size * T)


def corners() -> list[tuple[str, int]]:
    return [(shape, size) for shape, sizes in SHAPES.items() for size in sizes]


def reach(shape: str, size: int, column: int) -> list[int]:
    """Which rows of a wall are on one tile of it: 0 for the row that is there on a straight wall,
    -1 for the one below that, and so on."""
    lifts = [lift(shape, size, column * T + x) for x in range(T)]
    return sorted({(y - up) // T for up in lifts for y in range(T)})


def kind_of(row: int, rows: int) -> str:
    """A row of a wall of so many, counted from its foot: the foot, the middle, the top, the only one, or none."""
    if not 0 <= row < rows:
        return "-"
    return "o" if rows == 1 else "f" if row == 0 else "t" if row == rows - 1 else "m"


def numbered(names: list[tuple[str, tuple]]) -> dict[str, int]:
    """The place of each piece on the sheet. Those that look the same share one."""
    looks: dict[tuple, int] = {}
    return {name: looks.setdefault(look, len(looks)) for name, look in names}


def wall_places() -> dict[str, int]:
    """The number of every piece of a wall: "cut 2 west 0 -fm" is what is in the outer column of a
    corner of two tiles where the rows of `reach` are none, the foot and the middle."""
    names: dict[str, tuple] = {}
    for shape, size in corners():
        for side in SIDES:
            for column in range(size):
                rows_on = reach(shape, size, column)
                along = range(column * T, (column + 1) * T)
                lifts = tuple(lift(shape, size, x) + rows_on[0] * T for x in along)
                look = (shape, side, shape == "cut" and column == 0, lifts)
                for rows in range(1, HIGHEST + 1):
                    for up in range(rows + size + 1):
                        kinds = "".join(kind_of(up + row, rows) for row in rows_on)
                        if set(kinds) != {"-"}:
                            names[f"{shape} {size} {side} {column} {kinds}"] = (*look, kinds)
    return numbered(list(names.items()))


def ledge_places() -> dict[str, int]:
    """The number of every piece of a ledge along the top of a wall: "cut 2 west 0 1" is in the outer
    column, one row over the row it would be on if the wall were straight, which is number 0."""
    names = {"straight": 0}
    for shape, size in corners():
        for side in SIDES:
            for column in range(size):
                feet = [T - LEDGE + lift(shape, size, column * T + x) for x in range(T)]
                for up in range(size + 1):
                    if any(up * T - LEDGE < foot < (up + 1) * T for foot in feet):
                        names[f"{shape} {size} {side} {column} {up}"] = len(names)
    return names


def roof_places() -> dict[str, int]:
    """The number of every piece of a roof that its edge goes over: "round 3 north west 1 0" is one
    tile in from the outer end, in the row that is furthest back."""
    names: dict[str, int] = {}
    for shape, size in corners():
        for end in ("north", "south"):
            for side in SIDES:
                for x in range(size):
                    for y in range(size):
                        lifts = [lift(shape, size, x * T + px) - y * T for px in range(T)]
                        if min(lifts) < T and max(lifts) > -DEEPEST:
                            names[f"{shape} {size} {end} {side} {x} {y}"] = len(names)
    return names


def open_tiles() -> dict[str, list[list[int]]]:
    """The tiles of ground at a corner that people can stand on: most of each is outside."""
    out = {}
    for shape, size in corners():
        tiles = []
        for y in range(size):
            for x in range(size):
                inside = sum(
                    max(0, min(T, (y + 1) * T - lift(shape, size, x * T + px))) for px in range(T)
                )
                if inside < 0.4 * T * T:
                    tiles.append([x, y])
        out[f"{shape} {size}"] = tiles
    return out


def firsts(places: dict[str, int]) -> list[str]:
    """One name for each place, in their order."""
    names: dict[int, str] = {}
    for name, number in places.items():
        names.setdefault(number, name)
    return [names[number] for number in range(len(names))]


def shelved(pieces: list[Image.Image]) -> Image.Image:
    sheet = Image.new("RGBA", (COLUMNS * T, -(-len(pieces) // COLUMNS) * T))
    for number, piece in enumerate(pieces):
        sheet.paste(piece, (number % COLUMNS * T, number // COLUMNS * T))
    return sheet


def drawn(size: tuple[int, int], tiles: list[Image.Image], places: list[int]) -> Image.Image:
    """A sheet of the pixels at these places in the tiles, which are counted through. -1 is clear."""
    pixels = [pixel for tile in tiles for pixel in zip(*[iter(tile.convert("RGBA").tobytes())] * 4)]
    pixels.append((0, 0, 0, 0))
    sheet = Image.new("RGBA", size)
    sheet.putdata([pixels[place] for place in places])
    return sheet


# The tiles of a wall that its pieces are cut from.
WALL_TILES = [(kind, end) for kind in "ftmo" for end in ("west", None, "east")]


@cache
def wall_pixels() -> tuple[tuple[int, int], list[int], Image.Image]:
    """The size of the sheet of a wall, where each of its pixels comes from (see `drawn`), and how
    much of the light each gets."""
    names = firsts(wall_places())
    width, height = COLUMNS * T, -(-len(names) // COLUMNS) * T
    places = [-1] * (width * height)
    light = Image.new("L", (width, height), 255)
    for number, name in enumerate(names):
        shape, size_, side, column_, kinds = name.split(" ")
        size, column = int(size_), int(column_)
        left, top = number % COLUMNS * T, number // COLUMNS * T
        # A round wall has no corner to draw an end at.
        end = side if column == 0 and shape == "cut" else None
        rows = dict(zip(reach(shape, size, column), kinds))
        for x in range(T):
            along = column * T + x
            up = lift(shape, size, along)
            across = x if side == "west" else T - 1 - x
            by = round(255 * (1 - SHADE[side] * turned(shape, size, along)))
            light.paste(by, (left + across, top, left + across + 1, top + T))
            for y in range(T):
                # Counted from the foot of the tile, as the rows are.
                row, rest = divmod(y - up, T)
                if rows[row] == "-":
                    continue
                tile = WALL_TILES.index((rows[row], end))
                to = (top + T - 1 - y) * width + left + across
                places[to] = (tile * T + T - 1 - rest) * T + across
    return (width, height), places, light


def bent_wall(art: Art) -> Image.Image:
    """All pieces of one wall. `art` gives a tile of it: "f", "t", "m" or "o" as in `kind_of`, at its
    "west" end, its "east" end or between."""
    size, places, light = wall_pixels()
    sheet = drawn(size, [art(kind, end) for kind, end in WALL_TILES], places)
    alpha = sheet.getchannel("A")
    out = ImageChops.multiply(sheet.convert("RGB"), Image.merge("RGB", [light] * 3))
    out.putalpha(alpha)
    return out


def bent_ledge(ledge: Image.Image) -> Image.Image:
    """All pieces of one ledge, from the tile of a straight wall that has it at its top."""
    pieces = [ledge]
    for name in list(ledge_places())[1:]:
        shape, size_, side, column, up = name.split(" ")
        size = int(size_)
        piece = Image.new("RGBA", (T, T))
        for x in range(T):
            along = int(column) * T + x
            at = int(up) * T - lift(shape, size, along)
            strip = ledge.crop((x, 0, x + 1, LEDGE))
            by = 1 - SHADE[side] * turned(shape, size, along)
            for y in range(LEDGE):
                *color, alpha = strip.getpixel((0, y))
                if 0 <= at + y < T:
                    piece.putpixel((x, at + y), (*(round(one * by) for one in color), alpha))
        pieces.append(piece if side == "west" else piece.transpose(Image.Transpose.FLIP_LEFT_RIGHT))
    return shelved(pieces)


def edge_depth(edge: Image.Image, middle: Image.Image, side: str) -> int:
    """How many pixels of a tile its edge takes on this side."""
    turn = {"north": 0, "west": 270, "south": 180, "east": 90}[side]
    apart = ImageChops.difference(edge.rotate(turn), middle.rotate(turn)).convert("RGBA")
    depth = 0
    for y in range(T):
        row = apart.crop((0, y, T, y + 1))
        if sum(max(row.getpixel((x, 0))) > 24 for x in range(T)) > T // 2:
            depth = y + 1
    return min(depth, DEEPEST)


ROOF_TILES = ("middle", "north", "south", "west", "east")


@cache
def roof_pixels(*depths: int) -> tuple[tuple[int, int], list[int]]:
    """The size of the sheet of a roof whose edges take so many pixels, in the order of ROOF_TILES,
    and where each of its pixels comes from (see `drawn`)."""
    deep = dict(zip(ROOF_TILES[1:], depths))
    rim = min(depths)
    names = firsts(roof_places())
    width, height = COLUMNS * T, -(-len(names) // COLUMNS) * T
    places = [-1] * (width * height)

    def pixel(of: str, x: int, y: int) -> int:
        return (ROOF_TILES.index(of) * T + y) * T + x

    for number, name in enumerate(names):
        shape, size_, end, side, x_, y_ = name.split(" ")
        size = int(size_)
        lifts = [lift(shape, size, at) for at in range(size * T)]
        whole = size * T
        # A wall round the roof shows its inside at the back and its outside in front, below its
        # top: less of it the more it turns aside.
        # Along a cut corner evenly, and round a round one as the wall turns.
        power = 1 if shape == "cut" else 0.5
        faces = [
            min(round((deep[end] - rim) * (1 - up / whole) ** power), whole - up) for up in lifts
        ]
        # Where the top of that wall begins.
        tops = [up + face for up, face in zip(lifts, faces)] if end == "south" else lifts
        at_x, at_y = number % COLUMNS * T, number // COLUMNS * T
        for px in range(T):
            for py in range(T):
                # From the outer end and from the back or the front, which is where the edge is.
                x, y = int(x_) * T + px, int(y_) * T + py
                if y < lifts[x]:
                    continue
                left = px if side == "west" else T - 1 - px
                top = py if end == "north" else T - 1 - py
                down = y - tops[x]
                across = x - next((at for at, up in enumerate(tops) if up <= y), x)
                if 0 <= down and across < deep[side] and across <= down:
                    place = pixel(side, across if side == "west" else T - 1 - across, top)
                elif end == "south" and down < rim:
                    place = pixel(end, left, T - 1 - (deep[end] - rim) - down)
                elif end == "north" and down < rim + faces[x]:
                    place = pixel(end, left, down)
                else:
                    place = pixel("middle", left, top)
                places[(at_y + top) * width + at_x + left] = place
    return (width, height), places


def bent_roof(tile: Callable[[str], Image.Image]) -> Image.Image:
    """All pieces of one roof. `tile` gives its "middle", and the one with an edge on the "north",
    "south", "west" or "east"."""
    middle, *edges = tiles = [tile(name).convert("RGBA") for name in ROOF_TILES]
    size, places = roof_pixels(
        *(edge_depth(edge, middle, side) for side, edge in zip(ROOF_TILES[1:], edges))
    )
    return drawn(size, tiles, places)


def bent_sheet(*parts: Image.Image) -> Image.Image:
    """Walls and roofs on one sheet, one below the other."""
    sheet = Image.new("RGBA", (COLUMNS * T, sum(part.height for part in parts)))
    row = 0
    for part in parts:
        sheet.paste(part, (0, row))
        row += part.height
    return sheet


def mask_roof(flat: Image.Image) -> Image.Image:
    """The pieces of a roof without an edge of its own."""
    return bent_roof(lambda _side: flat)


def main() -> None:
    walls, roofs, ledges = wall_places(), roof_places(), ledge_places()

    def table(places: dict[str, int]) -> list[str]:
        return [f'  "{name}": {number},' for name, number in places.items()]

    on = {
        f"{shape} {size} {column}": reach(shape, size, column)
        for shape, size in corners()
        for column in range(size)
    }
    OUT_TS.write_text(
        "\n".join(
            [
                "// Generated by tools/bent_walls.py. Do not edit.",
                f"export const BENT_COLUMNS = {COLUMNS};",
                f"export const BENT_WALL_ROWS = {-(-(max(walls.values()) + 1) // COLUMNS)};",
                f"export const BENT_ROOF_ROWS = {-(-(max(roofs.values()) + 1) // COLUMNS)};",
                f"export const BENT_LEDGE_ROWS = {-(-len(ledges) // COLUMNS)};",
                "/** What is on each tile of a bent wall: its own row, and those below it. */",
                "export const BENT_REACH: Readonly<Record<string, readonly number[]>> = {",
                *(f'  "{name}": {rows},' for name, rows in on.items()),
                "};",
                "/** The tiles at a corner that are ground to stand on, from the outer end inwards. */",
                "export const BENT_OPEN: Readonly<Record<string, readonly (readonly [number, number])[]>> = {",
                *(f'  "{name}": {tiles},' for name, tiles in open_tiles().items()),
                "};",
                "export const BENT_WALL_PIECES: Readonly<Record<string, number>> = {",
                *table(walls),
                "};",
                "export const BENT_ROOF_PIECES: Readonly<Record<string, number>> = {",
                *table(roofs),
                "};",
                "export const BENT_LEDGE_PIECES: Readonly<Record<string, number>> = {",
                *table(ledges),
                "};",
            ]
        )
        + "\n"
    )


if __name__ == "__main__":
    main()
