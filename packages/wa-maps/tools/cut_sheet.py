"""Finds what is on a picture of somebody else's: how large its tiles are, where each thing is, and
which tiles are ground that joins up at its edges. It guesses, so whoever owns the picture can say
better in the file beside it (docs/art.md, "Your own sheets"). dropped_art.py asks it only once for
each picture.
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable
from itertools import groupby, product
from pathlib import Path

from PIL import Image, ImageChops, ImageStat

SIZES = (16, 24, 32, 48, 64)
#: A pixel fainter than this is nothing.
FAINT = 32
#: The sizes of RPG Maker's sheets, whose tiles are 48 pixels.
RPG_MAKER = {(768, 768), (768, 576), (768, 720), (384, 768)}

Box = tuple[int, int, int, int]  # left, top, width, height


def clear_background(image: Image.Image) -> Image.Image:
    """The picture with its background see-through, when it is one flat color all round the rim."""
    image = image.convert("RGBA")
    if image.getchannel("A").getextrema()[0] < 255:
        return image
    width, height = image.size
    rim = [image.getpixel((x, y)) for x in range(width) for y in (0, height - 1)]
    rim += [image.getpixel((x, y)) for y in range(height) for x in (0, width - 1)]
    color = max(set(rim), key=rim.count)
    data = image.tobytes()
    key = bytes(color)
    share = sum(data[at : at + 4] == key for at in range(0, len(data), 4)) / (width * height)
    if rim.count(color) < len(rim) * 0.95 or share < 0.15:
        return image
    return Image.frombytes(
        "RGBA",
        image.size,
        b"".join(
            b"\0\0\0\0" if data[at : at + 4] == key else data[at : at + 4]
            for at in range(0, len(data), 4)
        ),
    )


def solid_mask(image: Image.Image) -> Image.Image:
    return image.getchannel("A").point(lambda alpha: 255 if alpha >= FAINT else 0)


def tile_size(image: Image.Image, name: str) -> int:
    """How many pixels of it are one tile of a map."""
    said = re.search(r"(?<!\d)(16|24|32|48|64)(?:x\1|px)?(?!\d)", name)
    if said:
        return int(said[1])
    if image.size in RPG_MAKER:
        return 48
    fits = [size for size in SIZES if image.width % size == 0 and image.height % size == 0]
    if 48 in fits and 32 in fits:
        # Things stand in cells of whole tiles, so the lines between cells are the emptier ones.
        mask = solid_mask(image)

        def crossed(size: int) -> float:
            lines = [mask.crop((x, 0, x + 1, image.height)) for x in range(size, image.width, size)]
            lines += [
                mask.crop((0, y, image.width, y + 1)) for y in range(size, image.height, size)
            ]
            return sum(ImageStat.Stat(line).mean[0] for line in lines) / max(1, len(lines))

        return 48 if crossed(96) < crossed(64) else 32
    return next((size for size in (32, 48, 16, 24) if size in fits), 32)


def _runs(row: bytes) -> list[tuple[int, int]]:
    out, at = [], 0
    for on, run in groupby(row):
        length = sum(1 for _ in run)
        if on:
            out.append((at, at + length))
        at += length
    return out


def pieces_of(mask: Image.Image, reach: int) -> list[tuple[Box, int]]:
    """Everything that hangs together, with gaps of up to `reach` pixels, and how many pixels it is."""
    width, height = mask.size
    data = mask.tobytes()
    parent: list[int] = []
    runs: list[tuple[int, int, int]] = []

    def root(one: int) -> int:
        while parent[one] != one:
            parent[one] = parent[parent[one]]
            one = parent[one]
        return one

    before: list[list[int]] = []
    for y in range(height):
        now: list[int] = []
        for left, right in _runs(data[y * width : (y + 1) * width]):
            this = len(runs)
            runs.append((left, right, y))
            parent.append(this)
            if now and left - runs[now[-1]][1] <= reach:
                parent[root(this)] = root(now[-1])
            for row in before:
                for other in row:
                    if runs[other][0] <= right + reach and left <= runs[other][1] + reach:
                        parent[root(this)] = root(other)
            now.append(this)
        before = [*before[-reach:], now] if reach else [now]
    found: dict[int, list[int]] = {}
    for this, (left, right, y) in enumerate(runs):
        box = found.setdefault(root(this), [left, y, right, y + 1, 0])
        box[0], box[2] = min(box[0], left), max(box[2], right)
        box[1], box[3] = min(box[1], y), max(box[3], y + 1)
        box[4] += right - left
    return [((x, y, right - x, bottom - y), area) for x, y, right, bottom, area in found.values()]


def _gap(a: Box, b: Box) -> int:
    across = max(a[0] - (b[0] + b[2]), b[0] - (a[0] + a[2]), 0)
    down = max(a[1] - (b[1] + b[3]), b[1] - (a[1] + a[3]), 0)
    return max(across, down)


def _both(a: Box, b: Box) -> Box:
    x, y = min(a[0], b[0]), min(a[1], b[1])
    return (x, y, max(a[0] + a[2], b[0] + b[2]) - x, max(a[1] + a[3], b[1] + b[3]) - y)


def _seams(
    image: Image.Image, mask: Image.Image, tile: int, pairs: bool, sharp: float = 1.0
) -> Image.Image:
    """The mask with a line cut out wherever two things only stand side by side.

    Sheets are packed in whole tiles, so things that touch do it on a line between tiles. A thing
    that goes on across such a line looks the same on both sides of it. Where two meet, the colors
    jump there more than they do right beside it, or two dark outlines lie against each other.
    A smaller `sharp` sees seams where less of a jump is. With `pairs`, most things take two tiles by
    two, so a line through the middle of such a place has to be a clearer seam.
    """
    usual = sharp
    width, height = image.size
    pixels = Image.alpha_composite(Image.new("RGBA", image.size, (0, 0, 0, 255)), image).convert(
        "RGB"
    )
    out = mask.copy()

    def strip(x: int, y: int, across: bool, away: int) -> tuple[list[tuple[int, ...]], bytes]:
        box = (
            (x + away, y, x + away + 1, y + tile)
            if across
            else (x, y + away, x + tile, y + away + 1)
        )
        colors = pixels.crop(box).tobytes()
        return [tuple(colors[i : i + 3]) for i in range(0, len(colors), 3)], mask.crop(
            box
        ).tobytes()

    def differ(a: list[tuple[int, ...]], b: list[tuple[int, ...]], at: list[int]) -> float:
        return sum(abs(p - q) for i in at for p, q in zip(a[i], b[i])) / len(at)

    def light(row: list[tuple[int, ...]], at: list[int]) -> float:
        return sum(sum(row[i]) for i in at) / len(at)

    def edge(x: int, y: int, across: bool) -> bool:
        sharp = usual * (2 if pairs and ((x if across else y) // tile) % 2 else 1)
        rows = [strip(x, y, across, away) for away in (-4, -3, -2, -1, 0, 1, 2, 3)]
        both = [i for i in range(tile) if rows[3][1][i] and rows[4][1][i]]
        if not both:
            return False
        colors = [row[0] for row in rows]
        jump = differ(colors[3], colors[4], both)
        beside = (differ(colors[1], colors[2], both) + differ(colors[5], colors[6], both)) / 2
        near = (differ(colors[2], colors[3], both) + differ(colors[4], colors[5], both)) / 2
        outline = max(light(colors[3], both), light(colors[4], both))
        inner = (
            min(
                light(colors[1], both) + light(colors[0], both),
                light(colors[6], both) + light(colors[7], both),
            )
            / 2
        )
        if jump > 40 * sharp and jump > 1.8 * sharp * max(beside, near):
            return True
        if len(both) <= tile // 8 and jump > 12:
            return True  # They only brush against each other.
        return (
            len(both) >= tile // 4
            and outline < min(0.9, 0.6 / sharp) * inner
            and near > 1.5 * sharp * jump
        )

    for y in range(0, height - tile + 1, tile):
        for x in range(0, width - tile + 1, tile):
            if x and edge(x, y, True):
                out.paste(0, (x, y, x + 1, y + tile))
            if y and edge(x, y, False):
                out.paste(0, (x, y, x + tile, y + 1))
    return out


def _in_pairs(mask: Image.Image, tile: int) -> bool:
    """Whether most things have a place of two tiles by two to themselves."""

    def crossed(first: int) -> float:
        lines = [(x, 0, x + 1, mask.height) for x in range(first, mask.width, 2 * tile)]
        lines += [(0, y, mask.width, y + 1) for y in range(first, mask.height, 2 * tile)]
        return sum(ImageStat.Stat(mask.crop(line)).mean[0] for line in lines) / max(1, len(lines))

    return crossed(2 * tile) < 0.7 * crossed(tile)


def things_on(image: Image.Image, tile: int, taken: list[Box] = []) -> list[Box]:
    """Where each thing is, in rows from the top. What is in `taken` is something else already."""
    mask = solid_mask(image)
    for x, y, w, h in taken:
        mask.paste(0, (x, y, x + w, y + h))
    whole = mask
    pairs = _in_pairs(mask, tile)
    mask = _seams(image, mask, tile, pairs)
    pieces = []
    for box, area in pieces_of(mask, 0):
        if area < 4:
            continue
        x, y, w, h = box
        if max(w, h) > 9 * tile:
            # So large a thing is more often several, so look again for fainter seams.
            left, top = x - x % tile, y - y % tile
            part = (
                left,
                top,
                min(image.width, left + -(-(x + w - left) // tile) * tile),
                min(image.height, top + -(-(y + h - top) // tile) * tile),
            )
            finer = pieces_of(_seams(image.crop(part), mask.crop(part), tile, pairs, 0.6), 0)
            pieces += [
                ((fx + left, fy + top, fw, fh), n) for (fx, fy, fw, fh), n in finer if n >= 4
            ]
        else:
            pieces.append((box, area))
    large = [(box, area) for box, area in pieces if area >= (tile / 3) ** 2]
    boxes = [box for box, _ in large]
    # Crumbs belong to the thing they lie beside. Those that lie alone make a thing together.
    alone: list[Box] = []
    for crumb, area in pieces:
        if area >= (tile / 3) ** 2:
            continue
        near = min(range(len(boxes)), key=lambda i: _gap(crumb, boxes[i]), default=None)
        if near is not None and _gap(crumb, boxes[near]) <= tile / 6:
            boxes[near] = _both(boxes[near], crumb)
        else:
            alone.append(crumb)
    boxes += alone
    merged = True
    while merged:
        merged = False
        for i in range(len(boxes)):
            for j in range(len(boxes) - 1, i, -1):
                close = max(boxes[i][2:]) <= tile / 2 and max(boxes[j][2:]) <= tile / 2
                if _covers(boxes[i], boxes[j]) or (close and _gap(boxes[i], boxes[j]) <= tile / 12):
                    boxes[i] = _both(boxes[i], boxes.pop(j))
                    merged = True
    # The seams took a line of pixels off each thing right of or below one.
    boxes = [_with_seam(box, whole, tile) for box in boxes]
    boxes = [
        box
        for box in boxes
        if min(box[2:]) >= tile / 8 and max(box[2:]) >= tile / 5 and not _one_color(image, box)
    ]
    return in_rows(boxes, tile)


def _one_color(image: Image.Image, box: Box) -> bool:
    """A flat patch, such as the paint some sheets fill their empty places with."""
    x, y, w, h = box
    return all(low == high for low, high in image.crop((x, y, x + w, y + h)).getextrema())


def _covers(a: Box, b: Box) -> bool:
    """Whether most of the smaller one lies within the other."""
    across = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    down = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    return across > 0 and down > 0 and across * down > 0.6 * min(a[2] * a[3], b[2] * b[3])


def _with_seam(box: Box, mask: Image.Image, tile: int) -> Box:
    x, y, w, h = box
    if x % tile == 1 and mask.crop((x - 1, y, x, y + h)).getbbox():
        x, w = x - 1, w + 1
    if y % tile == 1 and mask.crop((x, y - 1, x + w, y)).getbbox():
        y, h = y - 1, h + 1
    return (x, y, w, h)


def in_rows(boxes: list[Box], tile: int) -> list[Box]:
    """The way people read: those that stand in one row from left to right."""
    rows: list[list[Box]] = []
    for box in sorted(boxes, key=lambda box: box[1] + box[3]):
        foot = box[1] + box[3]
        if rows and foot - max(b[1] + b[3] for b in rows[-1][:1]) <= tile / 2:
            rows[-1].append(box)
        else:
            rows.append([box])
    return [box for row in rows for box in sorted(row)]


# ---- ground that joins up ----
#
# A tile of it is called by its corners, clockwise from the top left: "0010" has the ground in its
# bottom right corner only. "1111" is all ground.

CORNERS = ["".join(bits) for bits in product("01", repeat=4)]
#: What a set can't do without: everything but the two where the ground meets at a point.
NEEDED = set(CORNERS) - {"0000", "0101", "1010"}
#: How the sheets that people sell lay such a set out, in tiles across and down.
LAYOUTS = ((3, 6), (4, 4), (5, 3), (6, 3), (8, 2), (7, 2), (3, 5))


def _corner_colors(image: Image.Image, x: int, y: int, tile: int) -> list[tuple[float, ...]]:
    """The color of each corner of a tile, the clear ones as black that isn't there."""
    size = max(2, tile // 6)
    far = tile - size
    out = []
    for dx, dy in ((0, 0), (far, 0), (far, far), (0, far)):
        part = image.crop((x + dx, y + dy, x + dx + size, y + dy + size))
        r, g, b, a = ImageStat.Stat(part).mean
        # Color counts for less the less there is of it.
        out.append((r * a / 255, g * a / 255, b * a / 255, a * 1.5))
    return out


def _apart(a: tuple[float, ...], b: tuple[float, ...]) -> float:
    return math.dist(a, b)


def _middle(colors: list[tuple[float, ...]]) -> tuple[float, ...]:
    return tuple(sum(channel) / len(colors) for channel in zip(*colors))


def corners_by_color(
    tiles: dict[tuple[int, int], list[tuple[float, ...]]],
) -> dict[tuple[int, int], str] | None:
    """Sorts every corner into two grounds by its color, or None when there aren't clearly two."""
    every = [color for corners in tiles.values() for color in corners]
    first = every[0]
    a, b = first, max(every, key=lambda color: _apart(color, first))
    for _ in range(6):
        near_a = [color for color in every if _apart(color, a) <= _apart(color, b)]
        near_b = [color for color in every if _apart(color, a) > _apart(color, b)]
        if not near_b:
            return None
        a, b = _middle(near_a), _middle(near_b)
    spread = max(
        sum(_apart(color, a) for color in near_a) / len(near_a),
        sum(_apart(color, b) for color in near_b) / len(near_b),
    )
    if _apart(a, b) < max(18.0, 2 * spread):
        return None
    return {
        at: "".join("0" if _apart(color, a) <= _apart(color, b) else "1" for color in corners)
        for at, corners in tiles.items()
    }


def swapped(corners: str) -> str:
    return corners.translate(str.maketrans("01", "10"))


def joining_on(image: Image.Image, tile: int) -> list[dict[tuple[int, int], str]]:
    """Each set of tiles that join up, as the corners of every tile by its place in pixels."""
    across, down = image.width // tile, image.height // tile
    colors = {
        (x, y): _corner_colors(image, x * tile, y * tile, tile)
        for y in range(down)
        for x in range(across)
    }
    empty = [(0.0, 0.0, 0.0, 0.0)] * 4
    taken: set[tuple[int, int]] = set()
    found = []
    for y, x in product(range(down), range(across)):
        for w, h in LAYOUTS:
            places = [(x + dx, y + dy) for dy in range(h) for dx in range(w)]
            if x + w > across or y + h > down or taken.intersection(places):
                continue
            # In every such sheet the ground is whole somewhere, so not all of it can be empty.
            if sum(colors[at] == empty for at in places) > len(places) // 3:
                continue
            named = corners_by_color({at: colors[at] for at in places})
            if named is None:
                continue
            clear = [at for at in places if all(color[3] < 60 for color in colors[at])]
            if clear and named[clear[0]] == "1111":
                named = {at: swapped(corners) for at, corners in named.items()}
            elif not clear and named[(x + w // 2, y + h // 2)] == "0000":
                named = {at: swapped(corners) for at, corners in named.items()}
            if not NEEDED <= set(named.values()):
                continue
            taken.update(places)
            found.append(
                {
                    (px * tile, py * tile): corners
                    for (px, py), corners in named.items()
                    if corners != "0000" or not clear
                }
            )
            break
    return found


def _edge_depth(block: Image.Image, tile: int, side: str) -> int:
    """How many pixels of the line along one side of the ground's edge there are."""
    half = tile // 2
    middle = (half, tile + half, tile + half, tile * 2 + half)
    fill = ImageStat.Stat(block.crop(middle).convert("RGB"))
    depth = 0
    for i in range(half * 3 // 4):
        strip = {
            "left": (i, middle[1], i + 1, middle[3]),
            "right": (tile * 2 - 1 - i, middle[1], tile * 2 - i, middle[3]),
            "top": (middle[0], tile + i, middle[2], tile + i + 1),
            "bottom": (middle[0], tile * 3 - 1 - i, middle[2], tile * 3 - i),
        }[side]
        here = ImageStat.Stat(block.crop(strip).convert("RGB")).mean
        if max(abs(one - other) for one, other in zip(here, fill.mean)) > 14:
            depth = i + 1
    return depth


def _around() -> list[str]:
    """What a tile of ground can have around it, clockwise from the top left. A neighbor at a
    corner counts only where the two between are there."""
    out = []
    for number in range(256):
        around = f"{number:08b}"
        if all(around[at] == "0" or around[at - 1] == around[at + 1] == "1" for at in (0, 2, 4, 6)):
            out.append(around)
    return out


AROUND = _around()


def _of_quarters(tile: int, quarter: Callable[..., Image.Image]) -> dict[str, Image.Image]:
    """Each tile, of a quarter for each of its corners: which one that is (right, low), and
    whether the ground is beside it, above or below it, and at that corner."""
    half, out = tile // 2, {}
    for around in AROUND:
        nw, n, ne, e, se, s, sw, w = (bit == "1" for bit in around)
        picture = Image.new("RGBA", (tile, tile))
        picture.paste(quarter(0, 0, w, n, nw), (0, 0))
        picture.paste(quarter(1, 0, e, n, ne), (half, 0))
        picture.paste(quarter(1, 1, e, s, se), (half, half))
        picture.paste(quarter(0, 1, w, s, sw), (0, half))
        out[around] = picture
    return out


def wall_from_rpg_maker(
    face: Image.Image, tile: int, repeat: str | None = None
) -> dict[str, Image.Image]:
    """The same for the face of a wall on an A4 sheet, two tiles across and two down. It is as
    wide and as high as you like: what is at its edges stays there, and its middle repeats. A
    line in the lower half of that middle would come again and again on a high wall. With "upper"
    only the upper half repeats, and with "lower" only the lower."""
    half = tile // 2
    face = face.convert("RGBA")

    def quarter(right: int, low: int, beside: bool, above: bool, _corner: bool) -> Image.Image:
        x = (1 if beside else 3) if right else (2 if beside else 0)
        y = (1 if above else 3) if low else (2 if above else 0)
        return face.crop((x * half, y * half, (x + 1) * half, (y + 1) * half))

    out = _of_quarters(tile, quarter)
    if repeat:
        # A tile with more wall above and below has the lower part of the middle in its upper half.
        keep, over = (half, 0) if repeat == "upper" else (0, half)
        for around, picture in out.items():
            if around[1] == around[5] == "1":
                picture.paste(picture.crop((0, keep, tile, keep + half)), (0, over))
    return out


def from_rpg_maker(block: Image.Image, tile: int) -> dict[str, Image.Image]:
    """The tiles of one block of an RPG Maker A2 sheet, two tiles across and three down, by what
    is around them.

    Such a block is drawn in quarters of a tile, each by the three neighbors it looks at.
    """
    half = tile // 2
    block = block.convert("RGBA")
    deep = {side: _edge_depth(block, tile, side) for side in ("left", "right", "top", "bottom")}

    def at(qx: int, qy: int) -> Image.Image:
        return block.crop((qx * half, qy * half, (qx + 1) * half, (qy + 1) * half))

    def turn(right: int, low: int) -> Image.Image:
        """Where the edge turns inward. Many sheets draw more in this place than the turn, such as
        whole lines or another shade, so only the turn itself is taken from there."""
        picture = at(1 if right else 2, 3 if low else 4)
        drawn = at(2 + right, low)
        wide, high = deep["right" if right else "left"], deep["bottom" if low else "top"]
        x, y = (half - wide if right else 0), (half - high if low else 0)
        usual = block.getpixel((tile + half, half))
        for px in range(x, x + wide):
            for py in range(y, y + high):
                color = drawn.getpixel((px, py))
                if max(abs(one - other) for one, other in zip(color, usual)) > 10:
                    picture.putpixel((px, py), color)
        return picture

    def quarter(right: int, low: int, beside: bool, above: bool, corner: bool) -> Image.Image:
        if beside and above and not corner:
            return turn(right, low)
        return at(
            (1 if beside else 3) if right else (2 if beside else 0),
            (3 if above else 5) if low else (4 if above else 2),
        )

    return _of_quarters(tile, quarter)


def rpg_maker_kind(image: Image.Image, path: Path) -> str | None:
    """RPG Maker says what a sheet is for in its name: "Outside_A2" is ground, and "Outside_A4" is
    walls, their tops and their faces."""
    said = re.search(r"(?:^|[^A-Za-z0-9])A([24])(?![A-Za-z0-9])", path.stem, re.IGNORECASE)
    shape = {"2": (4, 3), "4": (16, 15)}.get(said[1]) if said else None
    if shape is None or image.width * shape[1] != image.height * shape[0]:
        return None
    return "ground" if said[1] == "2" else "walls"


def rpg_maker_tile(image: Image.Image) -> int:
    """Both kinds are 16 tiles across."""
    return image.width // 16


def in_small(image: Image.Image) -> Image.Image:
    return image.convert("RGBa").resize((48, 48), Image.Resampling.BOX)


def same_picture(one: Image.Image, other: Image.Image) -> bool:
    """Whether two pictures in small are of one at two sizes, as many packs have them."""
    difference = ImageStat.Stat(ImageChops.difference(one, other))
    return max(difference.mean) < 3 and max(difference.rms) < 6
