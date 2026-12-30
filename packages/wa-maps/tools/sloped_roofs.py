#!/usr/bin/env python3
"""Pieces for the sloped roofs of blocks, which join by themselves where a building turns a corner.

A roof rises one tile for every tile it is away from the nearest wall. Seen from the south, a face
that looks south is then twice as high as it is deep, one that looks north is not seen at all, and
those that look west or east keep their width: a hipped roof fills just the tiles a flat one would.

`python3 sloped_roofs.py` tries thousands of buildings, collects every tile their roofs show and
writes two files. sloped-roofs.png beside this one is the pattern of a sheet: for each pixel what is
there and which pixel of that, so any roof can be drawn on it (`sloped_roof`). And
packs/sloped-roofs.generated.ts says which piece goes where: packs/sloped-roofs.ts looks at a few
places in and round a tile and finds the piece by what is there.
"""

import random
from collections import Counter
from collections.abc import Callable, Iterator
from functools import cache
from multiprocessing import Pool
from pathlib import Path

from PIL import Image

T = 32
COLUMNS = 24
ROWS = 21
HERE = Path(__file__).resolve().parent
PATTERN = HERE / "sloped-roofs.png"
OUT_TS = HERE.parent / "packs/sloped-roofs.generated.ts"

# What is seen at a place: nothing, a face that looks south, west or east, or the wall under one.
NOTHING, SOUTH, WEST, EAST, WALL = range(5)
SIDES = {"south": (0, 1), "north": (0, -1), "west": (-1, 0), "east": (1, 0)}
# How far past a tile its look depends on what is there, and every how many pixels that is looked at.
LEFT, RIGHT, UP, DOWN = -4, T + 4, -12, T + 4
STEP, FIRST_X, FIRST_Y = 4, 2, 1
# How far the eaves hang down over the wall.
LIP = 10

# What a pixel of the pattern is of: the first four are pictures of a tile, the others plain colors.
KINDS = ("none", "south", "west", "east", "ridge", "lip", "light", "mid", "dark", "black", "shadow")
Pixel = tuple[int, int, int]
Tile = tuple[int, int]
End = tuple[int, str, int, int]


# ── Which tiles there are ───────────────────────────────────────────────────


def ends(cells: set[Tile]) -> list[End]:
    """The ends of its wings, where the roof can be left open with a gable: how wide, on which side,
    and the first tile. An end lies between two outer corners, and its face would close to a point.
    Of two that share a corner the narrower one is taken. sloped-roofs.ts finds the same."""
    found: list[End] = []
    for side, (dx, dy) in SIDES.items():
        ax, ay = (0, 1) if dx else (1, 0)
        for x, y in cells:
            if (x + dx, y + dy) in cells or (x - ax, y - ay) in cells:
                continue
            wide = 0
            while (x + ax * wide, y + ay * wide) in cells:
                if (x + ax * wide + dx, y + ay * wide + dy) in cells:
                    break
                wide += 1
            after = (x + ax * wide, y + ay * wide)
            corners = [(x - ax + dx, y - ay + dy), (after[0] + dx, after[1] + dy)]
            if after in cells or any(corner in cells for corner in corners):
                continue
            behind = (
                (x + ax * i - dx * k, y + ay * i - dy * k)
                for i in range(wide)
                # A gable at the front shows, so there it is enough that the face closes to a point.
                for k in range(-(-wide // 2) if side == "south" else wide)
            )
            if all(tile in cells for tile in behind):
                found.append((wide, side, x, y))
    order = list(SIDES)
    found.sort(key=lambda end: (end[0], order.index(end[1]), end[2], end[3]))
    taken: list[tuple[bool, set[Tile]]] = []
    out = []
    for end in found:
        wide, side, x, y = end
        flat = side in ("south", "north")
        far = (x + wide - 1, y) if flat else (x, y + wide - 1)
        if any(other != flat and tiles & {(x, y), far} for other, tiles in taken):
            continue
        taken.append((flat, {(x, y), far}))
        out.append(end)
    return out


def depths(on):
    """For each pixel of the ground, how many it is to the nearest one outside, corners counting as
    one step."""
    import numpy as np

    far = np.where(on, 10**6, 0)
    along = np.arange(far.shape[1])

    def pull(row, before):
        beside = np.pad(before, 1)
        row = np.minimum(row, np.minimum(np.minimum(beside[:-2], beside[2:]), before) + 1)
        row = np.minimum.accumulate(row - along) + along
        return np.minimum.accumulate((row + along)[::-1])[::-1] - along

    for y in range(1, len(far)):
        far[y] = pull(far[y], far[y - 1])
    for y in range(len(far) - 2, -1, -1):
        far[y] = pull(far[y], far[y + 1])
    return far


def seen(cells: set[Tile], open_ends: list[End], wall: int):
    """What is seen at each pixel of the screen, and which tile the picture begins with."""
    import numpy as np

    pad = max((wide for wide, *_ in open_ends), default=0) + 3
    left = min(x for x, _ in cells) - pad
    back = min(y for _, y in cells) - pad
    shape = (
        max(y for _, y in cells) + pad + 1 - back,
        max(x for x, _ in cells) + pad + 1 - left,
    )
    plan = np.zeros(shape, bool)
    for x, y in cells:
        plan[y - back, x - left] = True
    # A roof with an open end is as high there as if it went on.
    longer = plan.copy()
    for wide, side, x, y in open_ends:
        dx, dy = SIDES[side]
        for k in range(1, wide + 2):
            for i in range(wide):
                at_x, at_y = (x + dx * k, y + i) if dx else (x + i, y + dy * k)
                longer[at_y - back, at_x - left] = True

    def large(tiles):
        return tiles.repeat(T, 0).repeat(T, 1)

    height, on = depths(large(longer)), large(plan)
    round_ = np.pad(height, 1)
    face = np.select(
        [round_[2:, 1:-1] < height, round_[1:-1, :-2] < height, round_[1:-1, 2:] < height],
        [SOUTH, WEST, EAST],
        SOUTH,
    )
    rise = (wall + pad) * T
    picture = np.zeros((height.shape[0] + rise, height.shape[1]), np.uint8)
    columns = np.arange(height.shape[1])
    front = np.vstack([on[1:], np.zeros((1, on.shape[1]), bool)])
    for y in range(height.shape[0]):
        here = columns[on[y]]
        top = y - height[y, here] - wall * T + rise
        picture[top, here] = picture[top + 1, here] = face[y, here]
        for x in here[~front[y, here]]:
            picture[y - height[y, x] - wall * T + rise + 1 : y + rise + 1, x] = WALL
    return picture, (left, back - wall - pad)


def windows(picture, origin: Tile) -> Iterator[tuple[Tile, object]]:
    """Every tile that shows some roof, or has it close by, with what is round it."""
    import numpy as np

    room = np.pad(picture, ((-UP, DOWN), (-LEFT, RIGHT)))
    for row in range(picture.shape[0] // T):
        for column in range(picture.shape[1] // T):
            y, x = row * T, column * T
            window = room[y : y + DOWN - UP, x : x + RIGHT - LEFT]
            if ((window >= SOUTH) & (window <= EAST)).any():
                yield (origin[0] + column, origin[1] + row), window


def key_of(window) -> tuple[int, int]:
    """A tile by what is at a few places in and round it, and by those in it alone. What is under a
    roof is wall, and everything else nothing. sloped-roofs.ts reckons the same."""
    whole = inside = 0x811C9DC5
    for x in range(LEFT + FIRST_X, RIGHT, STEP):
        under = False
        for y in range(UP + FIRST_Y, DOWN, STEP):
            what = int(window[y - UP, x - LEFT])
            if SOUTH <= what <= EAST:
                under = True
            else:
                what = WALL if under else NOTHING
            whole = (whole ^ what) * 0x01000193 % 2**32
            if 0 <= x < T and 0 <= y < T:
                inside = (inside ^ what) * 0x01000193 % 2**32
    return whole, inside


# ── What they look like ─────────────────────────────────────────────────────


def plain(kind: str) -> Pixel:
    return KINDS.index(kind), 0, 0


def look(window) -> tuple[Pixel, ...]:
    """Every pixel of a tile."""
    rows = window.tolist()

    def at(x: int, y: int) -> int:
        return rows[y - UP][x - LEFT]

    def near(x: int, y: int, dx: int, dy: int, far: int, what: tuple[int, ...]) -> int:
        """How far it is to one of these, when nothing else comes first. 0 is too far."""
        mine = at(x, y)
        for step in range(1, far + 1):
            other = at(x + dx * step, y + dy * step)
            if other != mine:
                return step if other in what else 0
        return 0

    def under(x: int, y: int) -> Pixel:
        """On a wall: the eaves, or the board along a gable with its shadow."""
        for step in range(1, LIP + 1):
            above = at(x, y - step)
            if above == SOUTH:
                if at(x - 1, y) != WALL or at(x + 1, y) != WALL:
                    return plain("dark")
                return KINDS.index("lip"), x, step - 1
            if above in (WEST, EAST):
                return plain(("light", "black", "shadow", "shadow", "shadow", "shadow", *["none"] * 4)[step - 1])
            if above != WALL:
                break
        return plain("none")

    def pixel(x: int, y: int) -> Pixel:
        what = at(x, y)
        if what == NOTHING:
            return plain("none")
        if what == WALL:
            return under(x, y)
        air = (NOTHING, WALL)
        top = near(x, y, 0, -1, 4, air)
        if what == SOUTH:
            if near(x, y, -1, 0, 1, air) or near(x, y, 1, 0, 1, air):
                return plain("dark")
            hip = near(x, y, -1, 0, 2, (WEST,)) or near(x, y, 1, 0, 2, (EAST,))
            if hip:
                return plain(("light", "dark")[hip - 1])
            valley = near(x, y, -1, 0, 3, (EAST,)) or near(x, y, 1, 0, 3, (WEST,))
            if valley and (valley < 3 or y % 2):
                return plain("black" if valley == 1 else "dark")
            if top:
                return plain(("black", "light", "mid", "dark")[top - 1])
            return SOUTH, x, y
        inward, other = (1, EAST) if what == WEST else (-1, WEST)
        if top == 1:
            return plain("black")
        ridge = near(x, y, inward, 0, 4, (other,))
        if ridge:
            return KINDS.index("ridge"), 16 - ridge if what == WEST else 15 + ridge, y
        low = near(x, y, 0, 1, 2, (WALL,))
        if low:
            return plain(("light", "dark")[low - 1])
        if top == 2 and x % 3:
            return plain("dark")
        if near(x, y, -inward, 0, 1, air):
            return plain("dark" if what == WEST else "black")
        hip = near(x, y, inward, 0, 2, (SOUTH,))
        if hip:
            return plain(("light", "mid")[hip - 1])
        valley = near(x, y, -inward, 0, 2, (SOUTH, other))
        if valley:
            return plain(("black", "dark")[valley - 1])
        return what, x, y

    return tuple(pixel(x, y) for y in range(T) for x in range(T))


@cache
def pattern() -> tuple[tuple[int, int], list[Pixel]]:
    with Image.open(PATTERN) as image:
        data = image.convert("RGB").tobytes()
        return image.size, list(zip(*[iter(data)] * 3))


def sloped_roof(tiles: dict[str, Image.Image], colors: dict[str, tuple[int, ...]]) -> Image.Image:
    """All pieces of one roof. `tiles` are 32 by 32 pixels: its faces "south", "west" and "east", the
    "ridge" between the last two, which is in the middle, and the "lip" of its eaves, from the top.
    `colors` are its "light", "mid", "dark" and "black" lines."""
    size, pixels = pattern()
    looks: list[object] = []
    for kind in KINDS:
        if kind in tiles:
            looks.append(tiles[kind].convert("RGBA").load())
        else:
            plain_ = {"none": (0, 0, 0, 0), "shadow": (20, 14, 24, 110)}.get(kind)
            looks.append(plain_ or (*colors[kind][:3], 255))
    first_plain = KINDS.index("light")
    sheet = Image.new("RGBA", size)
    sheet.putdata(
        [
            looks[kind][x, y] if 0 < kind < first_plain else looks[kind]  # type: ignore[index]
            for kind, x, y in pixels
        ]
    )
    return sheet


# ── The two files ───────────────────────────────────────────────────────────


def building(chance: random.Random) -> set[Tile]:
    """Up to four parts that touch, as people put them."""
    large = chance.random() < 0.2
    wide, deep = chance.randint(3, 12 if large else 8), chance.randint(2, 9 if large else 6)
    parts = [(0, 0, wide, deep)]
    for _ in range(chance.choice([0, 1, 1, 1, 2, 2, 3])):
        x, y, w, d = chance.choice(parts)
        wide, deep = chance.randint(3, 8), chance.randint(2, 7)
        how = chance.random()
        if how < 0.5:
            at = (x + chance.choice([-wide, w]), y + chance.randint(-deep + 2, d - 2))
        elif how < 0.9:
            at = (x + chance.choice([0, w - wide, (w - wide) // 2]), y + chance.choice([d, -deep]))
        else:
            at = (x + chance.choice([0, w - wide]), y + chance.choice([0, d - deep]))
        parts.append((*at, wide, deep))
    return {(x + i, y + j) for x, y, w, d in parts for i in range(w) for j in range(d)}


def tried(seed: int) -> tuple[Counter, dict]:
    """How often each look comes up in a few hundred buildings, and the looks by their keys."""
    chance = random.Random(seed)
    often: Counter = Counter()
    looks: dict[tuple[int, int], tuple[Pixel, ...]] = {}
    for _ in range(400):
        cells = building(chance)
        gabled = chance.choice([0, 1, 1, 0.5])
        open_ends = [end for end in ends(cells) if chance.random() < gabled]
        for _, window in windows(*seen(cells, open_ends, chance.randint(2, 5))):
            key = key_of(window)
            often[key] += 1
            if key not in looks:
                looks[key] = look(window)
    return often, looks


def main() -> None:
    often: Counter = Counter()
    looks: dict[tuple[int, int], tuple[Pixel, ...]] = {}
    with Pool() as pool:
        for counted, found in pool.imap(tried, range(12)):
            often += counted
            for key, one in found.items():
                looks.setdefault(key, one)
    clear = tuple([plain("none")] * T * T)
    by_look: Counter = Counter()
    for key, count in often.items():
        by_look[looks[key]] += count
    del by_look[clear]
    most = COLUMNS * ROWS
    kept = {one: number for number, (one, _) in enumerate(by_look.most_common(most))}
    kept[clear] = -1
    missed = sum(count for one, count in by_look.items() if one not in kept)
    print(f"{len(by_look)} pieces, {len(kept) - 1} kept: {missed} of {by_look.total()} tiles go without")

    sheet = Image.new("RGB", (COLUMNS * T, ROWS * T))
    for one, number in kept.items():
        if number < 0:
            continue
        tile = Image.new("RGB", (T, T))
        tile.putdata(list(one))
        sheet.paste(tile, (number % COLUMNS * T, number // COLUMNS * T))
    sheet.save(PATTERN, optimize=True)

    # A tile nobody has tried takes the piece that is most often seen with the same in it.
    inside: dict[int, Counter] = {}
    for (_, within), count in often.items():
        inside.setdefault(within, Counter())
    for (whole, within), count in often.items():
        if looks[whole, within] in kept:
            inside[within][kept[looks[whole, within]]] += count
    exact = {whole: kept[one] for (whole, _), one in looks.items() if one in kept}

    def table(numbers: dict[int, int]) -> str:
        """Eight digits for the key and three for the piece, after another."""
        return "".join(f"{key:08x}{number & 0xFFF:03x}" for key, number in sorted(numbers.items()))

    likely = {within: count.most_common(1)[0][0] for within, count in inside.items() if count}
    OUT_TS.write_text(
        "\n".join(
            [
                "// Generated by tools/sloped_roofs.py. Do not edit.",
                f"export const SLOPED_COLUMNS = {COLUMNS};",
                f"export const SLOPED_ROWS = {ROWS};",
                "/** Which piece a tile shows, by what is in and round it. Read by packs/sloped-roofs.ts. */",
                "export const SLOPED_PIECES =",
                f'  "{table(exact)}";',
                "/** The same by what is in it alone. */",
                "export const SLOPED_LIKELY =",
                f'  "{table(likely)}";',
            ]
        )
        + "\n"
    )


if __name__ == "__main__":
    main()
