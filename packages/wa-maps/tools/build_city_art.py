#!/usr/bin/env python3
"""Make the two sheets a modern street is drawn from.

    build_city_art.py

`assets/lpc-city-streets/city-streets.png`: asphalt with edges of its own (LPC Streets has only the
middle of a road), the square sidewalk, and road markings in white and yellow.
`assets/lpc-city-fronts/city-fronts.png`: what a building on such a street needs beside the brick
walls: shop windows with the lights on, flat roofs with a raised edge in every wall color, iron
balconies and fire escapes, and things that stand on a roof.

Both are cut from sheets the game already ships, so they start from the finished pictures in
assets/map-sheets and are never retoned again. Also writes packs/city-art.generated.ts, which says
where each piece is. The same input always gives the same files.
"""

import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

import bent_walls
import broken_walls
from drawn_art_kit import SHADOW, Sprite, load_master_palette, load_palette, ramp

REPO = Path(__file__).resolve().parents[3]
SHEETS = REPO / "assets/map-sheets"
OUT_TS = REPO / "packages/wa-maps/packs/city-art.generated.ts"
T = 32
CLEAR = (0, 0, 0, 0)

INK = (23, 23, 34, 255)
IRON = (41, 39, 49, 255)
IRON_BLUE = (49, 46, 66, 255)
IRON_LIGHT = (87, 82, 82, 255)
SHADE = (26, 21, 22, 96)
STONE = {"line": (49, 46, 66, 255), "light": (190, 186, 169, 255), "mid": (172, 145, 128, 255),
         "dark": (144, 127, 127, 255)}  # fmt: skip
DARK_STONE = {"line": INK, "light": (144, 127, 127, 255), "mid": (110, 100, 102, 255),
              "dark": (87, 82, 82, 255)}  # fmt: skip

STOREFRONTS = {"BLUEGREY": 0, "CREAM": 7, "MAHOGANY": 14, "TAN": 21, "GREEN": 28, "SLATE": 35}
# Its three tiles of plain wall on the Victorian sheet: left end, middle, right end (None: the left
# one turned round), and whether its stone is dark.
WALLS = {
    "RED": ((0, 45), (9, 45), None, False),
    "ROSE": ((0, 49), (9, 49), None, False),
    "MAROON": ((0, 53), (9, 53), None, True),
    "BROWN": ((6, 62), (7, 62), (8, 62), False),
    "ORANGE": ((12, 62), (13, 62), (14, 62), False),
    "PALE_MORTAR": ((15, 62), (16, 62), (17, 62), False),
    "TAN": ((3, 62), (4, 62), (5, 62), False),
    "CREAM": ((21, 62), (22, 62), (23, 62), False),
    "SLATE": ((18, 62), (19, 62), (20, 62), True),
    "SOOT": ((9, 62), (10, 62), (11, 62), True),
}


def finished(name: str) -> Image.Image:
    """A shipped sheet without the gutters round its tiles."""
    version = json.loads((SHEETS / "sheets.json").read_text())["version"]
    path = SHEETS / f"tilesets/{name}.{version}.png"
    sheet = Image.open(path).convert("RGBA")
    step = T + 2
    columns, rows = sheet.width // step, sheet.height // step
    out = Image.new("RGBA", (columns * T, rows * T))
    for y in range(rows):
        for x in range(columns):
            at = (x * step + 1, y * step + 1)
            out.paste(sheet.crop((*at, at[0] + T, at[1] + T)), (x * T, y * T))
    return out


def tile(sheet: Image.Image, x: float, y: float, w: float = 1, h: float = 1) -> Image.Image:
    return sheet.crop(tuple(round(v * T) for v in (x, y, x + w, y + h)))


def blank(w: int, h: int) -> Image.Image:
    return Image.new("RGBA", (w * T, h * T))


def mirrored(image: Image.Image) -> Image.Image:
    return image.transpose(Image.Transpose.FLIP_LEFT_RIGHT)


# ── Streets ────────────────────────────────────────────────────────────────


def asphalt_edge(fill: Image.Image, corners: int, line: tuple[int, ...]) -> Image.Image:
    """The road where only some of a tile's corners are road: 1 top left, 2 top right, 4 bottom
    right, 8 bottom left. It ends 12 pixels from a corner, under the curb of a sidewalk there."""
    here = [bool(corners & bit) for bit in (1, 2, 4, 8)]
    ragged = np.random.default_rng(7).random((T, T)) * 0.05
    out = blank(1, 1)

    def road(x: int, y: int) -> bool:
        u, v = (x + 0.5) / T, (y + 0.5) / T
        value = (
            here[0] * (1 - u) * (1 - v) + here[1] * u * (1 - v) + here[2] * u * v
            + here[3] * (1 - u) * v
        )  # fmt: skip
        # Even at the tile's own edges, so that two tiles always meet.
        inner = 0 < x < T - 1 and 0 < y < T - 1
        return value > 0.62 + (ragged[y % T, x % T] if inner else 0.02)

    for y in range(T):
        for x in range(T):
            if not road(x, y):
                continue
            around = ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1))
            edge = any(0 <= a < T and 0 <= b < T and not road(a, b) for a, b in around)
            out.putpixel((x, y), line if edge else fill.getpixel((x, y)))
    return out


def recolored(image: Image.Image, color: tuple[int, int, int]) -> Image.Image:
    out = Image.new("RGBA", image.size)
    out.paste((*color, 255), (0, 0), image.getchannel("A"))
    return out


# The solid lines on the markings sheet, by the sides they run to: 1 north, 2 east, 4 south, 8 west.
LINES = {6: (0, 0), 12: (1, 0), 10: (2, 0), 5: (3, 0), 7: (4, 0), 3: (0, 1), 9: (1, 1), 11: (2, 1),
         14: (3, 1), 13: (4, 1), 1: (0, 2), 4: (1, 2), 8: (2, 2), 2: (3, 2), 15: (4, 2)}  # fmt: skip
# The square sidewalk by its corners, as for asphalt.
WALK = {4: (0, 0), 12: (1, 0), 8: (2, 0), 11: (3, 0), 7: (4, 0), 6: (0, 1), 15: (1, 1), 9: (2, 1),
        13: (3, 1), 14: (4, 1), 2: (0, 2), 3: (1, 2), 1: (2, 2), 10: (3, 2), 5: (4, 2)}  # fmt: skip
# Whole tiles of road: plain ones, and a few with a crack.
FILLS = (0, 1, 2, 3, 6, 7, 8, 9, 12, 13, 14, 15, 17, 4, 16, 18)
STREET_COLUMNS = 16
WHITE = (191, 191, 191)
YELLOW = (196, 156, 68)


def streets() -> Image.Image:
    out = blank(STREET_COLUMNS, 8)
    put = lambda image, x, y: out.paste(image, (x * T, y * T))  # noqa: E731
    for row, (name, line) in enumerate(
        (("lpct-street", (41, 49, 58, 255)), ("lpc-street-light", (74, 70, 78, 255)))
    ):
        road = finished(name)
        for corners in range(1, 15):
            put(asphalt_edge(tile(road, corners % 4, 0), corners, line), corners, row)
        for i, fill in enumerate(FILLS):
            put(tile(road, fill % 6, fill // 6), i, 2 + row)
    walk = finished("lpc-sidewalk")
    for corners, at in WALK.items():
        put(tile(walk, *at), corners, 4)
    marks = finished("lpc-road-markings")
    for row, color in ((5, WHITE), (6, YELLOW)):
        for sides, at in LINES.items():
            put(recolored(tile(marks, *at), color), sides, row)
        put(recolored(tile(marks, 2, 3), color), 2 * (row - 5), 7)
        put(recolored(tile(marks, 3, 3), color), 2 * (row - 5) + 1, 7)
    bars = blank(1, 1)
    for y in (4, 20):
        bars.paste((*WHITE, 255), (0, y, T, y + 8))
    put(bars, 4, 7)
    put(bars.transpose(Image.Transpose.ROTATE_90), 5, 7)
    return out


# ── Shop windows ───────────────────────────────────────────────────────────

LAMPLIGHT = ((250, 206, 122), (222, 158, 82))
GOODS = ((116, 68, 52, 255), (146, 88, 58, 255), (92, 58, 60, 255))


def goods(width: int, height: int, foot: int, seed: int) -> Image.Image:
    """What stands in a lit window: dark shapes on its floor and one shelf."""
    random = np.random.default_rng(seed)
    out = Image.new("RGBA", (width, height))
    draw = ImageDraw.Draw(out)
    shelf = foot - 22
    draw.rectangle((0, shelf, width, shelf + 1), fill=GOODS[2])
    for base, tall in ((foot, 14), (shelf - 1, 10)):
        x = int(random.integers(1, 5))
        while x < width - 6:
            color = GOODS[int(random.integers(0, 3))]
            kind = int(random.integers(0, 5))
            h = tall - int(random.integers(0, 5))
            if kind == 0:  # a bottle
                draw.rectangle((x, base - h + 5, x + 3, base), fill=color)
                draw.rectangle((x + 1, base - h, x + 2, base), fill=color)
                x += 6
            elif kind == 1:  # a box
                draw.rectangle((x, base - h // 2 - 1, x + 7, base), fill=color)
                x += 10
            elif kind == 2:  # a jar
                draw.rectangle((x, base - 6, x + 5, base), fill=color)
                draw.rectangle((x + 1, base - 8, x + 4, base - 8), fill=color)
                x += 8
            elif kind == 3:  # a plant
                draw.ellipse((x, base - h, x + 7, base - 4), fill=color)
                draw.rectangle((x + 2, base - 4, x + 5, base), fill=color)
                x += 10
            else:
                x += 5
    return out


def lit(window: Image.Image, seed: int, shaped: Image.Image | None = None) -> Image.Image:
    """The same window with somebody in: its black glass is a warm room. `shaped` is one with the
    same glass, for a dark frame that is drawn in black as well."""
    out = window.copy()
    glass = [
        (x, y)
        for y in range(window.height)
        for x in range(window.width)
        if (shaped or window).getpixel((x, y)) == (7, 7, 7, 255)
    ]
    top, foot = min(y for _, y in glass), max(y for _, y in glass)
    inside = goods(window.width, window.height, foot, seed)
    for x, y in glass:
        share = (y - top) / max(1, foot - top)
        room = tuple(round(a + (b - a) * share) for a, b in zip(*LAMPLIGHT, strict=True))
        thing = inside.getpixel((x, y))
        out.putpixel((x, y), thing if thing[3] else (*room, 255))
    return out


def shop_windows(victorian: Image.Image, fronts: Image.Image) -> dict[str, Image.Image]:
    out = {}

    def window(top: int, width: int) -> Image.Image:
        whole = blank(width, 3)
        for x in range(width):
            column = 16 if x == 0 else 18 if x == width - 1 else 17
            whole.paste(tile(victorian, column, top + 3, 1, 3), (x * T, 0))
        return whole

    for seed, (name, top) in enumerate(STOREFRONTS.items()):
        for width in range(2, 6):
            out[f"SHOP_{name}_{width}"] = lit(window(top, width), seed * 10 + width, window(0, width))
    out["PANE_DARK"] = lit(tile(fronts, 6, 10, 1, 3), 3)
    out["PANE_PALE"] = lit(tile(fronts, 7, 10, 1, 3), 5)
    return out


# ── Flat roofs ─────────────────────────────────────────────────────────────


def parapet(victorian: Image.Image, wall: tuple) -> Image.Image:
    """The raised edge round a flat roof, three tiles by three; the middle ones repeat."""
    left, middle, right, dark = wall
    stone = DARK_STONE if dark else STONE
    W = H = 3 * T
    brick = blank(3, 1)
    brick.paste(tile(victorian, *left), (0, 0))
    brick.paste(tile(victorian, *middle), (T, 0))
    end = tile(victorian, *right) if right else mirrored(tile(victorian, *left))
    brick.paste(end, (2 * T, 0))
    plain = blank(3, 1)
    for x in range(3):
        plain.paste(tile(victorian, *middle), (x * T, 0))
    out = blank(3, 3)
    draw = ImageDraw.Draw(out)

    def coping(x0: int, y0: int, x1: int, y1: int) -> None:
        draw.rectangle((x0, y0, x1, y1), fill=stone["mid"])

    # The far side: its stone, and the brick that faces the roof, which is in shade.
    far = plain.crop((0, 8, W, 20))
    dim = Image.new("RGBA", far.size, (26, 21, 22, 90))
    far.alpha_composite(dim)
    out.paste(far, (0, 8))
    coping(0, 1, W - 1, 6)
    draw.line((0, 0, W, 0), fill=stone["line"])
    draw.line((0, 1, W, 1), fill=stone["light"])
    draw.line((0, 6, W, 6), fill=stone["dark"])
    draw.line((0, 7, W, 7), fill=stone["line"])
    draw.rectangle((0, 20, W, 23), fill=(26, 21, 22, 110))
    # Both ends, seen from above; the west one shades the roof beside it.
    draw.rectangle((7, 20, 10, 2 * T + 11), fill=(26, 21, 22, 110))
    for x, shine in ((0, 1), (W - 7, W - 6)):
        coping(x, 1, x + 6, 2 * T + 18)
        draw.line((x, 0, x, 2 * T + 18), fill=stone["line"])
        draw.line((x + 6, 8, x + 6, 2 * T + 12), fill=stone["line"])
        draw.line((shine, 1, shine, 2 * T + 17), fill=stone["light"])
        draw.line((x + 5, 7, x + 5, 2 * T + 12), fill=stone["dark"])
    # The near side: its stone hides the roof behind it, and its brick runs on into the wall.
    near = 2 * T + 12
    out.paste(brick.crop((0, 0, W, H - near - 7)), (0, near + 7))
    coping(1, near + 1, W - 2, near + 5)
    draw.line((7, near, W - 8, near), fill=stone["line"])
    draw.line((1, near + 1, W - 2, near + 1), fill=stone["light"])
    draw.line((1, near + 5, W - 2, near + 5), fill=stone["dark"])
    draw.line((0, near + 6, W, near + 6), fill=stone["line"])
    draw.rectangle((0, near + 7, W, near + 8), fill=stone["line"][:3] + (110,))
    under = blank(3, 3)
    under.paste(brick.crop((0, 0, W, H - near - 7)), (0, near + 7))
    under.alpha_composite(out)
    return under


def inner_corners(edge: Image.Image) -> Image.Image:
    """Where the raised edge turns outwards, as in the corner of an L: the four tiles that have
    roof on all sides but the corner, laid out as those corners are (north above, west left)."""
    out = blank(2, 2)
    far, near = (0, 24), (12, T)
    for y, (top, foot) in enumerate((far, near)):
        for x in (0, 1):
            side = tile(edge, 2 * x, 1)
            strip = (0, top, 11, foot) if x == 0 else (T - 7, top, T, foot)
            out.paste(side.crop(strip), (x * T + strip[0], y * T + top))
    return out


def decks(street: Image.Image, light: Image.Image) -> dict[str, Image.Image]:
    """What lies on a flat roof: tar, pale gravel, and red clay tiles."""
    random = np.random.default_rng(3)

    def speckled(base: Image.Image, tint: tuple, specks: list, count: int) -> Image.Image:
        out = base.copy()
        out.alpha_composite(Image.new("RGBA", base.size, tint))
        for _ in range(count):
            x, y = random.integers(0, base.width), random.integers(0, base.height)
            out.putpixel((int(x), int(y)), specks[int(random.integers(0, len(specks)))])
        return out

    tar = speckled(
        tile(street, 0, 0, 4, 1), (34, 30, 38, 120), [(41, 39, 49, 255), (66, 66, 74, 255)], 40
    )
    # A seam between two lengths of roofing felt.
    ImageDraw.Draw(tar).line((T, 9, 2 * T - 1, 9), fill=(38, 38, 46, 255))
    gravel = speckled(
        tile(light, 0, 0, 4, 1), (150, 140, 128, 110),
        [(172, 160, 146, 255), (112, 104, 102, 255), (144, 127, 127, 255)], 420,
    )  # fmt: skip
    clay = Image.new("RGBA", (4 * T, T), (132, 76, 62, 255))
    draw = ImageDraw.Draw(clay)
    for y in range(0, T, 16):
        for x in range(0, 4 * T, 16):
            shade = ((132, 76, 62, 255), (140, 84, 66, 255), (122, 70, 60, 255))
            draw.rectangle((x, y, x + 15, y + 15), fill=(92, 54, 50, 255))
            draw.rectangle((x, y, x + 14, y + 14), fill=shade[int(random.integers(0, 3))])
            draw.line((x, y, x + 14, y), fill=(156, 98, 76, 255))
    return {"DECK_TAR": tar, "DECK_GRAVEL": gravel, "DECK_CLAY": clay}


# ── Iron ───────────────────────────────────────────────────────────────────


def slats(draw: ImageDraw.ImageDraw, x0: int, x1: int, y0: int, y1: int) -> None:
    for y in range(y0, y1 + 1, 4):
        draw.rectangle((x0, y, x1, y + 1), fill=IRON)


def deck_row(front: bool) -> Image.Image:
    """A row of a balcony's floor, three tiles for left end, middle and right end."""
    out = blank(3, 1)
    draw = ImageDraw.Draw(out)
    slats(draw, 0, 3 * T - 1, 0, T - 1)
    for x in (0, 3 * T - 3):
        draw.rectangle((x, 0, x + 2, T - 1), fill=INK)
    if front:
        draw.rectangle((0, T - 4, 3 * T - 1, T - 1), fill=INK)
        draw.line((0, T - 4, 3 * T - 1, T - 4), fill=IRON_LIGHT)
    return out


def railing() -> Image.Image:
    """The front of a balcony, one tile high."""
    out = blank(3, 1)
    draw = ImageDraw.Draw(out)
    top, foot = 10, T - 4
    for x in range(4, 3 * T - 3, 8):
        draw.rectangle((x, top + 3, x + 1, foot), fill=IRON)
        draw.line((x + 2, top + 3, x + 2, foot), fill=IRON_LIGHT)
        # A little scroll between the bars.
        draw.point([(x + 4, top + 6), (x + 5, top + 5), (x + 5, top + 7), (x + 6, top + 6)], INK)
    draw.rectangle((0, top, 3 * T - 1, top + 2), fill=INK)
    draw.line((0, top, 3 * T - 1, top), fill=IRON_LIGHT)
    for x in (0, 3 * T - 4):
        draw.rectangle((x, top - 2, x + 3, T - 1), fill=INK)
        draw.line((x + 1, top - 1, x + 1, T - 2), fill=IRON_LIGHT)
    return out


def rail_side(rows: int, top: int = 10) -> Image.Image:
    """The rail along both ends of a balcony, back to the wall: it stands a rail's height above its
    deck, so it starts in the row over that."""
    out = blank(3, rows)
    draw = ImageDraw.Draw(out)
    for x in (0, 3 * T - 3):
        draw.rectangle((x, top, x + 2, rows * T - 1), fill=INK)
        draw.line((x + 1, top + 1, x + 1, rows * T - 1), fill=IRON_LIGHT)
    return out


def balcony_shade() -> Image.Image:
    out = blank(3, 1)
    draw = ImageDraw.Draw(out)
    draw.rectangle((2, 0, 3 * T - 1, 9), fill=SHADE)
    return out


def post(victorian: Image.Image) -> dict[str, Image.Image]:
    """The iron post that holds up a gallery: top, middle and foot, at a tile's left, middle, right."""
    tall = tile(victorian, 22, 67, 1, 4)
    tall = tall.crop(tall.getbbox())
    parts = {
        "TOP": tall.crop((0, 0, tall.width, T)),
        "MID": tall.crop((0, T, tall.width, 2 * T)),
        "FOOT": tall.crop((0, tall.height - T, tall.width, tall.height)),
    }
    out = {}
    for part, image in parts.items():
        for side, x in (("LEFT", 0), ("CENTRE", (T - tall.width) // 2), ("RIGHT", T - tall.width)):
            cell = blank(1, 1)
            if part == "FOOT":
                shadow = ImageDraw.Draw(cell)
                shadow.rectangle((x + 4, T - 3, min(T - 1, x + tall.width + 3), T - 1), fill=SHADE)
                image = image.crop((0, 2, tall.width, T))
            cell.alpha_composite(image, (x, 0))
            out[f"GALLERY_{part}_{side}"] = cell
    return out


def flight(draw: ImageDraw.ImageDraw, x0: int, y0: int, x1: int, y1: int) -> None:
    """Iron steps from (x0, y0) down to (x1, y1), with a rail on the near side."""
    across = 15
    steps = (y1 - y0) // 6
    for i in range(steps + 1):
        x, y = round(x0 + (x1 - x0) * i / steps), round(y0 + (y1 - y0) * i / steps)
        draw.rectangle((x, y, x + across, y + 2), fill=IRON)
        draw.line((x, y, x + across, y), fill=IRON_LIGHT)
    for shift in (0, across):
        for width, color in ((3, INK), (1, IRON_BLUE)):
            draw.line((x0 + shift, y0, x1 + shift, y1), fill=color, width=width)
    for shift in (0, across):
        draw.line((x0 + shift, y0 - 14, x1 + shift, y1 - 14), fill=INK, width=2)
        for i in range(0, steps + 1, 4):
            x, y = round(x0 + (x1 - x0) * i / steps) + shift, round(y0 + (y1 - y0) * i / steps)
            draw.line((x, y - 14, x, y), fill=IRON_LIGHT)


def fire_escape() -> dict[str, Image.Image]:
    """Three storeys of a fire escape, cut into the landings and what hangs between them. A storey
    is four tiles; the flights go down to the right (A) and to the left (B) by turns."""
    landing = deck_row(True)

    def storeys(turned: bool) -> Image.Image:
        tall = blank(3, 9)
        for row in (0, 4, 8):
            tall.paste(landing, (0, row * T))
        draw = ImageDraw.Draw(tall)
        for storey in (0, 1):
            y = storey * 4 * T + 18
            ends = (10, 70) if (storey == 0) != turned else (70, 10)
            flight(draw, ends[0], y, ends[1], y + 4 * T - 4)
        return tall

    a, b = storeys(False), storeys(True)

    def rows(image: Image.Image, first: int, count: int) -> Image.Image:
        return image.crop((0, first * T, 3 * T, (first + count) * T))

    ladder = blank(1, 1)
    draw = ImageDraw.Draw(ladder)
    for x in (8, 21):
        draw.rectangle((x, 0, x + 2, T - 3), fill=INK)
        draw.line((x + 1, 0, x + 1, T - 4), fill=IRON_LIGHT)
    for y in range(3, T - 4, 7):
        draw.rectangle((11, y, 20, y + 1), fill=IRON)
    return {
        "ESCAPE_ONLY": landing,
        "ESCAPE_TOP_A": rows(a, 0, 1),
        "ESCAPE_TOP_B": rows(b, 0, 1),
        "ESCAPE_FLIGHT_A": rows(a, 1, 3),
        "ESCAPE_FLIGHT_B": rows(b, 1, 3),
        # One flight comes down to it and the next goes on.
        "ESCAPE_BETWEEN_A": rows(b, 4, 1),
        "ESCAPE_BETWEEN_B": rows(a, 4, 1),
        "ESCAPE_LAST_A": rows(b, 8, 1),
        "ESCAPE_LAST_B": rows(a, 8, 1),
        "ESCAPE_LADDER": ladder,
    }


def iron_pieces(victorian: Image.Image) -> dict[str, Image.Image]:
    """Loose ironwork a plan can hang or stand anywhere."""
    out = {}
    stairs = blank(3, 5)
    flight(ImageDraw.Draw(stairs), 6, 30, 72, 5 * T - 4)
    out["IRON_STAIRS_RIGHT"] = stairs
    out["IRON_STAIRS_LEFT"] = mirrored(stairs)
    landing = blank(3, 2)
    landing.alpha_composite(deck_row(True), (0, T))
    landing.alpha_composite(rail_side(2))
    landing.alpha_composite(railing(), (0, T))
    out["IRON_LANDING"] = landing
    rail = blank(3, 1)
    ImageDraw.Draw(rail).rectangle((3, T - 4, 3 * T - 1, T - 1), fill=SHADE)
    rail.alpha_composite(railing())
    out["IRON_RAILING_WIDE"] = rail
    out["IRON_RAILING"] = tile(rail, 1, 0)
    ladder = blank(1, 3)
    draw = ImageDraw.Draw(ladder)
    for x in (8, 21):
        draw.rectangle((x, 0, x + 2, 3 * T - 1), fill=INK)
        draw.line((x + 1, 0, x + 1, 3 * T - 2), fill=IRON_LIGHT)
    for y in range(3, 3 * T - 3, 7):
        draw.rectangle((11, y, 20, y + 1), fill=IRON)
    out["IRON_LADDER"] = ladder
    standing = blank(1, 3)
    parts = post(victorian)
    for y, part in enumerate(("TOP", "MID", "FOOT")):
        standing.paste(parts[f"GALLERY_{part}_CENTRE"], (0, y * T))
    out["IRON_POST"] = standing
    return out


# ── Things on a roof ───────────────────────────────────────────────────────

METAL = ramp("4b4b60", "595e70", "818e97", "a8b3b8", "c7cfcc")
STEEL = ramp("343043", "4b4b60", "595e70", "818e97")
PLANK = ramp("442725", "603429", "7f4c31", "965b38", "ae6b3f")
GLAZED = ramp("173a55", "18506f", "4f899d", "8abec9")


def graded(piece: Sprite) -> Image.Image:
    """A drawing in the Liberated Palette, brought to the colors the sheets have on a map."""
    table = dict(zip(load_palette(), load_master_palette(), strict=True))
    out = piece.im.copy()
    for y in range(out.height):
        for x in range(out.width):
            r, g, b, a = out.getpixel((x, y))
            if a == 255 and (r, g, b) in table:
                out.putpixel((x, y), (*table[(r, g, b)], a))
    return out


def rooftop(victorian: Image.Image) -> dict[str, Image.Image]:
    out = {}

    def done(name: str, piece: Sprite, x0: int, x1: int, foot: int) -> None:
        piece.outline()
        piece.shadow(x0, x1, foot, 3, 3)
        out[name] = graded(piece.finish())

    vent = Sprite(T, T)
    vent.rect(11, 14, 20, 26, METAL[2])
    vent.vl(12, 14, 26, METAL[4])
    vent.vl(19, 14, 26, METAL[0])
    vent.poly([(7, 13), (11, 6), (20, 6), (24, 13)], METAL[3])
    vent.hl(11, 20, 6, METAL[4])
    vent.rect(7, 13, 24, 14, METAL[1])
    done("ROOFTOP_VENT", vent, 10, 21, 27)

    pipe = Sprite(T, 2 * T)
    pipe.rect(13, 14, 19, 57, METAL[1])
    pipe.vl(14, 14, 57, METAL[3])
    pipe.vl(18, 14, 57, METAL[0])
    pipe.rect(11, 52, 21, 57, STEEL[1])
    pipe.rect(9, 8, 23, 12, METAL[2])
    pipe.hl(9, 23, 8, METAL[4])
    pipe.rect(12, 33, 20, 34, METAL[0])
    done("ROOFTOP_PIPE", pipe, 11, 21, 58)

    cooler = Sprite(2 * T, 2 * T)
    cooler.rect(6, 18, 56, 34, METAL[3])
    cooler.hl(6, 56, 18, METAL[4])
    cooler.rect(6, 35, 56, 56, METAL[2])
    cooler.hl(6, 56, 35, METAL[4])
    for x in (19, 43):
        cooler.ell(x - 9, 20, x + 9, 33, STEEL[0])
        cooler.ell(x - 7, 21, x + 7, 32, STEEL[1])
        cooler.line(x - 6, 23, x + 6, 30, METAL[1])
        cooler.line(x + 6, 23, x - 6, 30, METAL[1])
        cooler.rect(x - 2, 25, x + 2, 28, METAL[2])
    for y in range(39, 54, 3):
        cooler.hl(10, 36, y, METAL[0])
    cooler.rect(41, 39, 52, 53, METAL[1])
    cooler.vl(50, 44, 48, STEEL[0])
    done("ROOFTOP_COOLER", cooler, 6, 56, 57)

    hatch = Sprite(T, T)
    hatch.rect(5, 8, 25, 17, METAL[2])
    hatch.hl(5, 25, 8, METAL[4])
    hatch.rect(5, 18, 25, 25, STEEL[2])
    hatch.rect(8, 10, 22, 15, METAL[1])
    hatch.rect(13, 20, 17, 21, METAL[3])
    done("ROOFTOP_HATCH", hatch, 5, 25, 26)

    skylight = Sprite(2 * T, T)
    skylight.rect(5, 4, 57, 26, METAL[1])
    skylight.hl(5, 57, 4, METAL[3])
    for x in range(8, 52, 12):
        skylight.rect(x, 7, x + 10, 20, GLAZED[1])
        skylight.line(x + 2, 16, x + 8, 9, GLAZED[2])
        skylight.px(x + 8, 8, GLAZED[3])
    skylight.rect(5, 23, 57, 26, STEEL[1])
    done("ROOFTOP_SKYLIGHT", skylight, 5, 57, 27)

    tank = Sprite(2 * T, 4 * T)
    for x in (12, 30, 49):
        tank.rect(x, 86, x + 3, 121, STEEL[1])
        tank.vl(x + 1, 86, 121, STEEL[3])
    tank.line(14, 118, 50, 90, STEEL[0], 2)
    tank.line(14, 90, 50, 118, STEEL[0], 2)
    tank.rect(7, 82, 57, 86, PLANK[0])
    tank.hl(7, 57, 82, PLANK[2])
    shades = [2, 3, 4, 4, 3, 3, 2, 2, 1, 1]
    for i, shade in enumerate(shades):
        tank.rect(9 + i * 5 - 1, 30, 9 + i * 5 + 3, 81, PLANK[shade])
        tank.vl(9 + i * 5 + 3, 30, 81, PLANK[max(0, shade - 1)])
    for y in (38, 56, 74):
        tank.rect(8, y, 57, y + 1, STEEL[1])
        tank.hl(14, 26, y, STEEL[3])
    tank.poly([(5, 31), (32, 8), (59, 31)], PLANK[1])
    tank.poly([(5, 31), (32, 8), (30, 31)], PLANK[3])
    tank.poly([(12, 31), (32, 8), (22, 31)], PLANK[4])
    tank.hl(5, 59, 32, PLANK[0])
    done("ROOFTOP_WATER_TANK", tank, 10, 53, 122)

    # Whole brick chimneys off the Victorian sheet, foot down.
    for name, column in (("RED", 14), ("DARK", 6), ("CREAM", 4), ("SOOT", 12)):
        stack = tile(victorian, column, 68, 1, 3)
        stack = stack.crop(stack.getbbox())
        cell = blank(1, 3)
        shadow = ImageDraw.Draw(cell)
        x = (T - stack.width) // 2
        shadow.rectangle((x + 3, 3 * T - 4, min(T - 1, x + stack.width + 2), 3 * T - 1), fill=SHADOW)
        cell.alpha_composite(stack, (x, 3 * T - 3 - stack.height))
        out[f"ROOFTOP_CHIMNEY_{name}"] = cell
    return out


# ── Sheets ─────────────────────────────────────────────────────────────────

FRONT_COLUMNS = 24


def shelved(pieces: dict[str, Image.Image]) -> tuple[Image.Image, dict[str, dict]]:
    x = y = shelf = 0
    places = {}
    for name, image in sorted(pieces.items(), key=lambda p: ("_INNER" in p[0], -p[1].height, p[0])):
        w, h = image.width // T, image.height // T
        if x + w > FRONT_COLUMNS:
            x, y, shelf = 0, y + shelf, 0
        places[name] = {"x": x, "y": y, "w": w, "h": h}
        x += w
        shelf = max(shelf, h)
    sheet = blank(FRONT_COLUMNS, y + shelf)
    for name, place in places.items():
        sheet.paste(pieces[name], (place["x"] * T, place["y"] * T))
    return sheet, places


def corner_sheet(victorian: Image.Image, wall: tuple, edge: Image.Image, laid: list) -> Image.Image:
    """What flat blocks of one brick need for corners that are cut off or round: its walls, the edge
    of its roof, and what is `laid` on that."""
    left, middle, right, dark = wall

    def art(_row: str, end: str | None) -> Image.Image:
        if end == "west":
            return tile(victorian, *left)
        if end == "east":
            return tile(victorian, *right) if right else mirrored(tile(victorian, *left))
        return tile(victorian, *middle)

    places = {"middle": (1, 1), "north": (1, 0), "south": (1, 2), "west": (0, 1), "east": (2, 1)}
    return bent_walls.bent_sheet(
        bent_walls.bent_wall(art),
        bent_walls.bent_roof(lambda side: tile(edge, *places[side])),
        *(bent_walls.mask_roof(tile(deck, 0, 0)) for deck in laid),
        bent_walls.bent_ledge(ledge(DARK_STONE if dark else STONE)),
    )


def ledge(stone: dict) -> Image.Image:
    """A line of cut stone along the top of a wall, with its shade on what is below it."""
    out = blank(1, 1)
    draw = ImageDraw.Draw(out)
    for y, color in enumerate(("line", "light", "mid", "mid", "mid", "dark", "line")):
        draw.line((0, y, T, y), fill=stone[color])
    draw.rectangle((0, 7, T, bent_walls.LEDGE - 1), fill=(26, 21, 22, 90))
    return out


def main() -> None:
    victorian, brick_fronts = finished("lpct-victorian"), finished("brick-fronts")
    edges = {f"PARAPET_{name}": parapet(victorian, wall) for name, wall in WALLS.items()}
    laid = decks(finished("lpct-street"), finished("lpc-street-light"))
    pieces = {
        **shop_windows(victorian, brick_fronts),
        **edges,
        # They come last on the sheet, so that the rest stays where it is.
        **{f"{name}_INNER": inner_corners(edge) for name, edge in edges.items()},
        **laid,
        "BALCONY_DECK": deck_row(False),
        "BALCONY_DECK_FRONT": deck_row(True),
        "BALCONY_RAILING": railing(),
        "BALCONY_SIDES": rail_side(1, top=0),
        "BALCONY_SIDES_TOP": rail_side(1),
        "BALCONY_SHADE": balcony_shade(),
        **post(victorian),
        **fire_escape(),
        **iron_pieces(victorian),
        **rooftop(victorian),
    }
    fronts, places = shelved(pieces)
    for folder, name, sheet in (
        ("lpc-city-streets", "city-streets", streets()),
        ("lpc-city-fronts", "city-fronts", fronts),
    ):
        (REPO / "assets" / folder).mkdir(parents=True, exist_ok=True)
        sheet.save(REPO / "assets" / folder / f"{name}.png", optimize=True)
    for name, wall in WALLS.items():
        sheet = corner_sheet(victorian, wall, edges[f"PARAPET_{name}"], list(laid.values()))
        file = f"city-corners-{name.lower().replace('_', '-')}.png"
        sheet.save(REPO / "assets/lpc-city-fronts" / file, optimize=True)
    middles = [tile(victorian, *middle) for _, middle, _, _ in WALLS.values()]
    damage = broken_walls.broken_sheet([lambda _kind, wall=wall: wall for wall in middles])
    damage.save(REPO / "assets/lpc-city-fronts/city-damage.png", optimize=True)
    OUT_TS.with_name("broken-walls.generated.ts").write_text(broken_walls.table())
    rows = [
        f"  {name}: {{ " + ", ".join(f"{key}: {value}" for key, value in at.items()) + " },"
        for name, at in sorted(places.items())
    ]
    OUT_TS.write_text(
        "\n".join(
            [
                "// Generated by tools/build_city_art.py. Do not edit.",
                f"export const CITY_FRONT_SHEET = {{ columns: {FRONT_COLUMNS}, "
                f"rows: {fronts.height // T} }} as const;",
                "export const CITY_FRONT_PIECES = {",
                *rows,
                "} as const;",
            ]
        )
        + "\n"
    )


if __name__ == "__main__":
    main()
