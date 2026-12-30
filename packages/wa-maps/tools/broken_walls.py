#!/usr/bin/env python3
"""Pieces for flat blocks that are damaged: corners that have come down, holes in the roof, cracks.

What is left of a wall is the same wall with a torn edge, and the rubble before it is in its colors,
so every wall has a few pieces of its own (`broken_wall`). What is seen inside a building, holes and
cracks go with any wall and any roof, so there is one set of them (`broken_any`). One table says
where each piece is: packs/broken-walls.generated.ts, written by build_city_art.py.
"""

import random
from collections.abc import Callable

from PIL import Image, ImageDraw

T = 32
COLUMNS = 24
INK = (23, 23, 34, 255)
# The insides of a building, from the darkest up.
DARK = [(23, 21, 31, 255), (35, 32, 43, 255), (50, 46, 58, 255), (72, 66, 74, 255)]
# A floor or a roof where it is torn off.
SLAB = [(87, 82, 82, 255), (118, 112, 110, 255), (150, 143, 138, 255)]
WOOD = [(58, 42, 38, 255), (92, 66, 52, 255), (124, 92, 68, 255)]
SIDES = ("west", "east")
KINDS = "fmt"
# How high a row of bricks is: walls tear along those.
COURSE = 8
# How thick a wall is, which shows where its top is torn off.
THICK = 5

Art = Callable[[str], Image.Image]
Color = tuple[int, int, int, int]


def clear(w: int = 1, h: int = 1) -> Image.Image:
    return Image.new("RGBA", (w * T, h * T))


def colors_of(picture: Image.Image) -> list[Color]:
    """Four colors of a wall, from dark to light, without its outlines."""
    pixels = [p for p in zip(*[iter(picture.convert("RGBA").tobytes())] * 4) if p[3] == 255]
    pixels.sort(key=lambda p: p[0] * 3 + p[1] * 6 + p[2])
    return [pixels[int(at * (len(pixels) - 1))] for at in (0.12, 0.4, 0.7, 0.95)]


def lighter(color: Color, by: float) -> Color:
    r, g, b, a = color
    return (*(round(v + (225 - v) * by) for v in (r, g, b)), a)


def darker(color: Color, by: float) -> Color:
    r, g, b, a = color
    return (*(round(v * (1 - by)) for v in (r, g, b)), a)


# ── What is left of a wall ─────────────────────────────────────────────────

# Where its torn edge is on the way down, from the side that still stands: at the top of the tile,
# and at its foot. They meet one below the other.
EDGES = {"top": (3, 15), "middle": (15, 15), "base": (15, 32), "slope": (3, 32)}


def torn(edge: str, seed: str) -> list[int]:
    """How far the wall reaches in each row of a tile, from the side that still stands."""
    rng = random.Random(seed)
    first, last = EDGES[edge]
    rows = T // COURSE
    out = []
    for course in range(rows):
        at = first + (last - first) * (course + 0.5) / rows
        if edge == "middle":
            at += rng.choice((-5, -2, 2, 5))
        else:
            at += rng.choice((-2, 0, 2))
        for y in range(COURSE):
            nick = rng.choice((0, 0, 0, 0, 1)) if y in (0, COURSE - 1) else 0
            out.append(max(1, min(T, round(at) - nick)))
    return out


def stub(seed: str) -> list[int]:
    """How high what is left at the foot of a wall is, in each column of a tile."""
    rng = random.Random(seed)
    out: list[int] = []
    while len(out) < T:
        out += [rng.choice((4, 6, 9, 12))] * rng.choice((5, 6, 8, 9))
    return out[:T]


def left_of(
    wall: Image.Image, mask: Image.Image, colors: list[Color], is_foot: bool
) -> Image.Image:
    """A wall where the mask is, with the thickness of it to be seen on top and a line round it.
    `is_foot`: all of the tile below is wall."""
    out = clear()
    inside = mask.load()
    pixels, source = out.load(), wall.load()

    def on(x: int, y: int) -> bool:
        if y >= T:
            if is_foot:
                return True
            y = T - 1
        return inside[max(0, min(T - 1, x)), max(0, y)] > 0

    cap = [lighter(colors[3], 0.25), colors[3], colors[2]]
    for x in range(T):
        for y in range(T):
            if on(x, y):
                pixels[x, y] = source[x, y]
                continue
            below = next((d for d in range(1, THICK + 2) if on(x, y + d)), None)
            if below == THICK + 1:
                pixels[x, y] = INK
            elif below is not None:
                pixels[x, y] = cap[0 if below >= THICK - 1 else 1]
    for x in range(T):
        for y in range(T):
            if pixels[x, y][3]:
                continue
            if any(0 <= x + d < T and pixels[x + d, y][3] and pixels[x + d, y] != INK for d in (-1, 1)):
                pixels[x, y] = INK
    # The front begins with a dark line under its top.
    for x in range(T):
        for y in range(1, T):
            if on(x, y) and not on(x, y - 1):
                pixels[x, y] = darker(source[x, y], 0.35)
    return out


def wall_piece(wall: Image.Image, name: str, side: str, seed: str) -> Image.Image:
    """`side` is the one that has come down."""
    mask = Image.new("L", (T, T))
    draw = ImageDraw.Draw(mask)
    if name == "stub":
        for x, high in enumerate(stub(seed)):
            draw.line((x, T - high, x, T - 1), fill=255)
    else:
        for y, reach in enumerate(torn(name, seed)):
            draw.line((0, y, reach - 1, y), fill=255)
        if side == "west":
            mask = mask.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    return left_of(wall, mask, colors_of(wall), name not in ("top", "middle"))


def wall_end(wall: Image.Image, side: str, seed: str) -> Image.Image:
    """The end of the wall that runs back from the front, where it is torn off, on this side."""
    rng = random.Random(seed)
    colors = colors_of(wall)
    out = clear()
    draw = ImageDraw.Draw(out)
    for y in range(0, T, COURSE):
        deep = rng.choice((5, 7, 9))
        tone = rng.choice((1, 1, 2))
        draw.rectangle((0, y, deep, y + COURSE - 1), fill=darker(colors[tone], 0.15))
        draw.line((0, y + COURSE - 1, deep, y + COURSE - 1), fill=colors[0])
        draw.line((0, y, deep, y), fill=colors[2])
        draw.line((deep, y, deep, y + COURSE - 1), fill=INK)
    draw.line((0, 0, 0, T), fill=INK)
    return out if side == "west" else out.transpose(Image.Transpose.FLIP_LEFT_RIGHT)


# ── Rubble ─────────────────────────────────────────────────────────────────


def chunk(draw: ImageDraw.ImageDraw, x: int, y: int, w: int, h: int, colors: list[Color]) -> None:
    """A broken bit of wall that lies on the ground: its top is light, its front dark."""
    front = max(1, (h - 1) // 3)
    draw.rectangle((x + 1, y, x + w - 2, y + h - 1), fill=INK)
    draw.rectangle((x, y + 1, x + w - 1, y + h - 2), fill=INK)
    draw.rectangle((x + 1, y + 1, x + w - 2, y + h - front - 2), fill=colors[2])
    draw.line((x + 1, y + 1, x + w - 3, y + 1), fill=colors[3])
    draw.rectangle((x + 1, y + h - front - 1, x + w - 2, y + h - 2), fill=colors[1])
    if w > 8:
        # A corner of it is gone.
        draw.rectangle((x + w - 3, y, x + w - 1, y + 2), fill=INK)
        draw.point((x + w - 1, y), fill=colors[0])
        draw.line((x + 3, y + 3, x + 5, y + 3), fill=colors[1])


SIZES = ((16, 10), (13, 9), (12, 7), (9, 7), (9, 6), (7, 6), (6, 5), (5, 5), (5, 4), (4, 4), (6, 4))


# Rubble repeats after so many tiles each way.
HEAP = 4


def heap(wall: Image.Image, side: str | None = None) -> Image.Image:
    """Rubble in the colors of a wall, HEAP tiles each way. It goes on where it repeats, but for a
    `side` it thins out on."""
    rng = random.Random("heap")
    wall_colors = colors_of(wall)
    # The insides are grayer than the face of a wall.
    slab_colors = [DARK[1], *SLAB]
    size = HEAP * T
    out = clear(HEAP, HEAP)
    draw = ImageDraw.Draw(out)
    dust = [darker(wall_colors[1], 0.45), darker(wall_colors[1], 0.58), darker(wall_colors[2], 0.5)]
    grains = [rng.choice((0, 0, 0, 0, 1, 2)) for _ in range(size * size)]
    # How much of the outer tile is bare in each row.
    bare, at = [], 6.0
    for _ in range(size):
        at = max(3, min(13, at + rng.choice((-1.5, 0, 1.5))))
        bare.append(round(at) if side else 0)
    for y in range(size):
        first = bare[y] if side == "west" else 0
        last = size - (bare[y] if side == "east" else 0)
        for x in range(first, last):
            draw.point((x, y), fill=dust[grains[y * size + x]])
    bits: list[tuple[int, int, int, int, list[Color] | None]] = []
    for number in range(20 * HEAP * HEAP):
        w, h = SIZES[number % len(SIZES)]
        colors = slab_colors if rng.random() < 0.22 else wall_colors
        bits.append((rng.randrange(size), rng.randrange(size), w, h, colors))
    for _ in range(HEAP * 2):
        bits.append((rng.randrange(size), rng.randrange(size), rng.randrange(14, 28), 6, None))
    for x, y, w, h, colors in sorted(bits, key=lambda bit: bit[1] + bit[3]):
        for dx in (-size, 0):
            for dy in (-size, 0):
                x0, y0 = x + dx, y + dy
                if x0 + w <= 0 or y0 + h <= 0:
                    continue
                if side == "west" and x0 < 3 or side == "east" and x0 + w > size - 3:
                    continue
                if colors:
                    chunk(draw, x0, y0, w, h, colors)
                else:
                    beam(draw, x0, y0, w)
    return out


def beam(draw: ImageDraw.ImageDraw, x: int, y: int, long: int) -> None:
    draw.rectangle((x, y, x + long - 1, y + 5), fill=INK)
    draw.rectangle((x + 1, y + 1, x + long - 2, y + 4), fill=WOOD[1])
    draw.line((x + 1, y + 1, x + long - 2, y + 1), fill=WOOD[2])
    draw.line((x + 1, y + 4, x + long - 2, y + 4), fill=WOOD[0])


def wall_names() -> list[tuple[str, str]]:
    """Every piece of one wall, by the names packs/broken-walls.ts has for them."""
    names = []
    for side in SIDES:
        for kind in KINDS:
            for edge in EDGES:
                for turn in range(2):
                    names.append((f"{edge} {kind} {side} {turn}", side))
            names.append((f"end {kind} {side} 0", side))
    names += [(f"stub {kind} {turn}", "east") for kind in KINDS for turn in range(3)]
    along = range(HEAP)
    names += [(f"rubble all {x} {y}", "east") for y in along for x in along]
    # Only the outer tile of each row thins out.
    names += [(f"rubble {side} {y}", side) for side in SIDES for y in along]
    return names


def broken_wall(art: Art) -> list[Image.Image]:
    """All pieces of one wall. `art` gives a tile from its middle: of its foot "f", its top "t" or
    between, "m"."""
    out = []
    heaps = {side: heap(art("m"), side) for side in (None, *SIDES)}
    outer = {"west": 0, "east": HEAP - 1}
    for name, side in wall_names():
        what, kind, *at = name.split(" ")
        if what == "rubble":
            x, y = (outer[side], int(at[0])) if kind in SIDES else map(int, at)
            whole = heaps[side if kind in SIDES else None]
            out.append(whole.crop((x * T, y * T, x * T + T, y * T + T)))
        elif what == "end":
            out.append(wall_end(art(kind), side, name))
        else:
            # The same edge in every row, or they wouldn't meet.
            out.append(wall_piece(art(kind), what, side, name))
    return out


# ── For any wall and any roof ──────────────────────────────────────────────


# How much of the front of a slab is seen, and how far a roof is torn back at most.
SLAB_FRONT = 8
TURNS = 4


def torn_slab(name: str, turn: int, deepest: int) -> list[int]:
    """How far back a floor is torn off in each column of a tile."""
    rng = random.Random(f"slab {name} {turn}")
    out: list[int] = []
    at = deepest // 2
    while len(out) < T:
        at = max(0, min(deepest, at + rng.choice((-4, -3, 2, 3, 4))))
        out += [at] * rng.choice((3, 4, 5, 7))
    return out[:T]


def slab(out: Image.Image, foot: int, name: str, turn: int, deepest: int) -> None:
    """The torn edge of a floor that is as thick as SLAB_FRONT, with the irons in it. Its front would
    be over `foot` if none of it were torn off."""
    rng = random.Random(f"irons {name} {turn}")
    draw = ImageDraw.Draw(out)
    for x, back in enumerate(torn_slab(name, turn, deepest)):
        top = foot - back
        draw.point((x, top - 1), fill=INK)
        draw.line((x, top, x, top + SLAB_FRONT - 1), fill=SLAB[1])
        draw.line((x, top, x, top + 1), fill=SLAB[2])
        draw.line((x, top + SLAB_FRONT - 2, x, top + SLAB_FRONT - 1), fill=SLAB[0])
        # What is under it is in its shade.
        draw.line((x, top + SLAB_FRONT, x, foot + 15), fill=DARK[0])
        draw.line((x, foot + 16, x, foot + 19), fill=DARK[1])
    for _ in range(3):
        x = rng.randrange(3, T - 4)
        top = foot - torn_slab(name, turn, deepest)[x] + SLAB_FRONT
        draw.line((x, top, x + rng.choice((-2, 0, 2)), top + rng.randrange(3, 8)), fill=SLAB[0])


def room(name: str, turn: int) -> Image.Image:
    """The wall at the back of a room. One in four has a post before it."""
    rng = random.Random(f"room {name} {turn}")
    out = Image.new("RGBA", (T, T), DARK[2])
    draw = ImageDraw.Draw(out)
    for _ in range(12):
        x, y = rng.randrange(T), rng.randrange(T)
        draw.line((x, y, x, y + rng.randrange(1, 5)), fill=lighter(DARK[2], 0.05))
    if name == "foot":
        draw.rectangle((0, T - 10, T, T), fill=DARK[1])
        draw.line((0, T - 11, T, T - 11), fill=DARK[0])
    if turn == TURNS - 1:
        draw.rectangle((13, 0, 19, T), fill=DARK[3])
        draw.line((13, 0, 13, T), fill=lighter(DARK[3], 0.15))
        draw.line((18, 0, 19, T), fill=DARK[1])
        draw.line((12, 0, 12, T), fill=DARK[0])
        draw.line((20, 0, 20, T), fill=DARK[0])
    return out


def inside(name: str, turn: int) -> Image.Image:
    """What is seen of the rooms behind a wall that has come down: their "top" under the roof, the
    "middle", a "floor" between two, and the "foot"."""
    out = room(name, turn)
    if name == "top":
        slab(out, 0, "roof", turn, 11)
    elif name == "floor":
        slab(out, 8, "floor", turn, 6)
    return out


def bite(name: str, turn: int) -> Image.Image:
    """Where the edge of a roof that still stands is torn: on its "south", "west" or "east" side."""
    if name == "south":
        both = clear(1, 2)
        slab(both, T, "roof", turn, 11)
        return both.crop((0, 0, T, T))
    rng = random.Random(f"bite {name} {turn}")
    out = clear()
    draw = ImageDraw.Draw(out)
    at, deep = 0, 4
    while at < T:
        run = min(rng.choice((4, 5, 7)), T - at)
        deep = max(1, min(8, deep + rng.choice((-3, -2, 2, 3))))
        draw.rectangle((0, at, deep, at + run - 1), fill=DARK[0])
        draw.line((deep + 1, at, deep + 1, at + run - 1), fill=INK)
        draw.line((deep + 2, at, deep + 2, at + run - 1), fill=SLAB[2])
        # The front of the slab, where it goes on under a step.
        draw.rectangle((0, at, deep, at + 1), fill=INK)
        at += run
    return out if name != "east" else out.transpose(Image.Transpose.FLIP_LEFT_RIGHT)


# Holes in a roof, in tiles.
HOLES = ((2, 1), (2, 2), (3, 2), (4, 3))


def hole(w: int, h: int, turn: int) -> Image.Image:
    rng = random.Random(f"hole {w} {h} {turn}")
    W, H = w * T, h * T
    # A blob: rows of a few pixels that swell to the middle.
    step = 4
    rows = []
    left, right = [], []
    wander = [0.0, 0.0]
    for y in range(3, H - 3, step):
        half = (1 - abs((y + step / 2) / H * 2 - 1) ** 2.6) * (W / 2 - 4)
        for i in (0, 1):
            wander[i] = max(-6, min(6, wander[i] + rng.choice((-4, -2, 2, 4))))
        x0 = max(3, round(W / 2 - half + wander[0]))
        x1 = min(W - 4, round(W / 2 + half + wander[1]))
        if x1 - x0 > 10:
            rows.append((y, x0, x1))
    mask = Image.new("L", (W, H))
    draw = ImageDraw.Draw(mask)
    for y, x0, x1 in rows:
        draw.rectangle((x0, y, x1, y + step - 1), fill=255)
    inside_ = mask.load()

    def on(x: int, y: int) -> bool:
        return 0 <= x < W and 0 <= y < H and inside_[x, y] > 0

    out = clear(w, h)
    pixels = out.load()
    for x in range(W):
        for y in range(H):
            if on(x, y):
                far = next((d for d in range(1, 16) if not on(x, y - d)), 16)
                if far <= 1:
                    color = SLAB[2]
                elif far <= 5:
                    color = SLAB[1]
                elif far == 6:
                    color = SLAB[0]
                elif far < 14:
                    color = DARK[0]
                else:
                    color = DARK[1]
                pixels[x, y] = color
            elif any(on(x + dx, y + dy) for dx, dy in ((0, 1), (0, -1), (1, 0), (-1, 0))):
                pixels[x, y] = INK
    # The floor below, with what fell on it, and the beams that still hold.
    under = clear(w, h)
    draw = ImageDraw.Draw(under)
    for _ in range(w * h * 5):
        bw, bh = rng.choice(((7, 5), (5, 4), (9, 6), (4, 3)))
        bx, by = rng.randrange(0, W), rng.randrange(round(H * 0.45), H)
        draw.rectangle((bx, by, bx + bw, by + bh), fill=DARK[0])
        draw.rectangle((bx, by, bx + bw - 1, by + bh - 2), fill=DARK[3])
        draw.line((bx, by, bx + bw - 1, by), fill=SLAB[0])
    for i in range(w - 1 if w > 2 else 1):
        bx = round((i + 1) * W / (w if w > 2 else 2) + rng.choice((-6, -3, 3, 6)))
        ends = H if rng.random() < 0.5 else round(H * rng.uniform(0.45, 0.7))
        draw.rectangle((bx, 0, bx + 4, ends), fill=WOOD[1])
        draw.line((bx, 0, bx, ends), fill=WOOD[2])
        draw.line((bx + 4, 0, bx + 4, ends), fill=WOOD[0])
        draw.line((bx - 1, 0, bx - 1, ends), fill=INK)
        draw.line((bx + 5, 0, bx + 5, ends), fill=INK)
        draw.line((bx, ends + 1, bx + 4, ends + 1), fill=INK)
    below = under.load()
    for x in range(W):
        for y in range(H):
            if on(x, y) and below[x, y][3] and not on(x, y - 6) is False:
                pixels[x, y] = below[x, y]
    return out


def crack(turn: int) -> Image.Image:
    """A crack in a wall, or a bit of its face that has come off."""
    rng = random.Random(f"crack {turn}")
    out = clear()
    draw = ImageDraw.Draw(out)
    x, y = rng.randrange(8, 24), rng.randrange(0, 5)
    line = (23, 23, 34, 235)
    while y < T - 3:
        nx = max(3, min(T - 4, x + rng.choice((-5, -3, 3, 5))))
        ny = y + rng.choice((3, 4, 5))
        draw.line((x + 1, y, nx + 1, ny), fill=(235, 225, 210, 90))
        draw.line((x, y, nx, ny), fill=line)
        if rng.random() < 0.4:
            draw.line((nx, ny, nx + rng.choice((-6, 6)), ny + 3), fill=(23, 23, 34, 190))
        x, y = nx, ny
        if y > 18 and rng.random() < 0.3:
            break
    return out


CRACKS = 6


def any_names() -> list[tuple[str, Image.Image]]:
    out = [(f"inside {name} {turn}", inside(name, turn)) for name in ("top", "middle", "floor", "foot") for turn in range(TURNS)]
    out += [(f"bite {name} {turn}", bite(name, turn)) for name in ("south", *SIDES) for turn in range(TURNS)]
    out += [(f"crack {turn}", crack(turn)) for turn in range(CRACKS)]
    for w, h in HOLES:
        for turn in range(2):
            picture = hole(w, h, turn)
            for y in range(h):
                for x in range(w):
                    at = (x * T, y * T, x * T + T, y * T + T)
                    out.append((f"hole {w} {h} {turn} {x} {y}", picture.crop(at)))
    return out


def shelved(pieces: list[Image.Image]) -> Image.Image:
    sheet = clear(COLUMNS, -(-len(pieces) // COLUMNS))
    for number, piece in enumerate(pieces):
        sheet.paste(piece, (number % COLUMNS * T, number // COLUMNS * T))
    return sheet


def broken_sheet(walls: list[Art]) -> Image.Image:
    """The pieces of these walls, one below the other, and those for any wall under them."""
    parts = [shelved(broken_wall(art)) for art in walls]
    parts.append(shelved([picture for _, picture in any_names()]))
    sheet = clear(COLUMNS, sum(part.height for part in parts) // T)
    row = 0
    for part in parts:
        sheet.paste(part, (0, row))
        row += part.height
    return sheet


def own_sheet(art: Art) -> Image.Image:
    """The pieces of one wall that a game brings."""
    return shelved(broken_wall(art))


def table() -> str:
    """packs/broken-walls.generated.ts"""
    walls = [name for name, _ in wall_names()]
    others = [name for name, _ in any_names()]

    def rows(names: list[str]) -> list[str]:
        return [f'  "{name}": {number},' for number, name in enumerate(names)]

    lines = [
        "// Generated by tools/build_city_art.py. Do not edit.",
        f"export const BROKEN_COLUMNS = {COLUMNS};",
        f"export const BROKEN_WALL_ROWS = {-(-len(walls) // COLUMNS)};",
        f"export const BROKEN_ANY_ROWS = {-(-len(others) // COLUMNS)};",
        f"export const HEAP = {HEAP};",
        f"export const TURNS = {TURNS};",
        f"export const CRACKS = {CRACKS};",
        "/** The sizes of holes in a roof, in tiles. */",
        "export const HOLES: readonly (readonly [number, number])[] = [",
        *(f"  [{w}, {h}]," for w, h in HOLES),
        "];",
        "/** The pieces each wall has of its own, by their places on its part of the sheet. */",
        "export const BROKEN_WALL_PIECES: Readonly<Record<string, number>> = {",
        *rows(walls),
        "};",
        "/** The pieces that go with any wall and any roof. */",
        "export const BROKEN_ANY_PIECES: Readonly<Record<string, number>> = {",
        *rows(others),
        "};",
    ]
    return "\n".join(lines) + "\n"
