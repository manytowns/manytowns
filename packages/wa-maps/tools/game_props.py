#!/usr/bin/env python3
"""The part of tools/game-props.ts that draws: a game's own prop sheets and their categories.

    python3 tools/game_props.py sheets <game> [--check]
    python3 tools/game_props.py categories <game> [--check]
    python3 tools/game_props.py pending <game>

`sheets` cuts every prop named in games/<game>/props/regions.json out of its picture,
checks it against games/<game>/props/approvals.json, and writes the finished sheets with
sheets.json and decisions.json. `categories` files the props of manifest.json. `pending`
prints the approval each new or changed prop needs, for a person who has looked at it to
put in approvals.json. No tool here writes that file. For one of the engine's own packs, <game>
is its folder: themes/<pack>.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

import author_prop_decisions as author
import classify_prop_presentation as classify
import promote_prop_candidates as promote
import prop_repairs
import render_prop_candidates as review

GAME_RE = re.compile(r"^(?:themes/)?[a-z0-9]+(?:-[a-z0-9]+)*$")
FOLDER_RE = re.compile(r"^[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)*$")
SHEETS_SCHEMA = "game-prop-sheets@1"
DEFINITION = classify.DEFAULT_DEFINITION
FACES = ("up", "right", "down", "left", "any")


class GamePropsError(ValueError):
    """Something in the game's files that its maker has to change."""


class Files:
    def __init__(self, game: str, repo: Path = review.REPO):
        if not GAME_RE.fullmatch(game):
            raise GamePropsError(f"{game!r} cannot be the folder of a game")
        self.game, self.repo = game, repo
        # "themes/<pack>" is one of the engine's own packs, and lies beside "games".
        self.folder = repo / game if "/" in game else repo / "games" / game
        self.props = self.folder / "props"
        self.assets = self.folder / "assets"
        if not (self.props / "regions.json").is_file():
            raise GamePropsError(f"{self.props / 'regions.json'} is missing")


def rendered(document: Any) -> bytes:
    return (json.dumps(document, indent=2, ensure_ascii=False) + "\n").encode()


def load_sources(files: Files) -> tuple[dict[str, Any], list[review.AuthoredSourceSpec]]:
    path = files.props / "regions.json"
    config = author.load_json(path)
    sources = review.load_authored_sources(path, files.repo, game=files.game)
    loaded = {spec.source.key for spec in sources}
    engine = {spec.source.key for spec in review.AUTHORED_SOURCES}
    for record in config["sources"]:
        key = record["key"]
        if key not in loaded:
            raise GamePropsError(f"{key}: its picture {record.get('path')} is not there")
        if key in engine:
            raise GamePropsError(f"{key}: the engine has a sheet of that name; choose another")
        promotion = record["promotion"]
        if promotion["packName"] != f"props-{key}":
            raise GamePropsError(f'{key}: its packName has to be "props-{key}"')
        if not FOLDER_RE.fullmatch(str(promotion.get("folder", ""))):
            raise GamePropsError(
                f'{key}: "promotion" needs a "folder", the one under assets/ its finished '
                "sheet goes in. props/catalog.json says who made what is in it"
            )
    return config, sources


def solid_of(name: str, region: dict[str, Any], prefab: dict[str, Any]) -> list[str] | None:
    """The rows a slanted thing stands on, checked against its size."""
    solid = region.get("solid")
    if solid is None:
        return None
    width, height = prefab["w"], prefab["h"]
    if (
        "collision" in region
        or not isinstance(solid, list)
        or not 1 <= len(solid) <= height
        or not all(isinstance(row, str) and re.fullmatch(r"[#.]+", row) for row in solid)
        or any(len(row) != width for row in solid)
    ):
        raise GamePropsError(
            f'{name}: "solid" is 1 to {height} rows of {width} "#" or ".", with no "collision"'
        )
    return solid


def seat_of(name: str, region: dict[str, Any]) -> str | None:
    """The way somebody looks who sits on it."""
    seat = region.get("seat")
    if seat is not None and seat not in FACES:
        raise GamePropsError(f'{name}: "seat" is one of {", ".join(FACES)}')
    return seat


def stretch_of(name: str, source: dict[str, Any]) -> dict[str, Any] | None:
    """The ways it can be dragged to size. src/stretch.ts checks what is in there."""
    region = source["prefabs"][name]
    stretch = region.get("stretch")
    if stretch is None:
        return None
    _, _, width, height = region["rect"]
    if source.get("keepFrame") is not True or width % review.TILE or height % review.TILE:
        raise GamePropsError(
            f'{name}: "stretch" needs a "rect" of whole tiles of {review.TILE} and '
            '"keepFrame": true on its picture, or what repeats doesn\'t join up'
        )
    return stretch


def make_sheets(files: Files) -> dict[Path, bytes]:
    """Every file `sheets` writes, by where it goes."""
    config, sources = load_sources(files)
    decisions = author.build_decisions(
        files.props / "regions.json", files.props / "approvals.json", sources
    )
    repairs_path = files.props / "repairs.json"
    records = {record["key"]: record for record in config["sources"]}
    sheets = promote.build_promoted_sheets(
        [spec.source for spec in sources],
        {
            spec.source.key: promote.PromotionSourceConfig(
                key=spec.source.key,
                pack_name=spec.pack_name,
                retone=spec.retone,
                copyright=spec.copyright,
            )
            for spec in sources
        },
        retries_path=None,
        decisions=decisions,
        repairs=prop_repairs.load_repairs(repairs_path) if repairs_path.is_file() else {},
    )
    out: dict[Path, bytes] = {}
    listed = []
    for key, sheet in sorted(sheets.items()):
        record = records[key]
        image = f"{record['promotion']['folder']}/prefabs-{key}.png"
        out[files.assets / image] = promote.png_bytes(sheet.image)
        prefabs = {}
        for name, prefab in sorted(sheet.prefabs.items()):
            solid = solid_of(name, record["prefabs"][name], prefab)
            if solid is not None:
                prefab = {**prefab, "footprintRows": len(solid), "solid": solid}
                prefab.pop("footprint", None)
            seat = seat_of(name, record["prefabs"][name])
            if seat is not None:
                prefab = {**prefab, "seat": seat}
            surface = author.surface_height_of(name, record["prefabs"][name], prefab["h"] * review.TILE)
            if surface is not None:
                prefab = {**prefab, "surfaceHeight": surface}
            # src/prop-groups.ts checks what is in "group".
            for said in ("label", "group"):
                if said in record["prefabs"][name]:
                    prefab = {**prefab, said: record["prefabs"][name][said]}
            stretch = stretch_of(name, record)
            if stretch is not None:
                prefab = {**prefab, "stretch": stretch}
            prefabs[name] = prefab
        tone = record["promotion"].get("toneRange")
        listed.append(
            {
                "image": image,
                "packName": sheet.config.pack_name,
                "retone": sheet.config.retone,
                **({"toneRange": tone} if tone else {}),
                "copyright": sheet.config.copyright,
                "columns": promote.ATLAS_COLUMNS,
                "rows": sheet.image.height // review.TILE,
                "prefabs": prefabs,
            }
        )
    out[files.props / "decisions.json"] = rendered(
        {"schemaVersion": author.DECISIONS_SCHEMA, "decisions": decisions}
    )
    out[files.props / "sheets.json"] = rendered({"schemaVersion": SHEETS_SCHEMA, "sheets": listed})
    return out


def make_categories(files: Files) -> dict[Path, bytes]:
    manifest = files.props / "manifest.json"
    decisions = files.props / "decisions.json"
    regions = files.props / "regions.json"
    taxonomy = classify.build_game_taxonomy(
        classify.load_json(manifest),
        classify.load_json(decisions),
        classify.load_json(regions),
        classify.load_json(DEFINITION),
        manifest_path=manifest,
        decisions_path=decisions,
        regions_path=regions,
    )
    return {files.props / "taxonomy.json": rendered(taxonomy)}


def pending(files: Files) -> dict[str, dict[str, str]]:
    config, sources = load_sources(files)
    bundles = author.discover_bundles(config, sources)
    path = files.props / "approvals.json"
    approved = author.load_json(path)["approvals"] if path.is_file() else {}
    wanted = {}
    for name, bundle in sorted(bundles.items()):
        binding = {field: bundle[field] for field in author.APPROVAL_BINDING_FIELDS}
        have = approved.get(name, {})
        if any(have.get(field) != value for field, value in binding.items()):
            wanted[name] = {**binding, "reviewReference": ""}
    return wanted


def put(outputs: dict[Path, bytes], repo: Path, check: bool) -> None:
    for path, content in outputs.items():
        if check:
            if not path.is_file() or path.read_bytes() != content:
                raise GamePropsError(f"{path.relative_to(repo)} is out of date")
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("what", choices=("sheets", "categories", "pending"))
    parser.add_argument("game")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    try:
        files = Files(args.game)
        if args.what == "pending":
            print(json.dumps(pending(files), indent=2))
        else:
            make = make_sheets if args.what == "sheets" else make_categories
            put(make(files), files.repo, args.check)
    except (OSError, ValueError, classify.TaxonomyError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
