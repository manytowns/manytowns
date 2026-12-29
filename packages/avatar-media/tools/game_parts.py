"""Character parts, skin colors and builds a game brings itself, beside the library's.

`game_characters.py` makes one list of them, games/<game>/characters/catalog.json, which the API
reads too. The avatar service finds the folder through GAME_CHARACTERS_ROOT. Without one there are
only the library's parts, and nothing here changes how those are drawn.
"""

import functools
import hashlib
import json
import os
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageChops

CATALOG_SCHEMA = "game-character-catalog@1"
FRAME = 64
WALK_FRAMES = 9
# The six shades of the library's "light" skin, from the outline to the highlight. All that follows
# the skin is drawn in exactly these.
LIGHT = "light"
LIGHT_SHADES = ("#271920", "#99423c", "#cc8665", "#e4a47c", "#f9d5ba", "#faece7")

# How a build changes a figure that stands: rows of the legs and of the trunk around these, and
# columns at the arms when they are seen from the front or the back.
LEG_ROW, TRUNK_ROW, ARM_COLUMNS = 50, 41, (27, 36)
BUILD_LIMITS = {"legs": (-7, 4), "trunk": (-4, 4), "arms": (0, 5)}
# Percent. The width and height are for whoever shows the figure: a sheet has no room for somebody
# larger. The head is drawn in its size here.
SIZE_LIMITS = {"width": (60, 150), "height": (60, 150), "head": (75, 120)}
USUAL_SIZE = 100
FLOOR, HIPS, NECK = 62, 46, 34
# Where the head meets the neck when they stand. It stays there whatever size the head has.
CHIN = (32, 33)
UP, DOWN = 0, 2

# The library's kinds that sit on the head: they go up and down with it, and never get wider.
ON_HEAD = frozenset({
    *("bandana", "bandana_overlay", "beard", "earring_left", "earring_right", "earrings", "ears"),
    *("ears_inner", "expression", "expression_crying", "eye_color", "eyebrows", "eyes"),
    *("facial_eyes", "facial_left", "facial_left_trim", "facial_mask", "facial_right"),
    *("facial_right_trim", "fins", "furry_ears", "furry_ears_skin", "hair", "hairextl", "hairextr"),
    *("hairtie", "hairtie_rune", "hat", "hat_accessory", "hat_buckle", "hat_overlay", "hat_trim"),
    *("head", "headcover", "headcover_rune", "headwear", "horns", "mustache", "nose", "ponytail"),
    *("updo", "visor", "wound_brain", "wound_eye_left", "wound_eye_right", "wound_mouth"),
    "wrinkes",
})


class GamePartsError(ValueError):
    """The game's list can't be used as it is."""


def root() -> Path | None:
    folder = os.environ.get("GAME_CHARACTERS_ROOT", "")
    return Path(folder) if folder else None


NOTHING: dict = {"definitions": {}, "skins": {}, "builds": {}, "digests": {}, "sheets": []}
_read: tuple[object, dict] | None = None


def catalog() -> dict:
    """The game's list, read again when it changes."""
    global _read
    folder = root()
    if folder is None:
        return NOTHING
    path = folder / "catalog.json"
    try:
        stat = path.stat()
    except FileNotFoundError:
        return NOTHING
    mark = (path, stat.st_mtime_ns, stat.st_size, stat.st_ino)
    if _read is None or _read[0] != mark:
        try:
            document = json.loads(path.read_bytes())
        except (UnicodeError, json.JSONDecodeError) as error:
            raise GamePartsError("the game's character catalog is not JSON") from error
        if not isinstance(document, dict) or document.get("schemaVersion") != CATALOG_SCHEMA:
            raise GamePartsError(f"the game's character catalog is not a {CATALOG_SCHEMA} file")
        _read = (mark, document)
    return _read[1]


def sheets() -> Path | None:
    folder = root()
    return folder / "sheets" if folder else None


def missing_sheets() -> list[str]:
    folder = sheets()
    return [name for name in catalog()["sheets"] if folder and not (folder / name).is_file()]


def definition(stem: str) -> dict | None:
    """One of the game's parts, in the form of the library's sheet definitions."""
    return catalog()["definitions"].get(stem)


def is_build(stem: str) -> bool:
    return stem in catalog()["builds"]


def on_head(kind: str, stem: str) -> bool:
    own = definition(stem)
    return own["moves"] == "head" if own else kind in ON_HEAD


def fingerprint(app: dict) -> dict[str, str]:
    """What of the game's an appearance is drawn with. A figure is drawn again when it changes."""
    digests = catalog()["digests"]
    layers = app.get("layers")
    worn = [one.get("stem") for one in layers.values() if one] if isinstance(layers, dict) else []
    return {name: digests[name] for name in sorted({app.get("skin"), *worn} & set(digests))}


# ── Skin colors ──


def _rgb(shade: str) -> tuple[int, int, int]:
    return tuple(int(shade[at : at + 2], 16) for at in (1, 3, 5))


def in_shades(image: Image.Image, shades: tuple[str, ...]) -> Image.Image:
    """A picture in the library's light skin, with these six shades instead."""
    red, green, blue, alpha = image.split()
    out = image.convert("RGB")
    for source, wanted in zip(map(_rgb, LIGHT_SHADES), map(_rgb, shades), strict=True):
        masks = [
            band.point([255 if value == want else 0 for value in range(256)])
            for band, want in zip((red, green, blue), source, strict=True)
        ]
        out.paste(wanted, mask=functools.reduce(ImageChops.darker, masks))
    out.putalpha(alpha)
    return out


# ── Builds ──


def build_of(app: dict) -> dict | None:
    layers = app.get("layers")
    if app.get("marker_body") or not isinstance(layers, dict):
        return None
    for selection in layers.values():
        if selection and is_build(selection["stem"]):
            return catalog()["builds"][selection["stem"]]
    return None


def size_of(app: dict) -> tuple[float, float]:
    """How wide and how tall they are shown: 1 is as they are drawn."""
    build = build_of(app) or {}
    return build.get("width", USUAL_SIZE) / 100, build.get("height", USUAL_SIZE) / 100


def largest() -> float:
    """How much wider or taller than anybody somebody of the game's can be, at most."""
    builds = catalog()["builds"].values()
    sizes = [build.get(way, USUAL_SIZE) for build in builds for way in ("width", "height")]
    return max([USUAL_SIZE, *sizes]) / 100


def _toward_zero(value: float) -> int:
    return -round(-value) if value < 0 else round(value)


def _lines(middle: int, change: int) -> list[int]:
    """The rows or columns of a frame with this many taken out around one, or as many there
    twice. One of them over and over would show as a bar."""
    first = middle - abs(change) // 2
    if change < 0:
        return [*range(first), *range(first - change, FRAME)]
    return sorted([*range(FRAME), *range(first, first + change)])


def _from_lines(frame: Image.Image, lines: list[int], is_rows: bool) -> Image.Image:
    """The frame made of these of its rows or columns. None of them is left empty."""
    out = Image.new("RGBA", frame.size, (0, 0, 0, 0))
    start = 0
    for end in range(1, len(lines) + 1):
        if end < len(lines) and lines[end] == lines[end - 1] + 1 and lines[start] >= 0:
            continue
        first, size = lines[start], end - start
        if first >= 0:
            box = (0, first, FRAME, first + size) if is_rows else (first, 0, first + size, FRAME)
            out.paste(frame.crop(box), (0, start) if is_rows else (start, 0))
        start = end
    return out


def _head_in_size(frame: Image.Image, percent: int, right: int, down: int) -> Image.Image:
    """What is on the head, larger or smaller. `right` and `down` are where the head is."""
    side = round(FRAME * percent / 100)
    chin = (CHIN[0] + right, CHIN[1] + down)
    out = Image.new("RGBA", frame.size, (0, 0, 0, 0))
    out.paste(
        frame.resize((side, side), Image.NEAREST),
        tuple(round(at - at * side / FRAME) for at in chin),
    )
    return out


def _shaped(
    frame: Image.Image, build: dict, row: int, shift: tuple[int, int], sits: bool, is_on_head: bool
) -> Image.Image:
    """One frame. `shift` is how far the head is from where it is when they stand: somebody who falls
    or bends has less of a trunk and legs to change."""
    right, drop = shift
    lower = max(0, drop)
    # On a chair or on the ground their legs reach the same place, however long they are.
    legs = 0 if sits else _toward_zero(build["legs"] * max(0, FLOOR - HIPS - lower) / (FLOOR - HIPS))
    trunk = build["trunk"]
    if not sits:
        trunk = _toward_zero(trunk * max(0, FLOOR - NECK - lower) / (FLOOR - NECK))
    if is_on_head:
        percent = build.get("head", USUAL_SIZE)
        if percent != USUAL_SIZE:
            frame = _head_in_size(frame, percent, right, drop)
        out = Image.new("RGBA", frame.size, (0, 0, 0, 0))
        out.paste(frame, (0, -legs - trunk))
        return out
    if legs:
        leg_row = min(LEG_ROW + drop, FLOOR - 4)
        frame = _bottom_kept(frame, leg_row, legs)
    if trunk:
        # The legs are done: what is above them has moved.
        frame = _bottom_kept(frame, min(TRUNK_ROW + drop - legs, FLOOR - 6), trunk)
    arms = build["arms"]
    if arms and row in (UP, DOWN):
        left, right = (_lines(column, arms) for column in ARM_COLUMNS)
        half = FRAME // 2
        columns = [
            *(column for column in left if column < half),
            *(column for column in right if column >= half),
        ]
        frame = _from_lines(frame, columns[arms:-arms], False)
    return frame


def _bottom_kept(frame: Image.Image, row: int, change: int) -> Image.Image:
    lines = _lines(row, change)[-FRAME:]
    return _from_lines(frame, [-1] * (FRAME - len(lines)) + lines, True)


def shaped(
    sheet: Image.Image,
    build: dict | None,
    animation: str,
    is_on_head: bool,
    shifts: list[list[tuple[int, int]]],
    first_row: int = 0,
) -> Image.Image:
    """A layer's whole sheet for one animation, on somebody of this build. `shifts` has where the
    head is in every frame, by the rows of the sheet."""
    if build is None:
        return sheet
    out = Image.new("RGBA", sheet.size, (0, 0, 0, 0))
    for row in range(sheet.height // FRAME):
        # A sheet of one row shows them from the front.
        faces = DOWN if sheet.height == FRAME else row + first_row
        for column in range(sheet.width // FRAME):
            left, top = column * FRAME, row * FRAME
            frame = sheet.crop((left, top, left + FRAME, top + FRAME))
            # A step is too small a move to cut elsewhere for.
            shift = (0, 0) if animation == "walk" else shifts[row][column]
            out.paste(
                _shaped(frame, build, faces, shift, animation == "sit", is_on_head), (left, top)
            )
    return out


# ── Parts that only walk ──


@functools.lru_cache(maxsize=64)
def head_shifts(walk: Path, sheet: Path) -> list[list[tuple[int, int]]]:
    """How far a head is, in every frame of an animation, from where it is when they stand."""

    def corners(path: Path) -> list[list[tuple[int, int]]]:
        image = Image.open(BytesIO(path.read_bytes())).convert("RGBA")
        found = []
        for top in range(0, image.height, FRAME):
            row = []
            for left in range(0, image.width, FRAME):
                box = image.crop((left, top, left + FRAME, top + FRAME)).getbbox()
                row.append(box[:2] if box else (0, 0))
            found.append(row)
        return found

    standing, moving = corners(walk), corners(sheet)
    if len(moving) == 1:
        standing = [standing[DOWN]]
    return [
        [(left - still[0][0], top - still[0][1]) for left, top in row]
        for still, row in zip(standing, moving, strict=True)
    ]


def follow(walk: Image.Image, shifts: list[list[tuple[int, int]]]) -> Image.Image:
    """The standing frame of something on the head, wherever the head goes."""
    sheet = Image.new("RGBA", (len(shifts[0]) * FRAME, len(shifts) * FRAME), (0, 0, 0, 0))
    for row, moves in enumerate(shifts):
        source = DOWN if len(shifts) == 1 else row
        standing = walk.crop((0, source * FRAME, FRAME, (source + 1) * FRAME))
        for column, (right, down) in enumerate(moves):
            frame = Image.new("RGBA", (FRAME, FRAME), (0, 0, 0, 0))
            frame.paste(standing, (right, down))
            sheet.paste(frame, (column * FRAME, row * FRAME))
    return sheet


def digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()
