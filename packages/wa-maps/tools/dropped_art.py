#!/usr/bin/env python3
"""Turns the pictures in dropped-art/ into props and ground, in games/dropped-art/.

    python3 tools/dropped_art.py
    python3 tools/dropped_art.py --prepare-only
    python3 tools/dropped_art.py --suggest FOLDER

Beside each picture it writes a file with where everything on it is. It writes that file once: from
then on the file says what is what, and whoever owns the picture may change it. docs/art.md says how
("Your own sheets"). It is run by tools/dropped-art.ts, which makes the rest. `--suggest FOLDER`
only adds suggestions to files that a folder of sheets already has.
`--prepare-only` emits the same local import inputs without writing approval records. Use an isolated
checkout: generated assets and prop definitions are replaced, and owner review is still required.
"""

from __future__ import annotations

import hashlib
import io
import json
import re
import shutil
import sys
import zipfile
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image, UnidentifiedImageError

import author_prop_decisions as author
import bent_walls
import broken_walls
import cut_sheet as cut
import find_repeats
import game_props

PKG = Path(__file__).resolve().parents[1]
GAME = "dropped-art"
TILE = 32
COLUMNS = 16
#: What a sheet of props can hold and stay well under the most a phone shows (MOST_SHEET_TILES).
MOST_IN_PART = COLUMNS * 60
MOST_ROWS = 100
MOST_ROOF_ROWS = 6
SHEET_SCHEMA = "art-sheet@1"
#: The end of the name of the file beside a picture. Many packs have a .json of their own there.
BESIDE = ".sheet.json"
STANDS = ("floor", "small", "flat", "wall")
# What a thing on a wall can be to a building, and what GamePieces calls the list of those.
HANGS = {"door": "doors", "window": "windows"}
COLORS = {"fit": "oklab", "lpc": "lut", "keep": "none"}
MOST_PIXELS = 8192 * 8192
MOST_UNZIPPED = 1024**3
KEPT_FROM_ZIP = {".png", ".txt", ".md", ".json"}
OTHER_PICTURES = {".gif", ".jpg", ".jpeg", ".webp", ".bmp", ".psd", ".aseprite", ".ase"}
OTHER_ARCHIVES = {".rar", ".7z", ".tar", ".gz"}
LICENSES = {
    "CC0-1.0", "CC-BY-3.0", "CC-BY-4.0", "OGA-BY-3.0", "OGA-BY-4.0", "CC-BY-SA-3.0",
    "CC-BY-SA-4.0", "GPL-2.0", "GPL-3.0", "LGPL-3.0", "project-owned",
}  # fmt: skip
#: How many pixels one thing can have to a tile. A whole sheet has one of cut.SIZES.
SMALLEST_TILE, LARGEST_TILE = 8, 256
#: As in src/prop-groups.ts.
FACINGS = (
    "front", "back", "left", "right", "front-left", "front-right", "back-left", "back-right",
    "angle", "turned", "upright",
)  # fmt: skip
ABOUT_FIELDS = {"label", "by", "from", "license", "mayPassOn", "tile", "colors"}


class DroppedArtError(ValueError):
    """Something in dropped-art/ that its owner has to change."""


def words(name: str) -> str:
    """How people would write it: "Old_shelves-48x48" is "Old shelves"."""
    name = re.sub(r"(?<!\d)(16|24|32|48|64)(?:x\1|px)?(?!\d)", " ", name)
    name = re.sub(r"[\W_]+", " ", name).strip()
    return name[:1].upper() + name[1:] if name else "Art"


def slug(name: str) -> str:
    plain = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    if name.isascii():
        return plain or "art"
    # Two names in other letters would be the same without them.
    return f"{plain or 'art'}-{hashlib.sha256(name.encode()).hexdigest()[:6]}"


def sheet_id(name: str) -> str:
    parts = re.sub(r"[^A-Z0-9]+", "_", words(name).upper()).strip("_")[:60].strip("_") or "ART"
    # "S1" and "R1C2" are what the engine calls things nobody has named.
    return "_".join(re.sub(r"^(S\d+|R\d+C\d+)$", r"SET\1", part) for part in parts.split("_"))


# ---- what is in the folder ----


def unpack(folder: Path, say: list[str]) -> None:
    """Every zip into a folder of its own name, once."""
    for path in sorted(folder.rglob("*")):
        if path.suffix.lower() in OTHER_ARCHIVES:
            say.append(f"{path.relative_to(folder)}: unpack it first. Only .zip is unpacked here.")
        if path.suffix.lower() != ".zip" or path.with_suffix("").exists():
            continue
        try:
            with zipfile.ZipFile(path) as archive:
                inside = [
                    item
                    for item in archive.infolist()
                    if not item.is_dir()
                    and Path(item.filename).suffix.lower() in KEPT_FROM_ZIP
                    and not item.filename.startswith(("__MACOSX/", "/"))
                    and not any(part.startswith(".") for part in Path(item.filename).parts)
                    and "\\" not in item.filename
                ]
                if sum(item.file_size for item in inside) > MOST_UNZIPPED:
                    say.append(f"{path.relative_to(folder)}: it is too large to unpack here.")
                    continue
                tops = {
                    Path(item.filename).parts[0]
                    for item in inside
                    if len(Path(item.filename).parts) > 1
                }
                alone = len(tops) == 1 and all(
                    len(Path(item.filename).parts) > 1 for item in inside
                )
                fresh = path.with_name(f".{path.stem}.unpacking")
                shutil.rmtree(fresh, ignore_errors=True)
                for item in inside:
                    parts = Path(item.filename).parts[1 if alone else 0 :]
                    target = fresh.joinpath(*parts)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(archive.read(item))
                if fresh.exists():
                    fresh.rename(path.with_suffix(""))
        except (zipfile.BadZipFile, RuntimeError, NotImplementedError) as error:
            say.append(f"{path.relative_to(folder)}: it could not be unpacked ({error}).")


def read_json(path: Path, root: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise DroppedArtError(f"{path.relative_to(root)} could not be read: {error}") from error


def about(folder: Path, root: Path) -> dict[str, Any]:
    """What the about.json of this folder and those above it say, the nearest first."""
    said: dict[str, Any] = {}
    while True:
        path = folder / "about.json"
        if path.is_file():
            own = read_json(path, root)
            where = path.relative_to(root)
            if not isinstance(own, dict):
                raise DroppedArtError(f"{where} has to be a list of names with what they are.")
            unknown = set(own) - ABOUT_FIELDS
            if unknown:
                raise DroppedArtError(
                    f"{where} has {', '.join(sorted(unknown))}, and only "
                    f"{', '.join(sorted(ABOUT_FIELDS))} can be there."
                )
            if folder != root and "label" in own and folder.parent != root:
                own = {name: value for name, value in own.items() if name != "label"}
            said = {**own, **said}
        if folder == root:
            break
        folder = folder.parent
    if said.get("tile") is not None and said["tile"] not in cut.SIZES:
        raise DroppedArtError(f'"tile" in an about.json is one of {cut.SIZES}, not {said["tile"]}.')
    if said.get("colors", "fit") not in COLORS:
        raise DroppedArtError(f'"colors" in an about.json is one of {", ".join(COLORS)}.')
    return said


# ---- the file beside a picture ----


def write_sheet(path: Path, sheet: dict[str, Any]) -> None:
    """One line for each thing, so that a person can find it."""
    lines = []
    for name, value in sheet.items():
        if isinstance(value, list) and value:
            rows = ",\n".join("    " + json.dumps(row, ensure_ascii=False) for row in value)
            lines.append(f"  {json.dumps(name)}: [\n{rows}\n  ]")
        else:
            lines.append(f"  {json.dumps(name)}: {json.dumps(value, ensure_ascii=False)}")
    path.write_text("{\n" + ",\n".join(lines) + "\n}\n", encoding="utf-8")


def in_tiles(box: cut.Box, tile: int) -> tuple[int, int]:
    """How many tiles of a map it takes. Up to two pixels too many are squeezed in."""
    return tuple(max(1, -(-(size * TILE / tile - 2) // TILE).__trunc__()) for size in box[2:])


@dataclass(frozen=True)
class FitGeometry:
    """World-pixel drawing, padded tile frame and draw origin, calculated together."""

    draw: tuple[int, int]
    frame: tuple[int, int]
    offset: tuple[int, int]


def fit_geometry(thing: dict[str, Any], source_tile: int) -> FitGeometry:
    """An explicit item tile fits proportionally; untouched definitions keep their old frame.

    source_tile is the source grid, not the item's intended world size. Callers must not
    choose a frame with in_tiles() and then independently clamp the drawing to that frame.
    """
    tile = thing.get("tile", source_tile)
    draw = tuple(max(1, round(size * TILE / tile)) for size in thing["at"][2:])
    if "tile" in thing:
        frame = tuple(((size + TILE - 1) // TILE) * TILE for size in draw)
    else:
        frame = tuple(size * TILE for size in in_tiles(thing["at"], tile))
        draw = tuple(min(size, bound) for size, bound in zip(draw, frame))
    top = frame[1] - draw[1]
    if thing.get("stands") in ("flat", "wall") and thing.get("hangs") != "door":
        top //= 2
    left = (frame[0] - draw[0]) // 2
    if thing.get("mirrored"):
        left = frame[0] - draw[0] - left
    return FitGeometry(draw, frame, (left, top))


def suggestion(image: Image.Image, thing: dict[str, Any], tile: int) -> dict[str, Any] | None:
    """What it could be besides, for a person to say yes or no to: ground, or a thing that is dragged
    to size. Nothing is made of it before that."""
    own = thing.get("tile", tile)
    maybe = find_repeats.suggested(image, tuple(thing["at"]), own)
    if not maybe or (maybe.get("ground") and own != tile):
        return None
    if stretch := maybe.get("stretch"):
        x, y, w, h = maybe["at"]
        size = (w * TILE // own, h * TILE // own)
        picture = resized(image.crop((x, y, x + w, y + h)), size)
        under = standing({"stands": thing.get("stands", "floor")}, picture)["collision"]
        for way in [way for way in stretch if not repeats_whole(way, stretch[way], size, under)]:
            del stretch[way]
        if not stretch:
            return None
    return maybe


def repeats_whole(way: str, how: dict[str, Any], size: tuple[int, int], under: Any) -> bool:
    """Whether it stands on all that repeats or on none of it, as src/stretch.ts asks."""
    if under == "none":
        return True
    first, last = how.get("ends", [1, 1])
    long = size[way == "down"] // TILE
    if way == "down":
        foot = range(long - under["rows"], long)
    else:
        foot = range(under["x"], under["x"] + under["width"])
    return len({at in foot for at in range(first, long - last)}) == 1


def with_suggestions(image: Image.Image, said: dict[str, Any]) -> int:
    """Adds them to each thing that nobody has answered for yet. How many there are."""
    count = 0
    for thing in said["things"]:
        if thing.get("skip") or {"maybe", "stretch", "solid", "hangs"} & set(thing):
            continue
        if maybe := suggestion(image, thing, said["tile"]):
            thing["maybe"] = maybe
            count += 1
    return count


def guess(image: Image.Image, path: Path, said: dict[str, Any]) -> dict[str, Any]:
    """What seems to be on it."""
    rpg_maker = cut.rpg_maker_kind(image, path)
    tile = said.get("tile") or (
        cut.rpg_maker_tile(image) if rpg_maker else cut.tile_size(image, path.stem)
    )
    if tile not in cut.SIZES:
        rpg_maker, tile = None, cut.tile_size(image, path.stem)
    joining: list[dict[str, Any]] = []
    taken: list[cut.Box] = []
    faces: list[dict[str, Any]] = []
    if rpg_maker:
        # A sheet of walls has under each block, which is the top of a wall, two rows of its face.
        step = 5 if rpg_maker == "walls" else 3
        for y in range(0, image.height, step * tile):
            for x in range(0, image.width, 2 * tile):
                block = image.crop((x, y, x + 2 * tile, y + 3 * tile))
                taken.append((x, y, 2 * tile, 3 * tile))
                if block.getchannel("A").getbbox():
                    joining.append({"block": [x, y]})
                face = (x, y + 3 * tile, 2 * tile, 2 * tile)
                if step == 5:
                    taken.append(face)
                    if (
                        image.crop((x, face[1], x + face[2], face[1] + face[3]))
                        .getchannel("A")
                        .getbbox()
                    ):
                        faces.append({"face": [x, face[1]]})
    else:
        for tiles in cut.joining_on(image, tile):
            by_corners: dict[str, list[list[int]]] = {}
            for (x, y), corners in sorted(tiles.items(), key=lambda at: (at[1], at[0])):
                by_corners.setdefault(corners, []).append([x, y])
                taken.append((x, y, tile, tile))
            joining.append({"tiles": by_corners})
    things, grounds = [], []
    parts = [0]
    for box in cut.things_on(image, tile, taken):
        x, y, w, h = box
        whole = not any(size % tile for size in box)
        if whole and image.crop((x, y, x + w, y + h)).getchannel("A").getextrema()[0] == 255:
            grounds.append({"at": list(box)})
            continue
        across, down = in_tiles(box, tile)
        if across > COLUMNS or down > MOST_ROWS:
            continue
        if parts[-1] + across * down > MOST_IN_PART:
            parts.append(0)
        parts[-1] += across * down
        scale = TILE / tile
        small = max(w, h) * scale < 20
        things.append(
            {
                "at": list(box),
                "stands": "small" if small else "floor",
                **({"part": len(parts)} if len(parts) > 1 else {}),
            }
        )

    found = {"tile": tile, "things": things, "grounds": grounds, "joining": joining + faces}
    with_suggestions(image, found)
    return found


def named(found: dict[str, Any], sheet: str, title: str) -> dict[str, Any]:
    """Each with an id of its own, which maps keep, and a name for people."""
    alone = sum(len(found[kind]) for kind in ("things", "grounds", "joining")) == 1

    def each(kind: str, word: str, called: str) -> list[dict[str, Any]]:
        return [
            {
                "id": f"{sheet}{word}_{number}",
                "name": title if alone else f"{title}{called} {number}",
                **one,
            }
            for number, one in enumerate(found[kind], 1)
        ]

    return {
        "tile": found["tile"],
        "things": each("things", "", ""),
        "grounds": each("grounds", "_GROUND", " ground"),
        "joining": each("joining", "_JOINING", " joining"),
    }


def title(sheet: Sheet) -> str:
    """What its things are called until somebody names them."""
    own = words(sheet.path.stem)
    if re.search(r"[^\W\d_]", own) or len(sheet.where.parts) == 1:
        return own
    return f"{words(sheet.path.parent.name)} {own}"


def is_box(value: Any, size: tuple[int, int]) -> bool:
    return (
        isinstance(value, list)
        and len(value) == 4
        and all(type(one) is int and one >= 0 for one in value)
        and min(value[2:]) > 0
        and value[0] + value[2] <= size[0]
        and value[1] + value[3] <= size[1]
    )


def mirrored_facing(thing: dict[str, Any]) -> str | None:
    """The way it faces in a mirror, for one that faces to a side."""
    other = {"left": "right", "right": "left"}
    parts = thing.get("facing", "").split("-")
    if not other.keys() & set(parts):
        return None
    return "-".join(other.get(part, part) for part in parts)


def with_mirrored(things: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """And each that says so a second time, seen in a mirror. `of` is the one it is drawn from."""
    out = []
    for thing in things:
        out.append(thing)
        if not thing.get("mirror"):
            continue
        other = {**thing, "id": f"{thing['id']}_MIRRORED", "facing": mirrored_facing(thing)}
        other["mirrored"] = True
        if thing.get("name"):
            other["name"] = f"{thing['name']}, mirrored"
        if thing.get("solid"):
            other["solid"] = [row[::-1] for row in thing["solid"]]
        if across := (thing.get("stretch") or {}).get("across"):
            ends = {"ends": across["ends"][::-1]} if "ends" in across else {}
            other["stretch"] = {**thing["stretch"], "across": {**across, **ends}}
        out.append(other)
    return out


def group_of(thing: dict[str, Any], there: set[str]) -> dict[str, str] | None:
    """What says which thing it is a look or a facing of (src/prop-groups.ts)."""
    if not thing.get("group"):
        return None
    said = {name: thing[name] for name in ("kind", "look", "facing") if name in thing}
    like = {"like": f"OWN_{thing['like']}"} if thing.get("like") in there else {}
    return {"name": thing["group"], **said, **like}


def check(sheet: Any, where: str, size: tuple[int, int]) -> None:
    """Says in words what is wrong with a file somebody changed."""

    def fail(why: str) -> None:
        raise DroppedArtError(f"{where}: {why}")

    if not isinstance(sheet, dict) or sheet.get("schemaVersion") != SHEET_SCHEMA:
        fail(f'it has no "schemaVersion": "{SHEET_SCHEMA}". Delete it to have it written again.')
    if not re.fullmatch(r"[A-Z0-9]+(?:_[A-Z0-9]+)*", str(sheet.get("id"))):
        fail('"id" is made of capital letters, numbers and "_".')
    if sheet.get("tile") not in cut.SIZES:
        fail(f'"tile" is one of {", ".join(map(str, cut.SIZES))}.')
    if "colors" in sheet and sheet["colors"] not in COLORS:
        fail(f'"colors" is one of {", ".join(COLORS)}.')
    tile = sheet["tile"]
    seen = set()
    for kind in ("things", "grounds", "joining", "roofs"):
        listed = sheet.get(kind, [])
        if not isinstance(listed, list) or not all(isinstance(one, dict) for one in listed):
            fail(f'"{kind}" has to be a list.')
        for one in listed:
            name = str(one.get("id"))
            if "surfaceHeight" in one and kind != "things":
                fail(f'{name}: "surfaceHeight" is only for a floor-standing thing.')
            if not re.fullmatch(r"[A-Z0-9]+(?:_[A-Z0-9]+)*", name) or name in seen:
                fail(f'each has an "id" of its own in capital letters, and {name} is not one.')
            if game_props.review.SEMANTIC_PLACEHOLDER_RE.search(name):
                fail(f'{name} can\'t be an "id": "S1" and "R1C1" are taken. Write another.')
            seen.add(name)
            if not isinstance(one.get("name", ""), str):
                fail(f'{name}: its "name" has to be words.')
            if kind != "joining" and not is_box(one.get("at"), size):
                fail(f'{name}: "at" is [left, top, width, height] in pixels, on the picture.')
            own = one.get("tile", tile)
            if type(own) is not int or not SMALLEST_TILE <= own <= LARGEST_TILE:
                fail(
                    f'{name}: its "tile" is a whole number from {SMALLEST_TILE} to {LARGEST_TILE}.'
                )
            if kind == "roofs":
                x, _, w, h = one["at"]
                if w < 3 * own or not own <= h <= MOST_ROOF_ROWS * own:
                    fail(
                        f"{name}: a roof is at least 3 tiles wide, and 1 to {MOST_ROOF_ROWS} high."
                    )
                middle = one.get("middle", [x + own])
                if (
                    not isinstance(middle, list)
                    or not 1 <= len(middle) <= COLUMNS - 2
                    or not all(type(at) is int and x <= at <= x + w - own for at in middle)
                ):
                    fail(
                        f'{name}: "middle" is where on the picture each of its middle tiles starts.'
                    )
            if kind == "things":
                if one.get("stands", "floor") not in STANDS:
                    fail(f'{name}: "stands" is one of {", ".join(STANDS)}.')
                geometry = fit_geometry(one, tile)
                across, down = (size // TILE for size in geometry.frame)
                if "surfaceHeight" in one and not (
                    type(one["surfaceHeight"]) is int
                    and 0 < one["surfaceHeight"] <= geometry.draw[1]
                    and one.get("stands", "floor") == "floor"
                ):
                    fail(f'{name}: "surfaceHeight" is a positive whole world-pixel height '
                         'above the base, within a floor-standing drawing.')
                if across > COLUMNS or down > MOST_ROWS:
                    fail(f"{name}: it is wider than {COLUMNS} tiles. Cut it in two.")
                solid = one.get("solid")
                if solid is not None and not (
                    isinstance(solid, list)
                    and 1 <= len(solid) <= down
                    and all(
                        isinstance(row, str) and re.fullmatch(rf"[#.]{{{across}}}", row)
                        for row in solid
                    )
                ):
                    fail(f'{name}: "solid" is 1 to {down} rows of {across} "#" or ".".')
                if one.get("stretch") and any(value % own for value in one["at"][2:]):
                    fail(
                        f'{name}: with "stretch" its "at" has to be whole tiles of {own} pixels, '
                        "clear edges too."
                    )
                if "hangs" in one and (one["hangs"] not in HANGS or one.get("stands") != "wall"):
                    fail(
                        f'{name}: "hangs" is one of {", ".join(HANGS)}, for a thing whose "stands" '
                        "is wall."
                    )
                for said in ("kind", "group", "look", "like"):
                    if said in one and not (isinstance(one[said], str) and one[said].strip()):
                        fail(f'{name}: its "{said}" has to be words.')
                if one.get("facing", "front") not in FACINGS:
                    fail(f'{name}: "facing" is one of {", ".join(FACINGS)}.')
                if one.get("mirror") and mirrored_facing(one) is None:
                    fail(f'{name}: only a thing that faces to a side can have a "mirror".')
                if one.get("maybe") and not (
                    isinstance(one["maybe"], dict) and is_box(one["maybe"].get("at"), size)
                ):
                    fail(f'{name}: its "maybe" is false, or what was suggested for it.')
                if type(one.get("part", 1)) is not int or one.get("part", 1) < 1:
                    fail(f'{name}: "part" is a number, and nothing you need to change.')
            if kind == "grounds" and any(value % tile for value in one["at"][2:]):
                fail(f"{name}: ground is whole tiles of {tile} pixels.")
            if kind == "grounds" and one["at"][2] > COLUMNS * tile:
                fail(f"{name}: it is wider than {COLUMNS} tiles. Cut it in two.")
            if kind == "joining":
                block, face, tiles = one.get("block"), one.get("face"), one.get("tiles")
                if face is not None:
                    if not is_box(
                        [*face, 2 * tile, 2 * tile] if isinstance(face, list) else None, size
                    ):
                        fail(f'{name}: "face" is [left, top] of two by two tiles.')
                    if one.get("repeat", "upper") not in ("upper", "lower"):
                        fail(f'{name}: "repeat" is upper or lower.')
                    if type(one.get("builds", True)) is not bool:
                        fail(f'{name}: "builds" is true or false.')
                elif block is not None:
                    if not is_box(
                        [*block, 2 * tile, 3 * tile] if isinstance(block, list) else None, size
                    ):
                        fail(f'{name}: "block" is [left, top] of two by three tiles.')
                elif not isinstance(tiles, dict) or not cut.NEEDED <= set(tiles) <= set(
                    cut.CORNERS
                ):
                    fail(
                        f'{name}: "tiles" says for each of {", ".join(sorted(cut.NEEDED))} where it is.'
                    )
                elif not all(
                    isinstance(places, list)
                    and places
                    and all(
                        is_box([*at, tile, tile] if isinstance(at, list) else None, size)
                        for at in places
                    )
                    for places in tiles.values()
                ):
                    fail(f'{name}: in "tiles", each place is [left, top] of a tile on the picture.')


class Sheet:
    def __init__(self, path: Path, root: Path, content: bytes):
        self.path, self.root = path, root
        self.where = path.relative_to(root)
        self.beside = path.with_name(f"{path.stem}{BESIDE}")
        self.hash = hashlib.sha256(content).hexdigest()
        with Image.open(io.BytesIO(content)) as image:
            if image.width * image.height > MOST_PIXELS:
                raise OSError(f"it is too large, with {image.width} by {image.height} pixels")
            self.image = cut.clear_background(image)
        self.small = cut.in_small(self.image)
        self.about = about(path.parent, root)
        self.said: dict[str, Any] = {}

    def is_copy_of(self, other: Sheet) -> bool:
        (w, h), (across, down) = self.image.size, other.image.size
        return w * down == across * h and cut.same_picture(self.small, other.small)


def read_sheets(root: Path, known: Path, say: list[str]) -> list[Sheet]:
    sheets: list[Sheet] = []
    first: dict[str, Sheet] = {}
    for path in sorted(root.rglob("*")):
        hidden = any(part.startswith((".", "__MACOSX")) for part in path.relative_to(root).parts)
        if hidden or not path.is_file():
            continue
        if path.suffix.lower() in OTHER_PICTURES:
            say.append(f"{path.relative_to(root)}: save it as .png to use it.")
        if path.suffix.lower() != ".png":
            continue
        try:
            sheet = Sheet(path, root, path.read_bytes())
        except (OSError, SyntaxError, Image.DecompressionBombError) as error:
            why = "it is no picture" if isinstance(error, UnidentifiedImageError) else error
            why = f"{path.relative_to(root)} could not be opened: {why}."
            # Without one that was used before, maps would lose what is on it.
            if path.with_name(f"{path.stem}{BESIDE}").exists():
                raise DroppedArtError(why) from error
            say.append(why)
            continue
        if sheet.hash in first:
            say.append(
                f"{sheet.where}: the same picture as {first[sheet.hash].where}, so it is left out."
            )
            continue
        twin = next((one for one in sheets if sheet.is_copy_of(one)), None)
        if twin and not (sheet.beside.exists() and twin.beside.exists()):
            # One with a file beside it stays. Of two new ones, the smaller is nearer to the size a
            # map draws it at.
            stays, goes = sorted(
                (sheet, twin), key=lambda one: (not one.beside.exists(), one.image.width)
            )
            say.append(f"{goes.where}: {stays.where} at another size, so it is left out.")
            if goes is sheet:
                continue
            sheets.remove(twin)
        first[sheet.hash] = sheet
        sheets.append(sheet)

    # A file that was left behind when its picture was moved goes after it.
    lost: dict[str, Path] = {}
    pictures = {sheet.beside for sheet in sheets}
    for path in sorted(root.rglob(f"*{BESIDE}")):
        if path in pictures:
            continue
        found = read_json(path, root)
        if isinstance(found, dict) and found.get("schemaVersion") == SHEET_SCHEMA:
            lost[str(found.get("picture"))] = path
    fresh = []
    for sheet in sheets:
        if not sheet.beside.exists() and sheet.hash in lost:
            lost.pop(sheet.hash).rename(sheet.beside)
            say.append(f"{sheet.where}: it was moved, and keeps its names.")
        if sheet.beside.exists():
            sheet.said = read_json(sheet.beside, root)
            check(sheet.said, str(sheet.beside.relative_to(root)), sheet.image.size)
            if sheet.said.get("picture") != sheet.hash:
                say.append(
                    f"{sheet.where}: the picture has changed. What was on it keeps its place; delete "
                    f"{sheet.beside.name} to have it looked at afresh."
                )
                sheet.said["picture"] = sheet.hash
                write_sheet(sheet.beside, sheet.said)
        else:
            fresh.append(sheet)
    for picture, path in lost.items():
        # The same picture somewhere else is said above.
        if picture in first:
            continue
        say.append(f"{path.relative_to(root)}: its picture is gone, and so are its props.")

    ids = {sheet.said["id"]: sheet for sheet in sheets if sheet.said}
    if len(ids) < sum(bool(sheet.said) for sheet in sheets):
        raise DroppedArtError('Two files beside pictures have the same "id". Delete the newer one.')
    # Looking at a picture takes a few seconds, so several are looked at together.
    asked = [sheet for sheet in fresh if not (known / f"{sheet.hash}.json").is_file()]
    guesses: dict[Path, dict[str, Any]] = {}
    if asked:
        with ProcessPoolExecutor() as pool:
            found_on = pool.map(guess, *zip(*((one.image, one.path, one.about) for one in asked)))
            guesses = {one.path: found for one, found in zip(asked, found_on)}
    for sheet in fresh:
        described = known / f"{sheet.hash}.json"
        own = sheet_id(sheet.path.stem)
        name, more = own, 1
        if name in ids and sheet.path.parent != root:
            name = f"{sheet_id(sheet.path.parent.name)}_{own}"
        while name in ids:
            more += 1
            name = f"{own}_{more}X"
        if described.is_file():
            found = read_json(described, known)
            check(found, described.name, sheet.image.size)
            if found["id"] in ids:
                raise DroppedArtError(
                    f'{sheet.where}: the "id" {found["id"]} is taken by another sheet.'
                )
            sheet.said = {**found, "picture": sheet.hash}
        else:
            sheet.said = {
                "schemaVersion": SHEET_SCHEMA,
                "id": name,
                "picture": sheet.hash,
                **named(guesses[sheet.path], name, title(sheet)),
            }
        ids[sheet.said["id"]] = sheet
        write_sheet(sheet.beside, sheet.said)
        counts = [
            (len(sheet.said.get(kind, [])), kind) for kind in ("things", "grounds", "joining")
        ]
        parts = {
            "things": ("thing", "things"),
            "grounds": ("piece of ground", "pieces of ground"),
            "joining": ("ground that joins up", "grounds that join up"),
        }
        found = ", ".join(f"{count} {parts[kind][count > 1]}" for count, kind in counts if count)
        if maybe := sum(bool(thing.get("maybe")) for thing in sheet.said.get("things", [])):
            found += f". {maybe} could be ground or dragged to size: say so in look.html"
        say.append(f"{sheet.where}: new, with {found or 'nothing found on it'}.")
    return sheets


# ---- what the engine takes ----


def resized(picture: Image.Image, size: tuple[int, int]) -> Image.Image:
    """Whole pixels, either there or not, as the rest of a map is drawn."""
    if picture.size == size:
        return picture
    if size[0] % picture.width == 0 and size[1] % picture.height == 0:
        return picture.resize(size, Image.Resampling.NEAREST)
    small = picture.convert("RGBa").resize(size, Image.Resampling.BOX).convert("RGBA")
    # What was only half clear before, such as a shadow, stays so.
    alpha = small.getchannel("A")
    if set(picture.getchannel("A").getdata()) <= {0, 255}:
        small.putalpha(alpha.point(lambda value: 255 if value >= 128 else 0))
    return small


def doubled(picture: Image.Image) -> Image.Image:
    """Twice as large, with a slanting edge in steps half as large (Scale2x)."""
    wide, high = picture.size
    old, out = picture.load(), Image.new("RGBA", (wide * 2, high * 2))
    new = out.load()
    for y in range(high):
        for x in range(wide):
            here = old[x, y]
            up, down = old[x, max(0, y - 1)], old[x, min(high - 1, y + 1)]
            left, right = old[max(0, x - 1), y], old[min(wide - 1, x + 1), y]
            turns = up != down and left != right
            new[2 * x, 2 * y] = left if turns and left == up else here
            new[2 * x + 1, 2 * y] = right if turns and right == up else here
            new[2 * x, 2 * y + 1] = left if turns and left == down else here
            new[2 * x + 1, 2 * y + 1] = right if turns and right == down else here
    return out


def on_tiles(sheet: Sheet, thing: dict[str, Any]) -> Image.Image:
    """The thing as it stands on whole tiles of a map: in the middle, with its foot at the bottom."""
    x, y, w, h = thing["at"]
    geometry = fit_geometry(thing, sheet.said["tile"])
    picture = sheet.image.crop((x, y, x + w, y + h))
    size = geometry.draw
    while "tile" in thing and picture.width < size[0]:
        picture = doubled(picture)
    picture = resized(picture, size)
    if thing.get("mirrored"):
        picture = picture.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    out = Image.new("RGBA", geometry.frame)
    out.paste(picture, geometry.offset)
    return out


def in_sheets(pictures: dict[str, Image.Image]) -> list[dict[str, Image.Image]]:
    """In as many lots as keep each on one sheet. Most often that is one."""
    lots: list[dict[str, Image.Image]] = [{}]
    held = 0
    for name, picture in pictures.items():
        tiles = picture.width * picture.height // TILE**2
        if lots[-1] and held + tiles > MOST_IN_PART:
            lots.append({})
            held = 0
        lots[-1][name] = picture
        held += tiles
    return lots


def standing(thing: dict[str, Any], picture: Image.Image) -> dict[str, Any]:
    """What of it people bump into."""
    stands = thing.get("stands", "floor")
    if thing.get("solid"):
        return {"solid": thing["solid"]}
    if stands != "floor":
        return {"collision": "none"}
    foot = picture.crop((0, picture.height - TILE // 2, picture.width, picture.height))
    mask = cut.solid_mask(foot)
    under = [
        column
        for column in range(picture.width // TILE)
        if sum(mask.crop((column * TILE, 0, (column + 1) * TILE, mask.height)).histogram()[1:]) > 60
    ]
    if not under:
        return {"collision": {"x": 0, "width": picture.width // TILE, "rows": 1}}
    return {"collision": {"x": under[0], "width": under[-1] - under[0] + 1, "rows": 1}}


KINDS = {
    "floor": ("prop", ["floor", "soil"], ["freestanding"]),
    "small": ("prop", ["floor", "soil"], ["freestanding"]),
    "flat": ("ground-decal", ["floor", "soil"], ["decal"]),
    "wall": ("wall-mount", ["wall"], ["structure"]),
}


def joined_tiles(
    sheet: Sheet, joining: dict[str, Any]
) -> tuple[str, list[tuple[str, Image.Image]]]:
    """The tiles of ground that joins up, and what they are told apart by: what is `around` a tile
    where it fills whole ones, as in RPG Maker, and else its `corners`."""
    tile = sheet.said["tile"]

    def at(x: int, y: int, w: int = tile, h: int = tile) -> Image.Image:
        return sheet.image.crop((x, y, x + w, y + h))

    if "block" in joining:
        made = cut.from_rpg_maker(at(*joining["block"], 2 * tile, 3 * tile), tile)
        return "around", [(name, resized(one, (TILE, TILE))) for name, one in made.items()]
    if "face" in joining:
        made = cut.wall_from_rpg_maker(
            at(*joining["face"], 2 * tile, 2 * tile), tile, joining.get("repeat")
        )
        return "around", [(name, resized(one, (TILE, TILE))) for name, one in made.items()]
    out = [
        (corners, at(*place)) for corners, places in joining["tiles"].items() for place in places
    ]
    first = {}
    for corners, picture in out:
        first.setdefault(corners, picture)
    # Few artists draw the two where the ground meets at a point: a quarter each of four others.
    half = tile // 2
    for corners, of in (
        ("0101", ("0100", "0100", "0001", "0001")),
        ("1010", ("1000", "1000", "0010", "0010")),
    ):
        if corners in first:
            continue
        picture = Image.new("RGBA", (tile, tile))
        for name, place in zip(of, ((0, 0), (half, 0), (0, half), (half, half))):
            box = (*place, place[0] + half, place[1] + half)
            picture.paste(first[name].crop(box), place)
        out.append((corners, picture))
    return "corners", sorted(
        ((name, resized(one, (TILE, TILE))) for name, one in out if name != "0000"),
        key=lambda one: one[0],
    )


def roof_tiles(sheet: Sheet, roof: dict[str, Any]) -> Image.Image:
    """The front slope of a roof: its left end, the tiles of its middle, and its right end. Its
    lowest row goes over the top of the wall, and has only the few pixels that hang there."""
    x, y, w, h = roof["at"]
    tile = roof.get("tile", sheet.said["tile"])
    middle = roof.get("middle") or range(x + tile, x + w - 2 * tile + 1, tile)
    starts = [x, *list(middle)[: COLUMNS - 2], x + w - tile]
    hangs = h % tile if 0 < h % tile <= tile // 2 else tile // 4
    rows = -(-(h - hangs) // tile)
    out = Image.new("RGBA", (len(starts) * tile, (rows + 1) * tile))
    for column, left in enumerate(starts):
        strip = sheet.image.crop((left, y, left + tile, y + h))
        out.paste(strip, (column * tile, rows * tile + hangs - h))
    size = (len(starts) * TILE, (rows + 1) * TILE)
    while "tile" in roof and out.width < size[0]:
        out = doubled(out)
    return resized(out, size)


def categories(sheets: list[Sheet], root: Path) -> tuple[dict[str, str], list[dict[str, str]]]:
    """The shelf of the map maker that each top folder is, and those the engine doesn't have."""
    engine = author.load_json(game_props.DEFINITION)["categories"]
    known = {
        slug(name): one["id"]
        for one in engine
        for name in (one["label"], one["id"].removeprefix("mt-"))
    }
    shelves, own = {}, {}
    for sheet in sheets:
        top = sheet.where.parts[0] if len(sheet.where.parts) > 1 else ""
        if top in shelves:
            continue
        if slug(top) in known and top:
            shelves[top] = known[slug(top)]
            continue
        label = about(root / top, root).get("label") if top else None
        shelf = f"mt-own-{slug(top) if top else 'dropped-art'}"
        shelves[top] = shelf
        own[shelf] = {
            "id": shelf,
            "label": str(label or (words(top) if top else "Dropped art")),
            "description": "From the dropped-art folder.",
        }
    return shelves, list(own.values())


def _prepare(sheets: list[Sheet], root: Path, repo: Path) -> bool:
    """The shared import-output generator. Return whether props were made."""
    target = repo / "games" / GAME
    props, assets = target / "props", target / "assets"
    shutil.rmtree(assets, ignore_errors=True)
    shutil.rmtree(props, ignore_errors=True)
    props.mkdir(parents=True)
    if not sheets:
        return False
    shelves, own = categories(sheets, root)
    engine = author.load_json(game_props.DEFINITION)["categories"]
    shelf_names = {one["id"]: one["label"] for one in [*engine, *own]}
    sources, grounds, entries = [], [], {}
    pieces: dict[str, list[str]] = {}
    folders: dict[tuple[str, ...], str] = {}
    there = {
        thing["id"]
        for sheet in sheets
        if not sheet.said.get("skip")
        for thing in sheet.said.get("things", [])
        if not thing.get("skip")
    }
    for sheet in sheets:
        said = sheet.said
        if said.get("skip"):
            continue
        inside = sheet.where.parts[:-1]
        if inside not in folders:
            folder = f"own-{slug('-'.join(inside))}" if inside else "own-art"
            taken = folder in folders.values()
            folders[inside] = f"{folder}-{len(folders)}x" if taken else folder
        folder = folders[inside]
        name = said["id"].lower().replace("_", "-")
        shelf = shelves[inside[0] if inside else ""]
        by = str(sheet.about.get("by") or "an artist who isn't named here")
        origin = sheet.about.get("from")
        license_name = str(sheet.about.get("license") or "")
        elected = license_name if license_name in LICENSES else "custom-no-redistribution"
        (assets / folder).mkdir(parents=True, exist_ok=True)
        (assets / folder / "CREDITS.txt").write_text(
            f"Made by: {by}\nFrom: {origin or 'not said'}\nLicense: {license_name or 'not said'}\n",
            encoding="utf-8",
        )
        entries[folder] = {
            "folder": folder,
            "title": ", ".join([shelf_names[shelf], *map(words, inside[1:])]),
            "vendor": by,
            "originUrls": [str(origin or "Not said")],
            "license": [elected],
            "electedLicense": elected,
            "licenseEvidence": "CREDITS.txt",
            "shippable": True,
            "committable": False,
            "camera": "lpc",
            "categories": ["props"],
            "wang": "none",
            "status": "active-lpc",
            "utilized": True,
            "authors": [by],
            "creditsFile": "CREDITS.txt",
        }
        colors = COLORS[said.get("colors") or sheet.about.get("colors") or "fit"]
        rights = f"{by} ({license_name or 'license not said'})"
        tags = sorted({slug(part) for part in inside[1:]})
        parts: dict[int, list[dict[str, Any]]] = {}
        for thing in with_mirrored(said.get("things", [])):
            if not thing.get("skip"):
                parts.setdefault(thing.get("part", 1), []).append(thing)
        lots = []
        for part, things in sorted(parts.items()):
            pictures = {thing["id"]: on_tiles(sheet, thing) for thing in things}
            drawn = {one: picture for one, picture in pictures.items() if picture.getbbox()}
            for more, lot in enumerate(in_sheets(drawn), 1):
                key = f"authored-own-{name}" + (f"-part{part}" if part > 1 else "")
                lots.append((key + (f"-more{more}" if more > 1 else ""), things, lot))
        for key, things, pictures in lots:
            if not pictures:
                continue
            raw = Image.new(
                "RGBA",
                (
                    max(one.width for one in pictures.values()),
                    sum(one.height for one in pictures.values()),
                ),
            )
            prefabs, y = {}, 0
            for thing in things:
                picture = pictures.get(thing["id"])
                if picture is None:
                    continue
                raw.paste(picture, (0, y))
                kind, terrain, anchors = KINDS[thing.get("stands", "floor")]
                prefabs[f"OWN_{thing['id']}"] = {
                    "rect": [0, y, *picture.size],
                    "label": thing.get("name") or words(thing["id"].lower()),
                    "class": kind,
                    "category": shelf,
                    "tags": tags,
                    "semanticRoles": ["settlement-decor"],
                    "zoneTags": ["exterior", "interior"],
                    "terrainTags": terrain,
                    "placementAnchors": anchors,
                    **standing(thing, picture),
                    **({"surfaceHeight": thing["surfaceHeight"]} if "surfaceHeight" in thing else {}),
                    **({"stretch": thing["stretch"]} if thing.get("stretch") else {}),
                    **({"group": group} if (group := group_of(thing, there)) else {}),
                }
                if thing.get("hangs"):
                    pieces.setdefault(HANGS[thing["hangs"]], []).append(f"OWN_{thing['id']}")
                y += picture.height
            path = assets / folder / f"{key}.png"
            raw.save(path)
            sources.append(
                {
                    "key": key,
                    "title": words(sheet.path.stem),
                    "path": path.relative_to(repo).as_posix(),
                    "keepFrame": True,
                    "promotion": {
                        "folder": folder,
                        "packName": f"props-{key}",
                        "retone": colors,
                        "copyright": rights,
                    },
                    "prefabs": prefabs,
                }
            )
        grounds += ground_sheets(sheet, folder, name, colors, rights, assets, shelf_names[shelf])
    write = lambda file, content: (props / file).write_bytes(game_props.rendered(content))
    used = {record["promotion"]["folder"] for record in sources} | {
        one["image"].split("/")[0] for one in grounds
    }
    write("catalog.json", {
        "schemaVersion": "game-prop-catalog@1",
        "entries": [entry for folder, entry in sorted(entries.items()) if folder in used],
    })  # fmt: skip
    if grounds:
        write("grounds.json", {"schemaVersion": "game-ground-sheets@1", "sheets": grounds})
    if not sources:
        return False
    if pieces:
        write("pieces.json", {"schemaVersion": "game-prop-pieces@1", **pieces})
    used_shelves = {one["category"] for record in sources for one in record["prefabs"].values()}
    write("regions.json", {
        "schemaVersion": "authored-prop-regions@1",
        "categories": [one for one in own if one["id"] in used_shelves],
        "sources": sources,
    })  # fmt: skip
    return True


def prepare(sheets: list[Sheet], root: Path, repo: Path) -> bool:
    """Replace generated import inputs in an unapproved output tree; never write approvals."""
    approval = repo / "games" / GAME / "props" / "approvals.json"
    if approval.exists() or approval.is_symlink():
        raise DroppedArtError("Preparation cannot replace an approval file. Use a new isolated output folder.")
    return _prepare(sheets, root, repo)


def make(sheets: list[Sheet], root: Path, repo: Path) -> None:
    """The existing dropped-art build, including its legacy approval handoff."""
    if not _prepare(sheets, root, repo):
        return
    props = repo / "games" / GAME / "props"
    # Whoever put them in the folder has looked at them. Staff still let them in one by one.
    approvals = game_props.pending(game_props.Files(GAME, repo))
    (props / "approvals.json").write_bytes(game_props.rendered({
        "schemaVersion": author.APPROVALS_SCHEMA,
        "reviews": {GAME: {"reviewedAt": "2000-01-01T00:00:00+00:00"}},
        "approvals": {name: {**one, "reviewReference": GAME} for name, one in approvals.items()},
    }))  # fmt: skip


def is_whole(tiles: list[tuple[str, Image.Image]]) -> bool:
    """Whether they can be the roof of a building: nothing in them is clear, and it isn't the black
    that stands for the inside of a wall."""
    middle = next(one for around, one in tiles if around == "11111111").convert("RGB")
    is_dark = max(high for _, high in middle.getextrema()) < 48
    clear = any(one.convert("RGBA").getchannel("A").getextrema()[0] < 255 for _, one in tiles)
    return not clear and not is_dark


def ground_sheets(
    sheet: Sheet, folder: str, name: str, colors: str, rights: str, assets: Path, shelf: str
) -> list[dict[str, Any]]:
    """The ground on a picture, on as many sheets as it takes."""
    tile = sheet.said["tile"]
    blocks: list[tuple[str, dict[str, Any], Any]] = []
    for one in sheet.said.get("grounds", []):
        if not one.get("skip"):
            x, y, w, h = one["at"]
            size = (w * TILE // tile, h * TILE // tile)
            blocks.append(("ground", one, resized(sheet.image.crop((x, y, x + w, y + h)), size)))
    for one in sheet.said.get("joining", []):
        if not one.get("skip"):
            blocks.append(("joining", one, joined_tiles(sheet, one)))
    for one in sheet.said.get("roofs", []):
        if not one.get("skip"):
            blocks.append(("roofs", one, roof_tiles(sheet, one)))
    out: list[dict[str, Any]] = []
    placed: list[tuple[Image.Image, int, int]] = []
    row = 0
    joined = {f"OWN_{one['id']}": made for kind, one, made in blocks if kind == "joining"}
    listed: dict[str, dict[str, Any]] = {"ground": {}, "joining": {}, "roofs": {}}

    def finish() -> None:
        nonlocal placed, row, listed
        if not placed:
            return
        number = len(out) + 1
        key = f"props-ground-own-{name}" + (f"-part{number}" if number > 1 else "")
        picture = Image.new("RGBA", (COLUMNS * TILE, row * TILE))
        for one, x, y in placed:
            picture.paste(one, (x * TILE, y * TILE))
        picture.save(assets / folder / f"{key}.png")
        out.append(
            {
                "image": f"{folder}/{key}.png",
                "packName": key,
                "shelf": shelf,
                "retone": colors,
                "copyright": rights,
                "columns": COLUMNS,
                "rows": row,
                "grounds": listed["ground"],
                **{kind: listed[kind] for kind in ("joining", "roofs") if listed[kind]},
            }
        )
        placed, row, listed = [], 0, {"ground": {}, "joining": {}, "roofs": {}}

    for kind, one, picture in blocks:
        rows = -(-len(picture[1]) // COLUMNS) if kind == "joining" else picture.height // TILE
        if row + rows > MOST_ROWS:
            finish()
        label = one.get("name") or words(one["id"].lower())
        if kind != "joining":
            placed.append((picture, 0, row))
            place = {"x": 0, "y": row, "w": picture.width // TILE, "h": rows}
            listed[kind][f"OWN_{one['id']}"] = {**place, "label": label}
        else:
            tiles = []
            by, pictures = picture
            for number, (which, small) in enumerate(pictures):
                x, y = number % COLUMNS, row + number // COLUMNS
                placed.append((small, x, y))
                tiles.append({"x": x, "y": y, by: which})
            listed[kind][f"OWN_{one['id']}"] = {
                "label": label,
                **({"builds": True} if "face" in one and one.get("builds", True) else {}),
                **({"covers": True} if "block" in one and is_whole(pictures) else {}),
                "tiles": tiles,
            }
        row += rows
    finish()
    bent = [
        (thing, kind, joined[thing], made)
        for made in list(out)
        for thing, ground in made.get("joining", {}).items()
        for kind, needs in (("walls", "builds"), ("roofs", "covers"))
        if ground.get(needs)
    ]
    ranges = {
        made["image"]: tone_range(Image.open(assets / made["image"]))
        for made in ([whole for *_, whole in bent] if colors == "oklab" else [])
    }
    for number, (thing, kind, (_, tiles), whole) in enumerate(bent, 1):
        # The same colors as the sheet it is a part of, which are fitted by its darkest and lightest.
        same = {"toneRange": ranges[whole["image"]]} if ranges else {}
        key = f"props-corners-own-{name}-{number}"
        corners = corner_sheet(kind, dict(tiles))
        corners.save(assets / folder / f"{key}.png")
        out.append(
            {
                "image": f"{folder}/{key}.png",
                "packName": key,
                "retone": colors,
                **same,
                "copyright": rights,
                "columns": corners.width // TILE,
                "rows": corners.height // TILE,
                "grounds": {},
                "bent": {kind: {thing: 0}},
            }
        )
        if kind != "walls":
            continue
        key = f"props-damage-own-{name}-{number}"
        damage = damage_sheet(dict(tiles))
        damage.save(assets / folder / f"{key}.png")
        out.append(
            {
                "image": f"{folder}/{key}.png",
                "packName": key,
                "retone": colors,
                **same,
                "copyright": rights,
                "columns": damage.width // TILE,
                "rows": damage.height // TILE,
                "grounds": {},
                "broken": {thing: 0},
            }
        )
    return out


def suggest(folder: Path) -> int:
    """Looks again at sheets that have a file already, for what could be ground or dragged to size."""
    for beside in sorted(folder.rglob(f"*{BESIDE}")):
        said = read_json(beside, folder)
        picture = beside.with_name(beside.name.removesuffix(BESIDE) + ".png")
        if said.get("skip") or not said.get("things") or not picture.is_file():
            continue
        with Image.open(picture) as image:
            count = with_suggestions(cut.clear_background(image), said)
        if count:
            write_sheet(beside, said)
            print(f"{beside.relative_to(folder)}: {count} could be ground or dragged to size.")
    return 0


def tone_range(picture: Image.Image) -> list[float]:
    """How dark and how light a sheet is, as `toneRangeOf` in src/process-assets.ts measures it."""
    colors = picture.convert("RGBA").getcolors(picture.width * picture.height) or []
    seen: list[tuple[float, int]] = []
    for count, (*color, alpha) in colors:
        if alpha < 8:
            continue
        r, g, b = (
            c / 255 / 12.92 if c / 255 <= 0.04045 else ((c / 255 + 0.055) / 1.055) ** 2.4
            for c in color
        )
        light = (
            0.2104542553 * (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3)
            + 0.793617785 * (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3)
            - 0.0040720468 * (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3)
        )
        seen.append((light, count))
    seen.sort()
    total = sum(count for _, count in seen)

    def at(share: float) -> float:
        left = int(share * (total - 1))
        for light, count in seen:
            if left < count:
                return round(light, 5)
            left -= count
        return 0

    return [at(0.02), at(0.98)]


def damage_sheet(tiles: dict[str, Image.Image]) -> Image.Image:
    """The pieces of a wall where it is damaged."""
    around = {"f": "11110001", "t": "00011111", "m": "11111111"}
    return broken_walls.own_sheet(lambda kind: tiles[around[kind]].convert("RGBA"))


def corner_sheet(kind: str, tiles: dict[str, Image.Image]) -> Image.Image:
    """The pieces for corners of flat blocks that are cut off or round, in a wall or a flat roof."""

    def tile(north: bool, east: bool, south: bool, west: bool) -> Image.Image:
        sides = (north, east, south, west)
        on = [str(int(side)) for side in sides]
        # Each corner before the side it leads to.
        between = [str(int(sides[at - 1] and sides[at])) for at in range(4)]
        return tiles["".join(a + b for a, b in zip(between, on))].convert("RGBA")

    if kind == "roofs":
        return bent_walls.bent_roof(
            lambda side: tile(*(side != edge for edge in ("north", "east", "south", "west")))
        )
    return bent_walls.bent_wall(
        lambda row, end: tile(row in "fm", end != "east", row in "tm", end != "west")
    )


def main() -> int:
    args = sys.argv[1:]
    if len(args) == 2 and args[0] == "--suggest":
        return suggest(Path(args[1]))
    if args not in ([], ["--prepare-only"]):
        print("Use no arguments, --prepare-only, or --suggest FOLDER.", file=sys.stderr)
        return 2
    repo = game_props.review.REPO
    root = repo / GAME
    say: list[str] = []
    try:
        if not root.is_dir():
            raise DroppedArtError(f"There is no {GAME} folder.")
        unpack(root, say)
        sheets = read_sheets(root, PKG / "known-sheets", say)
        if args == ["--prepare-only"]:
            prepare(sheets, root, repo)
        else:
            make(sheets, root, repo)
    except (DroppedArtError, OSError, ValueError) as error:
        print("\n".join([*say, str(error)]), file=sys.stderr)
        return 1
    print("\n".join(say))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
