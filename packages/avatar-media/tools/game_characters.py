#!/usr/bin/env python3
"""Makes the list of the character parts a game brings itself. docs/art.md says how to use it.

    python3 packages/avatar-media/tools/game_characters.py <game> [--check]
    python3 packages/avatar-media/tools/game_characters.py <game> --pending
    python3 packages/avatar-media/tools/game_characters.py <game> --picture <file.png>

It reads games/<game>/characters/parts.json and the sheets beside it, and writes
catalog.json with everything approvals.json lets in. `--check` writes nothing and fails when
that file is out of date. `--pending` prints the approval each new or changed part, skin and
build needs, for a person who has looked at it to put in approvals.json. No tool writes that
file. `--picture` draws them all, for that person to look at.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import game_parts  # noqa: E402
import lpc2woka  # noqa: E402

REPO = Path(__file__).resolve().parents[3]
LIBRARY = REPO / "packages" / "avatar-media" / "generated" / "lpc-catalog.json"
PARTS_SCHEMA = "game-character-parts@1"
GAME_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
NAME_RE = re.compile(r"^[a-z0-9]+(?:_[a-z0-9]+)*$")
FOLDER_RE = re.compile(r"^[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*$")
COLOR_RE = re.compile(r"^[A-Za-z0-9]+(?:[ _-][A-Za-z0-9]+)*$")
SHADE_RE = re.compile(r"^#[0-9a-f]{6}$")
ADULTS = ["male", "female", "muscular", "pregnant", "teen"]
BODIES = [*ADULTS, "child"]
MOVES = ("head", "trunk", "limbs")
FOLLOWS_SKIN = "skin"
BUILD = "build"
MOVE_SIZES = {
    "walk": (576, 256),
    **{name: (frames * 64, 256 if turns else 64) for name, frames, turns in lpc2woka.MOVES},
}


class PartsError(ValueError):
    """Something in the game's files that its maker has to change."""


def need(is_right: object, message: str) -> None:
    if not is_right:
        raise PartsError(message)


def rendered(document: Any) -> bytes:
    return (json.dumps(document, indent=1, ensure_ascii=False, sort_keys=True) + "\n").encode()


def load(path: Path) -> dict:
    try:
        document = json.loads(path.read_bytes())
    except FileNotFoundError as error:
        raise PartsError(f"{path} is missing") from error
    except (UnicodeError, json.JSONDecodeError) as error:
        raise PartsError(f"{path} is not JSON: {error}") from error
    need(isinstance(document, dict), f"{path} is not an object")
    return document


def only(record: Any, name: str, required: set[str], optional: set[str] = frozenset()) -> dict:
    need(isinstance(record, dict), f"{name}: has to be an object")
    missing, extra = required - set(record), set(record) - required - optional
    need(not missing, f"{name}: {', '.join(sorted(missing))} missing")
    need(not extra, f"{name}: doesn't know {', '.join(sorted(extra))}")
    return record


def words(value: Any, name: str) -> list[str]:
    need(
        isinstance(value, list) and all(isinstance(one, str) and one for one in value),
        f"{name}: has to be a list of words",
    )
    return value


def text(value: Any, name: str) -> str:
    need(isinstance(value, str) and value.strip(), f"{name}: has to be a text")
    return value


def main_color(path: Path) -> str | None:
    """The color most of a sheet has, leaving out its outlines, as sample-swatches.py finds it."""
    image = Image.open(path).convert("RGBA")
    best = None
    for count, (red, green, blue, alpha) in image.getcolors(image.width * image.height) or []:
        if alpha >= 250 and (red * 77 + green * 150 + blue * 29) >> 8 >= 40:
            best = max(best or (0, ""), (count, f"#{red:02x}{green:02x}{blue:02x}"))
    return best and best[1]


class Game:
    def __init__(self, game: str, repo: Path = REPO, library: Path = LIBRARY):
        need(GAME_RE.fullmatch(game), f"{game!r} cannot be the folder of a game")
        self.folder = repo / "games" / game / "characters"
        self.sheets = self.folder / "sheets"
        self.prefix = game.replace("-", "_") + "_"
        need(library.is_file(), f"{library} is missing. Run scripts/get-character-parts.sh first")
        self.library = load(library)
        self.parts = load(self.folder / "parts.json")
        only(
            self.parts,
            "parts.json",
            {"schemaVersion"},
            {"credits", "kinds", "skins", "builds", "parts"},
        )
        need(self.parts["schemaVersion"] == PARTS_SCHEMA, f"parts.json is not a {PARTS_SCHEMA} file")
        self.library_skins = self.library["items"]["body"]["variants"]
        self.used: set[str] = set()

    def section(self, name: str) -> dict:
        section = self.parts.get(name, {})
        need(isinstance(section, dict), f"{name}: has to be an object")
        return dict(sorted(section.items()))

    def own_name(self, name: str) -> None:
        need(
            NAME_RE.fullmatch(name) and name.startswith(self.prefix),
            f"{name}: names start with {self.prefix} and have only a-z, 0-9 and _",
        )
        need(name not in self.used, f"{name}: is there twice")
        need(
            name not in self.library["items"]
            and name not in self.library["categories"]
            and name not in self.library_skins,
            f"{name}: the library has something of that name",
        )
        self.used.add(name)

    # ── The lists ──

    def credits(self) -> dict[str, dict]:
        found = {}
        for name, record in self.section("credits").items():
            only(record, f"credits.{name}", {"authors", "licenses", "urls"}, {"notes"})
            need(record["urls"], f"credits.{name}: needs an address in urls")
            try:
                credit = {**record, "file": "all"}
                lpc2woka.validated_credit(credit, stem=f"credits.{name}", index=0)
            except lpc2woka.ProvenanceError as error:
                raise PartsError(str(error)) from error
            found[name] = record
        return found

    def kinds(self) -> dict[str, dict]:
        found = {}
        for name, record in self.section("kinds").items():
            self.own_name(name)
            only(record, name, {"label", "region", "z", "moves"})
            text(record["label"], f"{name}.label")
            regions = self.library["regions"]
            need(record["region"] in regions, f"{name}.region: is one of {', '.join(regions)}")
            need(record["moves"] in MOVES, f"{name}.moves: is one of {', '.join(MOVES)}")
            need(type(record["z"]) is int, f"{name}.z: has to be a whole number")
            found[name] = record
        return found

    def skins(self) -> dict[str, dict]:
        found = {}
        for name, record in self.section("skins").items():
            self.own_name(name)
            only(record, name, {"label", "shades"})
            text(record["label"], f"{name}.label")
            shades = words(record["shades"], f"{name}.shades")
            need(
                len(shades) == len(game_parts.LIGHT_SHADES)
                and all(SHADE_RE.fullmatch(shade) for shade in shades),
                f"{name}.shades: has to be six colors such as #99423c, from the outline to the "
                "highlight",
            )
            found[name] = record
        return found

    def builds(self) -> dict[str, dict]:
        found = {}
        limits = {**game_parts.BUILD_LIMITS, **game_parts.SIZE_LIMITS}
        for name, record in self.section("builds").items():
            self.own_name(name)
            only(record, name, {"name"}, {*limits, "onlyIfFits"})
            text(record["name"], f"{name}.name")
            for limb, (least, most) in limits.items():
                value = record.get(limb, least)
                need(
                    type(value) is int and least <= value <= most,
                    f"{name}.{limb}: is a whole number from {least} to {most}",
                )
            found[name] = record
        return found

    # ── One part ──

    def kind_of(self, name: str, kind: str, kinds: dict[str, dict]) -> dict:
        if kind in kinds:
            return kinds[kind]
        category = self.library["categories"].get(kind)
        need(category, f"{name}.kind: neither the library nor this game has a kind {kind!r}")
        need(
            kind not in (lpc2woka.WHEELCHAIR, "body"), f"{name}.kind: a game can't bring a {kind}"
        )
        on_head, on_trunk = kind in game_parts.ON_HEAD, kind in lpc2woka.RIDES_ALONG
        return {
            "label": category["label"],
            "region": category["region"],
            "moves": "head" if on_head else "trunk" if on_trunk else "limbs",
        }

    def colors_in(self, folder: str, name: str) -> set[str]:
        walk = self.sheets / folder / "walk"
        need(walk.is_dir(), f"{name}: there is no folder sheets/{folder}/walk")
        return {path.stem for path in walk.glob("*.png")}

    def sheet_files(self, folder: str, color: str, name: str) -> dict[str, str]:
        """Every animation of one layer in one color, checked, with the hash of each."""
        found = {}
        for animation, size in MOVE_SIZES.items():
            relative = f"{folder}/{animation}/{color.replace(' ', '_')}.png"
            path = self.sheets / relative
            if not path.is_file():
                need(animation != "walk", f"{name}: there is no sheets/{relative}")
                continue
            content = path.read_bytes()
            with Image.open(BytesIO(content)) as image:
                need(
                    image.size == size,
                    f"sheets/{relative}: is {image.width} by {image.height} pixels and has to be "
                    f"{size[0]} by {size[1]}",
                )
            found[relative] = game_parts.digest(content)
        return found

    def part(self, name: str, record: dict, credits: dict, kinds: dict, skins: dict) -> dict:
        self.own_name(name)
        only(
            record,
            name,
            {"name", "kind", "credit", "colors", "layers"},
            {"bodies", "tags", "needs", "onlyIfFits"},
        )
        text(record["name"], f"{name}.name")
        need(record["credit"] in credits, f"{name}.credit: there is no credit {record['credit']!r}")
        kind = self.kind_of(name, record["kind"], kinds)
        bodies = words(record.get("bodies", ADULTS), f"{name}.bodies")
        need(bodies and set(bodies) <= set(BODIES), f"{name}.bodies: are from {', '.join(BODIES)}")
        tags = words(record.get("tags", []), f"{name}.tags")
        needs = words(record.get("needs", []), f"{name}.needs")
        need(type(record.get("onlyIfFits", False)) is bool, f"{name}.onlyIfFits: is true or false")

        need(isinstance(record["layers"], list) and record["layers"], f"{name}.layers: needs one")
        layers: dict[str, dict] = {}
        for index, layer in enumerate(record["layers"], start=1):
            label = f"{name}.layers[{index - 1}]"
            only(layer, label, {"folder"}, {"z"})
            z = layer.get("z", kind.get("z"))
            need(type(z) is int, f"{label}: needs a z, the whole number that says what it is over")
            folder = layer["folder"]
            by_body = folder if isinstance(folder, dict) else dict.fromkeys(bodies, folder)
            need(set(by_body) == set(bodies), f"{label}.folder: needs one for each of its bodies")
            for one in by_body.values():
                need(
                    isinstance(one, str) and FOLDER_RE.fullmatch(one),
                    f"{label}.folder: {one!r} can't be a folder under sheets",
                )
            layers[f"layer_{index}"] = {"zPos": z, **{b: f"{by_body[b]}/" for b in bodies}}
        folders = sorted({layer[b][:-1] for layer in layers.values() for b in bodies})

        follows_skin = record["colors"] == FOLLOWS_SKIN
        if follows_skin:
            drawn = set.intersection(*(self.colors_in(folder, name) for folder in folders))
            known = {*self.library_skins, *skins}
            for folder in folders:
                for color in sorted(self.colors_in(folder, name) - known):
                    raise PartsError(f"sheets/{folder}/walk/{color}.png: there is no skin {color}")
            need(drawn, f"{name}: needs a sheet named light, or one for each skin")
            files_in = sorted(drawn)
            colors = sorted(known) if game_parts.LIGHT in drawn else files_in
        else:
            colors = files_in = words(record["colors"], f"{name}.colors")
            need(colors, f"{name}.colors: needs one, or {FOLLOWS_SKIN!r}")
            need(len(set(colors)) == len(colors), f"{name}.colors: has one twice")
            for color in colors:
                need(COLOR_RE.fullmatch(color), f"{name}.colors: {color!r} can't be a color's name")
        files: dict[str, str] = {}
        for folder in folders:
            for color in files_in:
                files |= self.sheet_files(folder, color, name)

        credit = credits[record["credit"]]
        definition = {
            "name": record["name"],
            "type_name": record["kind"],
            "region": kind["region"],
            "moves": kind["moves"],
            "tags": tags,
            "match_body_color": follows_skin,
            "variants": colors,
            "credits": [{"file": folder, **credit} for folder in folders],
            **layers,
        }
        offered = set(credit["licenses"])
        item = {
            "typeName": record["kind"],
            "name": record["name"],
            "variants": colors,
            "matchBodyColor": follows_skin,
            "tags": tags,
            "requiredTags": needs,
            "path": [kind["region"], record["kind"], name],
            "region": kind["region"],
            "supportedBodyTypes": bodies,
            "forcesShareAlike": not offered & lpc2woka.ATTRIB_ONLY,
            "zBands": sorted({layer["zPos"] for layer in layers.values()}),
            "onlyIfFits": record.get("onlyIfFits", False),
        }
        swatches = {}
        if not follows_skin and len(colors) > 1:
            walk = self.sheets / layers["layer_1"][bodies[0]] / "walk"
            for color in colors:
                shade = main_color(walk / f"{color.replace(' ', '_')}.png")
                if shade:
                    swatches[color] = shade
        # What it looks like, and so what a person said yes to. Not its name or its credit.
        look = {"moves": kind["moves"], "colors": colors, "layers": layers, "files": files}
        return {
            "definition": definition,
            "item": item,
            "swatches": swatches,
            "files": sorted(files),
            "digest": game_parts.digest(rendered(look)),
        }

    # ── The finished list ──

    def make(self, approved: dict | None) -> tuple[dict, dict[str, dict]]:
        """The finished list, and the approvals that are missing. Without `approved` everything
        is in it."""
        self.used.clear()
        credits, kinds = self.credits(), self.kinds()
        skins, builds = self.skins(), self.builds()
        looks = {
            name: self.part(name, record, credits, kinds, skins)
            for name, record in self.section("parts").items()
        }
        digests = {name: look["digest"] for name, look in looks.items()}
        for name, skin in skins.items():
            digests[name] = game_parts.digest(rendered(skin["shades"]))
        for name, build in builds.items():
            numbers = {limb: build.get(limb, 0) for limb in game_parts.BUILD_LIMITS}
            # Only what isn't as usual, so that approvals from before there were sizes still hold.
            for size in game_parts.SIZE_LIMITS:
                if build.get(size, game_parts.USUAL_SIZE) != game_parts.USUAL_SIZE:
                    numbers[size] = build[size]
            builds[name] = {**build, "numbers": numbers}
            digests[name] = game_parts.digest(rendered(numbers))
        pending = {}
        if approved is not None:
            for name, digest in digests.items():
                have = approved.get(name)
                if (
                    not isinstance(have, dict)
                    or have.get("sha256") != digest
                    or not str(have.get("reviewReference") or "").strip()
                ):
                    pending[name] = {"sha256": digest, "reviewReference": ""}
        looks = {name: look for name, look in looks.items() if name not in pending}
        skins = {name: skin for name, skin in skins.items() if name not in pending}
        builds = {name: build for name, build in builds.items() if name not in pending}
        for look in looks.values():
            # A skin nobody has looked at yet is no color of anything.
            for record in (look["definition"], look["item"]):
                record["variants"] = [
                    color
                    for color in record["variants"]
                    if not (look["item"]["matchBodyColor"] and color in pending)
                ]
        items = {name: look["item"] for name, look in looks.items() if look["item"]["variants"]}
        for name, build in builds.items():
            items[name] = {
                "typeName": BUILD,
                "name": build["name"],
                "variants": [game_parts.LIGHT],
                # It has no color of its own: its picture shows the body, in their skin.
                "matchBodyColor": True,
                "tags": [],
                "requiredTags": [],
                "path": ["body", BUILD, name],
                "region": "body",
                "supportedBodyTypes": ADULTS,
                "forcesShareAlike": False,
                "zBands": [0],
                "onlyIfFits": build.get("onlyIfFits", False),
            }
        catalog = {
            "schemaVersion": game_parts.CATALOG_SCHEMA,
            "kinds": {
                name: {"label": kind["label"], "region": kind["region"]}
                for name, kind in kinds.items()
                if any(item["typeName"] == name for item in items.values())
            },
            "items": items,
            "swatches": {
                name: look["swatches"] for name, look in looks.items() if look["swatches"]
            },
            "skins": skins,
            "builds": {name: build["numbers"] for name, build in builds.items()},
            "definitions": {
                name: look["definition"] for name, look in looks.items() if name in items
            },
            "digests": {
                name: digest
                for name, digest in digests.items()
                if name in items or name in skins or name in builds
            },
            "sheets": sorted(
                {file for name, look in looks.items() if name in items for file in look["files"]}
            ),
        }
        return catalog, pending

    def approvals(self) -> dict:
        path = self.folder / "approvals.json"
        if not path.is_file():
            return {}
        approved = load(path).get("approvals")
        need(isinstance(approved, dict), f"{path}: has to have approvals")
        return approved


# ── A picture of them all ──


def picture(game: Game) -> Image.Image:
    """Every part in its colors on a plain body from three sides, every skin and every build."""
    catalog, _ = game.make(None)
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        (root / "catalog.json").write_bytes(rendered(catalog))
        (root / "sheets").symlink_to(game.sheets.resolve())
        os.environ["GAME_CHARACTERS_ROOT"] = str(root)
        try:
            return _picture(catalog)
        finally:
            del os.environ["GAME_CHARACTERS_ROOT"]


def _picture(catalog: dict) -> Image.Image:
    drawn: list[tuple[str, dict]] = []
    for name, skin in catalog["skins"].items():
        drawn.append((f"{name} ({skin['label']})", {"body_type": "male", "skin": name}))
    for name, item in catalog["items"].items():
        body = item["supportedBodyTypes"][0]
        needed = {
            other["typeName"]: {"stem": stem, "color": (other["variants"] or [""])[0]}
            for tag in item["requiredTags"]
            for stem, other in catalog["items"].items()
            if tag in other["tags"] and other["typeName"] != item["typeName"]
        }
        colors = item["variants"]
        if item["matchBodyColor"]:
            # The library's skins are made of the light one as the game's are: one will do.
            names = {Path(sheet).stem for sheet in catalog["sheets"]}
            colors = [color for color in colors if color in catalog["skins"] or color in names]
        for color in colors or [""]:
            skin = color if item["matchBodyColor"] else game_parts.LIGHT
            layers = {**needed, item["typeName"]: {"stem": name, "color": color}}
            app = {"body_type": body, "skin": skin, "layers": layers}
            drawn.append((f"{name} {color}".strip(), app))
    side, columns, line = 128, 3, 14
    tallest = max(game_parts.size_of(app)[1] for _, app in drawn) if drawn else 1
    width, height = 3 * side + 12, round(side * max(1, tallest)) + line + 6
    sheet = Image.new(
        "RGB", (columns * width, max(1, -(-len(drawn) // columns)) * height), "#8a9a86"
    )
    pen = ImageDraw.Draw(sheet)
    for index, (label, app) in enumerate(drawn):
        left, top = index % columns * width, index // columns * height
        pen.text((left + 4, top + 2), label, fill="#10160f")
        wide, high = game_parts.size_of(app)
        figure, _, problems = lpc2woka.build_sheet_with_provenance(app)
        need(figure is not None, f"{label}: {'; '.join(problems)}")
        for place, row in enumerate((0, 1, 3)):
            frame = figure.crop((64, row * 64, 128, (row + 1) * 64)).resize(
                (round(side * wide), round(side * high)), Image.NEAREST
            )
            middle = left + round((place + 0.5) * side)
            sheet.paste(frame, (middle - frame.width // 2, top + height - 6 - frame.height), frame)
    return sheet


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.partition("\n")[0])
    parser.add_argument("game")
    what = parser.add_mutually_exclusive_group()
    what.add_argument("--check", action="store_true", help="fail when catalog.json is out of date")
    what.add_argument("--pending", action="store_true", help="print the approvals still needed")
    what.add_argument("--picture", metavar="FILE", help="draw everything, for looking at it")
    args = parser.parse_args(argv)
    try:
        game = Game(args.game)
        if args.picture:
            picture(game).save(args.picture)
            return 0
        catalog, pending = game.make(game.approvals())
        if args.pending:
            print(json.dumps(pending, indent=2))
            return 0
        path = game.folder / "catalog.json"
        content = rendered(catalog)
        if args.check:
            need(path.is_file() and path.read_bytes() == content, f"{path} is out of date")
        else:
            path.write_bytes(content)
        if pending:
            print(
                f"{len(pending)} not approved yet, so players won't see them. "
                "Run it with --picture and --pending.",
                file=sys.stderr,
            )
    except (OSError, ValueError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
