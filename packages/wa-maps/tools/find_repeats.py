"""Finds things that could be dragged to size as they are drawn: those with a middle, in whole tiles,
that can come again and again. It only suggests. Whoever looks at the thing says whether it is so
(docs/art.md, "Things that are dragged to size").
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

from PIL import Image, ImageChops, ImageStat

#: A pixel fainter than this is nothing, as in cut_sheet.py.
FAINT = 32
#: How far two lines of pixels can be apart and still look alike, from 0 to 255.
ALIKE = 26.0
#: A rough thing, such as sandbags, hides a seam that a smooth one would show.
MOST_ALIKE = 36.0

#: How much darker or lighter than the rest a line along a side is when it is an outline.
RIM = 12.0
#: The same for ground, where a line between two slabs or boards is part of it.
GROUND_RIM = 25.0

Stretch = dict[str, dict[str, list[int]]]


def _flat(picture: Image.Image) -> Image.Image:
    """Its colors on black, with how much is there as if it were one more color."""
    there = picture.getchannel("A").point(lambda alpha: 255 if alpha >= FAINT else 0)
    colors = Image.composite(
        picture.convert("RGB"), Image.new("RGB", picture.size), there
    ).split()
    return Image.merge("RGBA", (*colors, there.point(lambda one: one * 160 // 255)))


def _apart(flat: Image.Image, a: int, b: int) -> float:
    """How unlike two columns are, over the pixels where either has something."""
    one, other = (flat.crop((x, 0, x + 1, flat.height)) for x in (a, b))
    filled = ImageChops.lighter(one.getchannel("A"), other.getchannel("A")).histogram()
    count = max(4, flat.height - filled[0])
    return (sum(ImageStat.Stat(ImageChops.difference(one, other)).sum2) / count / 3) ** 0.5


def _rim(flat: Image.Image, edge: int, inside: int) -> float:
    """How much an outline shows at this column. Without one, a thing doesn't end there but goes on."""
    lines = [flat.crop((x, 0, x + 1, flat.height)) for x in (edge, edge + inside)]
    # Only where the rim has something: beside a leg of a table is nothing.
    there = lines[0].getchannel("A").point(lambda one: 255 if one else 0)
    if not there.getbbox():
        return 0.0  # Older versions of Pillow can't take the mean of nothing.
    rim, near = (ImageStat.Stat(line.convert("RGB"), there).mean for line in lines)
    return abs(sum(rim) - sum(near)) / 3


def _middles(tiles: int) -> Iterator[list[tuple[int, int]]]:
    """How many tiles stay at the left and the right. Those with two ends come first, then those that
    end in what repeats, then nothing but that. The shortest middle comes first in each."""
    ends = [
        (first, tiles - first - long)
        for long in range(1, tiles + 1)
        for first in range(tiles - long + 1)
    ]
    for without in (0, 1, 2):
        yield [end for end in ends if end.count(0) == without]


def repeats(picture: Image.Image, tile: int) -> list[int] | None:
    """How many tiles at the left and the right have to stay for what is between to repeat."""
    tiles, over = divmod(picture.width, tile)
    if over:
        return None
    flat = _flat(picture)
    filled, _ = flat.getchannel("A").getprojection()

    rims = _rim(flat, 0, 5) > RIM, _rim(flat, flat.width - 1, -5) > RIM

    def grain(start: int, end: int) -> float:
        apart = sorted(_apart(flat, x, x + 1) for x in range(start, end - 1))
        return apart[len(apart) // 2]

    def seam(start: int, end: int) -> float:
        """How much it shows where the middle ends and comes again: whether what is there looks like
        what the other end of it lies beside."""
        if start == 0 and end == flat.width:
            return _apart(flat, 0, end - 1)
        pairs = [(start + at, end + at) for at in (-2, -1, 0, 1)]
        pairs = [(a, b) for a, b in pairs if a >= 0 and b < flat.width]
        inner = pairs[1:3] if len(pairs) == 4 else pairs
        return sum(_apart(flat, a, b) for a, b in inner) / len(inner)

    for some in _middles(tiles):
        best, least = None, MOST_ALIKE
        for first, last in some:
            start, end = first * tile, (tiles - last) * tile
            if not all(filled[start:end]) or (first == 0 and rims[0]) or (last == 0 and rims[1]):
                continue
            shows = seam(start, end)
            if shows < least and (shows < ALIKE or shows < 1.1 * grain(start, end)):
                # One with a longer middle has to be clearly better.
                best, least = [first, last], shows - 2
        if best:
            return best
    return None


def stretches(picture: Image.Image, tile: int) -> Stretch:
    """What to write as its "stretch", or nothing. The picture is whole tiles, clear edges too."""
    out: Stretch = {}
    for way, turned in (("across", picture), ("down", picture.transpose(Image.Transpose.TRANSPOSE))):
        if ends := repeats(turned, tile):
            out[way] = {} if ends == [1, 1] else {"ends": ends}
    return out


def is_ground(picture: Image.Image) -> bool:
    """Whether it is whole, and goes on at each side where it stops at the other."""
    if sum(picture.getchannel("A").histogram()[200:]) < 0.985 * picture.width * picture.height:
        return False
    for turned in (picture, picture.transpose(Image.Transpose.TRANSPOSE)):
        flat = _flat(turned)
        far = flat.width - 1
        if _apart(flat, 0, far) > ALIKE or max(_rim(flat, 0, 5), _rim(flat, far, -5)) > GROUND_RIM:
            return False
    return True


def _frames(at: int, long: int, tile: int, most: int) -> list[tuple[int, int]]:
    """Where whole tiles round this much of a line can be: on the sheet's own lines, or evenly round
    it. A pixel or two may stay outside."""
    whole = max(1, -(-(long - 2) // tile)) * tile
    starts = dict.fromkeys((at - at % tile, at - (whole - long) // 2))
    return [
        (start, whole)
        for start in starts
        if start >= 0 and start + whole <= most and start + whole >= at + long - 2
    ]


def suggested(
    sheet: Image.Image, box: tuple[int, int, int, int], tile: int
) -> dict[str, Any] | None:
    """What a thing on a sheet could be, with its place in whole tiles: ground, or one that stretches.
    None when it is neither, or when something else would be in the picture too."""
    x, y, w, h = box
    for top, down in _frames(y, h, tile, sheet.height):
        for left, across in _frames(x, w, tile, sheet.width):
            around = sheet.crop((left, top, left + across, top + down))
            others = around.getchannel("A").point(lambda alpha: 255 if alpha >= FAINT else 0)
            # The line where a thing touches the next one can lie just outside its box.
            others.paste(0, (x - left - 2, y - top - 2, x - left + w + 2, y - top + h + 2))
            if others.getbbox():
                continue
            at = [left, top, across, down]
            if is_ground(around):
                return {"at": at, "ground": True}
            if stretch := stretches(around, tile):
                return {"at": at, "stretch": stretch}
    return None
