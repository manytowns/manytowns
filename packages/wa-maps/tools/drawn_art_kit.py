#!/usr/bin/env python3
"""Drawing kit for the props the project draws itself (assets/generated/drawn).

The kit keeps a drawing inside the LPC style guides without the artist having
to remember them: colours come from ramps of the Liberated Palette, `shadow`
lays the guide's ground shadow, and `finish` gives the piece the guide's soft
outline. The rules, their sources and how to check a piece are written up in
docs/art.md; `check_drawn_art.py` is the checker.

A piece is a `Sprite` on a canvas of whole 32 pixel tiles. Draw the fills, call
`outline()`, then `shadow()`, then `finish()`, and save the PNG under the
prefab's name. `example_crate()` at the foot of this file is a worked piece.

Needs Pillow.
"""

from __future__ import annotations

import colorsys
import json
import random
from pathlib import Path

from PIL import Image, ImageDraw

TILE = 32
CLEAR = (0, 0, 0, 0)
PALETTE_PATH = Path(__file__).resolve().parent.parent / "palette" / "liberated-lut.json"


def rgba(text: str) -> tuple[int, int, int, int]:
    text = text.lstrip("#")
    return (int(text[0:2], 16), int(text[2:4], 16), int(text[4:6], 16), 255)


def ramp(*shades: str) -> list[tuple[int, int, int, int]]:
    return [rgba(shade) for shade in shades]


# The guide's ground shadow: one flat colour at one strength, never dithered.
SHADOW = (42, 23, 34, 120)
# The guide's see-through glass.
GLASS = (129, 142, 151, 120)
# The same two for a piece drawn straight in the game's graded master palette.
MASTER_SHADOW = (37, 28, 33, 120)
MASTER_GLASS = (107, 112, 116, 120)

# Outlines are a dark shade of the colour they enclose, never black.
OUTLINE_WARM = rgba("2a1722")
OUTLINE_COOL = rgba("1b192b")
OUTLINE_BLUE = rgba("172038")
OUTLINE_GREEN = rgba("19332d")
# Shades the kit treats as outline when it restyles a finished drawing.
OUTLINE_SHADES = {OUTLINE_WARM, OUTLINE_COOL, OUTLINE_BLUE, OUTLINE_GREEN, rgba("29253a")}
# Older names, kept so earlier drawing scripts still run.
OUT = OUTLINE_COOL
OUTW = OUTLINE_WARM
T = CLEAR

# Ramps run dark to light. Every shade is on the Liberated Palette.
IRON = ramp("1b192b", "29253a", "343043", "4b4b60", "595e70", "818e97", "a8b3b8", "c7cfcc")
STEEL = ramp("382b33", "5b4f55", "6f6464", "867e7f", "a8b3b8", "c7cfcc", "ebede9")
RUST = ramp("2e1f1c", "442725", "603429", "794117", "95381c", "a16018", "cf6f30")
WOOD = ramp("2e1f1c", "442725", "603429", "7f4c31", "965b38", "ae6b3f", "c07a4b", "d38b59")
TAN = ramp("40361d", "61482c", "75502d", "946b44", "a2794b", "ad844f", "bf9d5b", "eecc8c")
CANVAS = ramp("40361d", "61482c", "836332", "8b7949", "ad988e", "c4b59f", "d8d4c0", "e3e7d3")
OLIVE = ramp("19332d", "2b2511", "314829", "456238", "677831", "5f874d", "86b278")
RED = ramp("3e111a", "591515", "6a1d16", "99423c", "c7341b", "cd543d", "e95a4d", "ef747e")
BLUE = ramp("172038", "173a55", "18506f", "217087", "2a8598", "4f899d", "6ca3b3", "8abec9")
NAVY = ramp("101025", "172038", "253a5e", "3c5e8b", "4f8fba", "6bb3f5")
YEL = ramp("40361d", "836332", "af8a35", "d19428", "dbbd00", "f0e059", "fdf5cc")
FLAME = ramp("7b2008", "a42600", "bf4000", "e56010", "ff8a00", "f3c35f", "f0e059", "fdf5cc")
PLUM = ramp("2a1722", "5e2043", "792a53", "aa3a6a", "bd5169", "ef747e", "d9ada9")
VIOLET = ramp("1b192b", "4c3b64", "655789", "7c6ea6", "988fba", "a4b0dc")
GREEN = ramp("1c4525", "25562e", "30642f", "3b7330", "468232", "75a743", "a8ca58")
BLACK = ramp("0f1218", "1b192b", "29253a", "343043", "4b4b60")


def luminance(colour: tuple[int, ...]) -> float:
    return 0.299 * colour[0] + 0.587 * colour[1] + 0.114 * colour[2]


def load_palette() -> list[tuple[int, int, int]]:
    """The Liberated Palette: the `source` side of the game's retone table."""
    data = json.loads(PALETTE_PATH.read_text(encoding="utf-8"))
    return [tuple(colour) for colour in data["source"]]


def load_master_palette() -> list[tuple[int, int, int]]:
    """The game's graded palette: what the Liberated Palette is retoned to."""
    data = json.loads(PALETTE_PATH.read_text(encoding="utf-8"))
    return [tuple(colour) for colour in data["target"]]


_PALETTE: list[tuple[int, int, int]] | None = None


def palette() -> list[tuple[int, int, int]]:
    global _PALETTE
    if _PALETTE is None:
        _PALETTE = load_palette()
    return _PALETTE


def dark_outline_for(fill: tuple[int, ...]) -> tuple[int, int, int, int]:
    """The dark outline shade that belongs round a fill of this colour."""
    hue, saturation, value = colorsys.rgb_to_hsv(fill[0] / 255, fill[1] / 255, fill[2] / 255)
    if saturation < 0.2 or value < 0.2:
        return OUTLINE_WARM if fill[0] > fill[2] + 6 else OUTLINE_COOL
    if hue < 0.17 or hue >= 0.86:
        return OUTLINE_WARM
    if hue < 0.45:
        return OUTLINE_GREEN
    if hue < 0.72:
        return OUTLINE_BLUE if saturation > 0.45 else OUTLINE_COOL
    return OUTLINE_COOL


def lit_outline_for(fill: tuple[int, ...]) -> tuple[int, int, int, int] | None:
    """The lighter outline shade for an edge the light falls on, or None.

    It is the palette colour nearest to the fill at a little over half its
    strength: darker than the fill, lighter than the dark outline.
    """
    target = tuple(channel * 0.55 for channel in fill[:3])
    floor = luminance(dark_outline_for(fill)) + 14
    ceiling = luminance(fill) * 0.72
    best = None
    best_distance = 0.0
    for colour in palette():
        if not floor <= luminance(colour) <= ceiling:
            continue
        distance = sum((colour[i] - target[i]) ** 2 for i in range(3))
        if best is None or distance < best_distance:
            best, best_distance = colour, distance
    return None if best is None else (best[0], best[1], best[2], 255)


class Sprite:
    """One prop on a canvas of whole tiles."""

    def __init__(self, width: int, height: int):
        if width % TILE or height % TILE:
            raise ValueError("a piece is drawn on whole 32 pixel tiles")
        self.im = Image.new("RGBA", (width, height), CLEAR)
        self.d = ImageDraw.Draw(self.im)
        self.w, self.h = width, height

    # -- drawing ---------------------------------------------------------
    def px(self, x, y, colour):
        if 0 <= x < self.w and 0 <= y < self.h:
            self.im.putpixel((int(x), int(y)), colour)

    def get(self, x, y):
        if 0 <= x < self.w and 0 <= y < self.h:
            return self.im.getpixel((x, y))
        return CLEAR

    def rect(self, x0, y0, x1, y1, colour):
        self.d.rectangle([x0, y0, x1, y1], fill=colour)

    def hl(self, x0, x1, y, colour):
        self.d.line([x0, y, x1, y], fill=colour)

    def vl(self, x, y0, y1, colour):
        self.d.line([x, y0, x, y1], fill=colour)

    def line(self, x0, y0, x1, y1, colour, w=1):
        self.d.line([x0, y0, x1, y1], fill=colour, width=w)

    def poly(self, points, colour):
        self.d.polygon(points, fill=colour)

    def ell(self, x0, y0, x1, y1, colour, outline=None):
        self.d.ellipse([x0, y0, x1, y1], fill=colour, outline=outline)

    def rows(self, x, y, rows, shades):
        """Paint rows of characters; `shades` maps a character to a colour."""
        for j, row in enumerate(rows):
            for i, char in enumerate(row):
                if char not in ". ":
                    self.px(x + i, y + j, shades[char])

    def paste(self, other, x, y):
        image = other.im if isinstance(other, Sprite) else other
        self.im.alpha_composite(image, (x, y))

    def copy(self):
        twin = Sprite(self.w, self.h)
        twin.im = self.im.copy()
        twin.d = ImageDraw.Draw(twin.im)
        return twin

    def speckle(self, colours, count, seed, box=None, only=None):
        """Scatter single pixels of the given colours over painted pixels."""
        rng = random.Random(seed)
        x0, y0, x1, y1 = box or (0, 0, self.w - 1, self.h - 1)
        tries = 0
        while count > 0 and tries < 4000:
            tries += 1
            x, y = rng.randint(x0, x1), rng.randint(y0, y1)
            found = self.get(x, y)
            if found[3] == 255 and (only is None or found in only):
                self.px(x, y, rng.choice(colours))
                count -= 1

    # -- the guide's finish ------------------------------------------------
    def outline(self, colour=OUTLINE_WARM, diag=False):
        """One pixel of outline round everything drawn so far.

        The colour given is only a first coat: `finish` repaints each outline
        pixel in the dark shade of the fill beside it.
        """
        alpha = self.im.getchannel("A").load()
        around = [(1, 0), (-1, 0), (0, 1), (0, -1)]
        if diag:
            around += [(1, 1), (-1, 1), (1, -1), (-1, -1)]
        marks = []
        for y in range(self.h):
            for x in range(self.w):
                if alpha[x, y] != 0:
                    continue
                for dx, dy in around:
                    xx, yy = x + dx, y + dy
                    if 0 <= xx < self.w and 0 <= yy < self.h and alpha[xx, yy] == 255:
                        marks.append((x, y))
                        break
        for mark in marks:
            self.im.putpixel(mark, colour)

    def shadow(self, x0, x1, y, depth=3, right=3):
        """The ground shadow: under the piece and to its right, flat, behind the art.

        x0..x1 is the piece's footing on row y; each row below steps in by one.
        """
        layer = Image.new("RGBA", (self.w, self.h), CLEAR)
        pixels = layer.load()
        for j in range(depth):
            for x in range(x0 + j, x1 + right - j + 1):
                if 0 <= x < self.w and 0 <= y + j < self.h:
                    pixels[x, y + j] = SHADOW
        layer.alpha_composite(self.im)
        self.im = layer
        self.d = ImageDraw.Draw(self.im)

    def finish(self):
        """Give the drawing the guide's shadow and soft outline. Call it last."""
        self.im = restyle(self.im)
        self.d = ImageDraw.Draw(self.im)
        return self


# Older name, kept so earlier drawing scripts still run.
Sp = Sprite


def flatten_shadow(image: Image.Image, shadow=SHADOW, dithered=()) -> Image.Image:
    """Make a drawing's ground shadow the guide's: one flat colour, one strength.

    Every see-through pixel of the shadow's colour takes the guide's strength,
    and the one pixel gaps of a dither are filled. `dithered` names opaque
    shades that an older drawing used for a checkerboard shadow: their loose
    pixels become shadow too.
    """
    out = image.convert("RGBA").copy()
    px = out.load()
    width, height = out.size
    loose = set(dithered)

    def at(x, y):
        return px[x, y] if 0 <= x < width and 0 <= y < height else CLEAR

    def is_shadow(pixel):
        return 0 < pixel[3] < 255 and pixel[:3] == shadow[:3]

    def clear_sides(x, y):
        return sum(1 for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)) if at(x + dx, y + dy)[3] == 0)

    if loose:
        # a checker pixel has clear pixels on at least three sides; then take the
        # ones that touch the field corner to corner, which sit against the art
        field = {
            (x, y)
            for y in range(height)
            for x in range(width)
            if px[x, y][3] == 255 and px[x, y][:3] in loose and clear_sides(x, y) >= 3
        }
        grew = True
        while grew:
            grew = False
            for y in range(height):
                for x in range(width):
                    if (x, y) in field or px[x, y][3] != 255 or px[x, y][:3] not in loose:
                        continue
                    corners = ((1, 1), (-1, 1), (1, -1), (-1, -1))
                    touches = any((x + dx, y + dy) in field for dx, dy in corners)
                    if touches and clear_sides(x, y) >= 2:
                        field.add((x, y))
                        grew = True
        for spot in field:
            px[spot] = shadow
    for y in range(height):
        for x in range(width):
            if is_shadow(px[x, y]):
                px[x, y] = shadow
    gaps = []
    for y in range(height):
        for x in range(width):
            if px[x, y][3] != 0:
                continue
            left, right = is_shadow(at(x - 1, y)), is_shadow(at(x + 1, y))
            above, below = is_shadow(at(x, y - 1)), is_shadow(at(x, y + 1))
            if (left and right) or (above and below and (left or right)):
                gaps.append((x, y))
    for spot in gaps:
        px[spot] = shadow
    return out


def soften_outline(image: Image.Image) -> Image.Image:
    """Give a drawing the guide's soft outline.

    Each outline pixel on the outside of the piece is repainted in the dark
    shade of the fill it encloses, and a run along the top of a light surface
    takes that fill's lighter outline shade, where the light falls.
    """
    out = image.convert("RGBA").copy()
    src = out.copy().load()
    dst = out.load()
    width, height = out.size

    def at(x, y):
        return src[x, y] if 0 <= x < width and 0 <= y < height else CLEAR

    def fill_beside(x, y):
        """The fill an outline pixel encloses: nearest painted neighbours first."""
        for ring in (((0, 1), (0, -1), (1, 0), (-1, 0)), ((1, 1), (-1, 1), (1, -1), (-1, -1))):
            found = [at(x + dx, y + dy) for dx, dy in ring]
            found = [c for c in found if c[3] == 255 and c not in OUTLINE_SHADES]
            if found:
                return max(found, key=luminance)
        return None

    lit: dict[tuple[int, int], tuple[int, int, int, int]] = {}
    for y in range(height):
        for x in range(width):
            pixel = src[x, y]
            if pixel[3] != 255 or pixel not in OUTLINE_SHADES:
                continue
            sides = ((0, -1), (-1, 0), (1, 0), (0, 1))
            if not any(at(x + dx, y + dy)[3] != 255 for dx, dy in sides):
                continue
            fill = fill_beside(x, y)
            if fill is None:
                continue
            dst[x, y] = dark_outline_for(fill)
            below = at(x, y + 1)
            top_edge = at(x, y - 1)[3] == 0 and below[3] == 255 and below not in OUTLINE_SHADES
            if top_edge and luminance(below) >= 96:
                shade = lit_outline_for(below)
                if shade is not None:
                    lit[(x, y)] = shade
    # only a run of four or more reads as a lit edge; shorter ones stay dark
    for (x, y), shade in lit.items():
        left = x
        while (left - 1, y) in lit:
            left -= 1
        right = x
        while (right + 1, y) in lit:
            right += 1
        if right - left + 1 >= 4:
            dst[x, y] = shade
    return out


def restyle(image: Image.Image) -> Image.Image:
    """Bring a finished drawing's shadow and outline to the guide."""
    return soften_outline(flatten_shadow(image))


def contact_sheet(items, scale=6, ground=(118, 140, 84), pad=12, width=1900):
    """Lay named pieces out on grass colour for looking at: items = [(name, Sprite)]."""
    from PIL import ImageFont

    images = [(name, piece.im if isinstance(piece, Sprite) else piece) for name, piece in items]
    font = ImageFont.load_default()
    x = y = pad
    row_height = 0
    places = []
    for name, image in images:
        w, h = image.size[0] * scale, image.size[1] * scale
        if x + w + pad > width:
            x = pad
            y += row_height + pad + 18
            row_height = 0
        places.append((name, image, x, y))
        x += w + pad
        row_height = max(row_height, h)
    sheet = Image.new("RGB", (width, y + row_height + pad + 18), ground)
    draw = ImageDraw.Draw(sheet)
    for name, image, x, y in places:
        big = image.resize((image.size[0] * scale, image.size[1] * scale), Image.NEAREST)
        sheet.paste(big, (x, y), big)
        draw.text((x, y + big.size[1] + 2), name, fill=(20, 20, 20), font=font)
    return sheet


# Older name, kept so earlier drawing scripts still run.
sheet = contact_sheet


def example_crate() -> Sprite:
    """A worked piece: a plank crate one tile wide, seen the way the guide asks.

    The top face is as deep on screen as the box is deep on the ground (24 px
    to 3 ft, the same as its height), it is lighter than the front face, the
    light comes from above and a little left, and the shadow falls right.
    """
    s = Sprite(32, 32)
    # top face, rows 4..15: the lightest planks
    s.rect(4, 4, 27, 15, WOOD[6])
    for x in (9, 15, 21):
        s.vl(x, 5, 14, WOOD[4])
    s.hl(4, 27, 4, WOOD[7])
    s.vl(4, 4, 15, WOOD[7])
    # front face, rows 16..28: two shades darker, darkest at the foot
    s.rect(4, 16, 27, 28, WOOD[4])
    s.hl(4, 27, 16, WOOD[2])
    s.hl(4, 27, 22, WOOD[3])
    s.hl(4, 27, 28, WOOD[2])
    for x in (9, 15, 21):
        s.vl(x, 17, 27, WOOD[3])
    s.vl(27, 17, 28, WOOD[3])
    s.outline()
    s.shadow(4, 27, 30, depth=2, right=3)
    return s.finish()
