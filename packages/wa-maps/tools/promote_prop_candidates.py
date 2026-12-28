#!/usr/bin/env python3
"""Build runtime prefab atlases from interactively promoted review candidates.

The decision ledger is the human authority. This tool independently regenerates
the current candidates, verifies their source/candidate/selection hashes, and
emits only records whose crop, collision, naming, and promotion gates are all
explicitly accepted.
"""

from __future__ import annotations

import argparse
import io
import json
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image

import prop_repairs
import render_prop_candidates as review
from serve_prop_candidate_review import promotion_eligibility_error

REPO = Path(__file__).resolve().parents[3]
PKG = REPO / "packages/wa-maps"
DEFAULT_DECISIONS = PKG / "markup/prop-candidate-decisions.json"
# Sheets whose props stay where they are though others have left. A prop's place on its sheet is part of
# what a site's staff let in, and of every map made with it, so closing the gaps would undo both.
DEFAULT_PLACES = PKG / "markup/promoted-prop-places.json"
PLACES_SCHEMA = "promoted-prop-places@1"
DEFAULT_AUTHORED_DECISIONS = PKG / "markup/authored-prop-decisions.json"
DEFAULT_RETRIES = PKG / "markup/prop-candidate-retries.json"
DEFAULT_OUTPUT_TS = PKG / "packs/prop-prefabs.promoted.generated.ts"
DEFAULT_OUTPUT_DIR = REPO / "assets/lpc-composed"
LEGACY_MARKUP = PKG / "markup/prop-extents"
ATLAS_COLUMNS = 16


@dataclass(frozen=True)
class PromotionSourceConfig:
    key: str
    pack_name: str
    retone: str
    copyright: str
    atlas_key: str | None = None


@dataclass(frozen=True)
class PromotedAsset:
    name: str
    candidate: review.Candidate
    candidate_sha256: str
    selection_sha256: str
    source_sha256: str
    record: dict[str, Any]
    image: Image.Image


@dataclass(frozen=True)
class PromotedSheet:
    config: PromotionSourceConfig
    image: Image.Image
    prefabs: dict[str, dict[str, Any]]


PROMOTION_SOURCES = {
    "medieval": PromotionSourceConfig(
        key="medieval",
        pack_name="props-reviewed-medieval",
        retone="oklab",
        copyright=(
            "[LPC] Medieval Village Decorations - bluecarrot16 et al. "
            "(CC-BY-SA-4.0 elected; CREDITS-decorations-medieval.txt ships)"
        ),
    ),
    "interior": PromotionSourceConfig(
        key="interior",
        pack_name="props-reviewed-interior",
        retone="oklab",
        copyright=(
            "[LPC] House Interior and Decorations - Reemax et al. "
            "(CC-BY-SA-3.0 elected; catalog attribution ships)"
        ),
    ),
    "ruins": PromotionSourceConfig(
        key="ruins",
        pack_name="props-reviewed-ruins",
        retone="oklab",
        copyright=(
            "[LPC] Desert Ruins - bluecarrot16 / Pierre Vigier "
            "(OGA-BY-3.0 elected; CREDITS-desert-ruins.txt ships)"
        ),
    ),
    "plants-wood": PromotionSourceConfig(
        key="plants-wood",
        pack_name="props-reviewed-plants-wood",
        retone="oklab",
        copyright=(
            "[LPC] Flowers, Plants, Fungi, and Wood - bluecarrot16 et al. "
            "(CC-BY-SA-3.0 elected; CREDITS-plants.txt ships)"
        ),
    ),
    "conifers": PromotionSourceConfig(
        key="conifers",
        pack_name="props-reviewed-conifers",
        retone="oklab",
        copyright=(
            "[LPC] Conifers - bluecarrot16 et al. "
            "(CC-BY-SA-3.0 elected; CREDITS-conifers.txt ships)"
        ),
    ),
    "home-objects": PromotionSourceConfig(
        key="home-objects",
        pack_name="props-reviewed-home-objects",
        retone="oklab",
        copyright="Home Objects - Jannax (CC0-1.0; catalog attribution ships)",
    ),
    "city-inside": PromotionSourceConfig(
        key="city-inside",
        pack_name="props-reviewed-city-inside",
        retone="oklab",
        copyright=(
            "[LPC] City Inside - Reemax et al. "
            "(CC-BY-SA-3.0 elected; LPC_city_inside/credits.txt ships)"
        ),
    ),
    "city-outside": PromotionSourceConfig(
        key="city-outside",
        pack_name="props-reviewed-city-outside",
        retone="oklab",
        copyright=(
            "[LPC] City Outside - Reemax et al. "
            "(CC-BY-SA-3.0 elected; LPC_city_outside/credits.txt ships)"
        ),
    ),
    "modern-sign-poles": PromotionSourceConfig(
        key="modern-sign-poles",
        pack_name="props-reviewed-modern-sign-poles",
        retone="oklab",
        copyright="LPC Modern Streets - Faufilage (CC0-1.0; catalog attribution ships)",
    ),
    "modern-traffic-cones": PromotionSourceConfig(
        key="modern-traffic-cones",
        pack_name="props-reviewed-modern-traffic-cones",
        retone="oklab",
        copyright="LPC Modern Streets - Faufilage (CC0-1.0; catalog attribution ships)",
    ),
    "modern-trash-bins": PromotionSourceConfig(
        key="modern-trash-bins",
        pack_name="props-reviewed-modern-trash-bins",
        retone="oklab",
        copyright="LPC Modern Streets - Faufilage (CC0-1.0; catalog attribution ships)",
    ),
    "modern-tires": PromotionSourceConfig(
        key="modern-tires",
        pack_name="props-reviewed-modern-tires",
        retone="oklab",
        copyright="LPC Modern Streets - Faufilage (CC0-1.0; catalog attribution ships)",
    ),
}

for generated in review.GENERATED_SOURCES:
    source = generated.source
    if source.key in PROMOTION_SOURCES:
        raise ValueError(f"generated promotion source collides with built-in source {source.key}")
    PROMOTION_SOURCES[source.key] = PromotionSourceConfig(
        key=source.key,
        pack_name=generated.pack_name,
        retone=generated.retone,
        copyright=generated.copyright,
        atlas_key=generated.atlas_key,
    )

for authored in review.AUTHORED_SOURCES:
    source = authored.source
    if source.key in PROMOTION_SOURCES:
        raise ValueError(f"authored promotion source collides with existing source {source.key}")
    PROMOTION_SOURCES[source.key] = PromotionSourceConfig(
        key=source.key,
        pack_name=authored.pack_name,
        retone=authored.retone,
        copyright=authored.copyright,
    )


def legacy_prefab_names(markup: Path = LEGACY_MARKUP) -> set[str]:
    names: set[str] = set()
    for path in sorted(markup.glob("*.tmx")):
        root = ET.parse(path).getroot()
        extents = next(
            (group for group in root.findall("objectgroup") if group.get("name") == "extents"),
            None,
        )
        if extents is None:
            raise ValueError(f"{path}: missing extents object group")
        for item in extents.findall("object"):
            name = item.get("name")
            if not name:
                raise ValueError(f"{path}: extent without a semantic name")
            if name in names:
                raise ValueError(f"duplicate legacy prefab name: {name}")
            names.add(name)
    return names


def promoted_records(decisions: dict[str, dict[str, object]]) -> dict[str, dict[str, Any]]:
    return {
        candidate_id: dict(record)
        for candidate_id, record in decisions.items()
        if record.get("promotionDecision", "pending") == "promoted"
    }


def load_places(path: Path = DEFAULT_PLACES) -> dict[str, dict[str, Any]]:
    """By sheet: its `rows`, and the tile each of its props starts at."""
    document = json.loads(path.read_text(encoding="utf-8"))
    if document.get("schemaVersion") != PLACES_SCHEMA:
        raise ValueError(f"{path}: expected schemaVersion {PLACES_SCHEMA}")
    return document["sheets"]


def kept_placements(
    kept: dict[str, Any], assets: list[PromotedAsset]
) -> dict[str, tuple[int, int]]:
    placements: dict[str, tuple[int, int]] = {}
    taken: dict[tuple[int, int], str] = {}
    for asset in assets:
        if asset.name not in kept["places"]:
            continue
        x, y = kept["places"][asset.name]
        width, height = asset.candidate.tile_width, asset.candidate.tile_height
        if x < 0 or y < 0 or x + width > ATLAS_COLUMNS or y + height > kept["rows"]:
            raise ValueError(f"{asset.name}: its kept place is not on the sheet")
        for tile in ((x + i, y + j) for i in range(width) for j in range(height)):
            if tile in taken:
                raise ValueError(f"{asset.name}: its kept place is also {taken[tile]}'s")
            taken[tile] = asset.name
        placements[asset.name] = (x, y)
    return placements


def compose_sheet(
    config: PromotionSourceConfig,
    assets: list[PromotedAsset],
    kept: dict[str, Any] | None = None,
) -> PromotedSheet:
    placements = kept_placements(kept, assets) if kept else {}
    ordered = sorted(
        (asset for asset in assets if asset.name not in placements),
        key=lambda asset: (
            -asset.candidate.tile_height,
            -asset.candidate.tile_width,
            asset.name,
        ),
    )
    shelves: list[dict[str, int]] = []
    # New props go below those that keep their place.
    atlas_rows = kept["rows"] if kept else 0
    for asset in ordered:
        width = asset.candidate.tile_width
        height = asset.candidate.tile_height
        if width > ATLAS_COLUMNS:
            raise ValueError(f"{asset.name}: width {width} exceeds the promoted atlas")
        shelf = next(
            (
                current
                for current in shelves
                if current["height"] >= height and current["cursor"] + width <= ATLAS_COLUMNS
            ),
            None,
        )
        if shelf is None:
            shelf = {"row": atlas_rows, "height": height, "cursor": 0}
            shelves.append(shelf)
            atlas_rows += height
        placements[asset.name] = (shelf["cursor"], shelf["row"])
        shelf["cursor"] += width

    atlas = Image.new("RGBA", (ATLAS_COLUMNS * review.TILE, atlas_rows * review.TILE))
    prefabs: dict[str, dict[str, Any]] = {}
    for asset in sorted(assets, key=lambda value: value.name):
        candidate = asset.candidate
        tile_x, tile_y = placements[asset.name]
        atlas.alpha_composite(asset.image, (tile_x * review.TILE, tile_y * review.TILE))
        footprint_rows = candidate.footprint_rows
        footprint_x = candidate.footprint_x
        footprint_width = candidate.footprint_width
        if "collisionFootprint" in asset.record:
            override = asset.record["collisionFootprint"]
            if override is None:
                footprint_rows = 0
                footprint_x = 0
                footprint_width = candidate.tile_width
            elif isinstance(override, dict):
                footprint_x = override.get("x")
                footprint_width = override.get("width")
                footprint_rows = override.get("rows")
                if (
                    not isinstance(footprint_x, int)
                    or isinstance(footprint_x, bool)
                    or not isinstance(footprint_width, int)
                    or isinstance(footprint_width, bool)
                    or not isinstance(footprint_rows, int)
                    or isinstance(footprint_rows, bool)
                    or footprint_x < 0
                    or footprint_width < 1
                    or footprint_rows < 1
                    or footprint_x + footprint_width > candidate.tile_width
                    or footprint_rows > candidate.tile_height
                ):
                    raise ValueError(f"{asset.name}: invalid reviewed collision footprint")
            else:
                raise ValueError(f"{asset.name}: invalid reviewed collision footprint")
        prefab: dict[str, Any] = {
            "x": tile_x,
            "y": tile_y,
            "w": candidate.tile_width,
            "h": candidate.tile_height,
            "footprintRows": footprint_rows,
            "class": asset.record["prefabClass"],
            "semanticRoles": asset.record["semanticRoles"],
            "zoneTags": asset.record["zoneTags"],
            "terrainTags": asset.record["terrainTags"],
            "placementAnchors": asset.record["placementAnchors"],
            "source": {
                "candidateId": candidate.candidate_id,
                "sourceSha256": asset.source_sha256,
                "candidateSha256": asset.candidate_sha256,
                "selectionSha256": asset.selection_sha256,
            },
        }
        if footprint_rows > 0 and footprint_width < candidate.tile_width:
            prefab["footprint"] = {
                "x": footprint_x,
                "w": footprint_width,
            }
        prefabs[asset.name] = prefab
    return PromotedSheet(config=config, image=atlas, prefabs=prefabs)


def build_promoted_sheets(
    specs: list[review.SourceSpec],
    configs: dict[str, PromotionSourceConfig],
    decisions_path: Path = DEFAULT_DECISIONS,
    retries_path: Path | None = DEFAULT_RETRIES,
    reserved_names: set[str] | None = None,
    *,
    decisions: dict[str, dict[str, object]] | None = None,
    repairs: dict[str, dict] | None = None,
    places: dict[str, dict[str, Any]] | None = None,
) -> dict[str, PromotedSheet]:
    if places is None:
        places = load_places()
    if decisions is None:
        decisions = review.load_review_decisions(decisions_path)
    retries = review.load_review_retries(retries_path)
    promoted = promoted_records(decisions)
    if not promoted:
        return {}

    reserved_names = reserved_names or set()
    names: dict[str, str] = {}
    for candidate_id, record in promoted.items():
        error = promotion_eligibility_error(record)
        if error:
            raise ValueError(f"{candidate_id}: {error}")
        name = str(record["semanticName"])
        if name in reserved_names:
            raise ValueError(f"{candidate_id}: semantic name collides with legacy prefab {name}")
        previous = names.get(name)
        if previous is not None:
            raise ValueError(f"{candidate_id}: semantic name {name} is already used by {previous}")
        names[name] = candidate_id
        source = record.get("source")
        if source not in configs:
            raise ValueError(f"{candidate_id}: source {source!r} has no promotion configuration")

    if repairs is None:
        repairs = prop_repairs.load_repairs()
    by_source: dict[str, list[tuple[str, dict[str, Any]]]] = {}
    for candidate_id, record in promoted.items():
        by_source.setdefault(str(record["source"]), []).append((candidate_id, record))
    spec_by_key = {spec.key: spec for spec in specs}
    missing_specs = sorted(set(by_source) - set(spec_by_key))
    if missing_specs:
        raise ValueError(f"promoted sources were not supplied: {', '.join(missing_specs)}")

    assets_by_atlas: dict[str, list[PromotedAsset]] = {}
    configs_by_atlas: dict[str, PromotionSourceConfig] = {}
    for source_key in sorted(by_source):
        spec = spec_by_key[source_key]
        config = configs[source_key]
        atlas_key = config.atlas_key or config.key
        existing_config = configs_by_atlas.get(atlas_key)
        if existing_config is not None and (
            existing_config.pack_name != config.pack_name
            or existing_config.retone != config.retone
            or existing_config.copyright != config.copyright
        ):
            raise ValueError(f"promotion sources in atlas {atlas_key!r} have incompatible configs")
        configs_by_atlas.setdefault(atlas_key, config)
        material = review.materialize_source(spec)
        image, _ = review.apply_chroma_keys(material.image, spec.chroma_keys)
        source_sha256 = material.sha256
        discovery = review.detect_candidates(image, spec)
        refinement = review.apply_review_refinement(
            spec,
            image,
            discovery,
            decisions,
            source_sha256,
            retries,
        )
        candidates = {candidate.candidate_id: candidate for candidate in refinement.candidates}
        assets: list[PromotedAsset] = []
        for candidate_id, record in sorted(by_source[source_key]):
            candidate = candidates.get(candidate_id)
            if candidate is None:
                raise ValueError(f"{candidate_id}: promoted candidate is no longer active")
            selection = refinement.selection_masks[candidate_id]
            candidate_hash = review.candidate_sha256(candidate, selection)
            selection_hash = review.selection_sha256(candidate, selection)
            if record.get("sourceSha256") != source_sha256:
                raise ValueError(f"{candidate_id}: promoted source hash is stale")
            if record.get("candidateSha256") != candidate_hash:
                raise ValueError(f"{candidate_id}: promoted candidate hash is stale")
            assets.append(
                PromotedAsset(
                    name=str(record["semanticName"]),
                    candidate=candidate,
                    candidate_sha256=candidate_hash,
                    selection_sha256=selection_hash,
                    source_sha256=source_sha256,
                    record=record,
                    image=prop_repairs.repaired(
                        review.seat_candidate(image, candidate, selection),
                        image,
                        repairs.get(str(record["semanticName"])),
                    ),
                )
            )
        assets_by_atlas.setdefault(atlas_key, []).extend(assets)
    return {
        atlas_key: compose_sheet(configs_by_atlas[atlas_key], assets, places.get(atlas_key))
        for atlas_key, assets in sorted(assets_by_atlas.items())
    }


def render_typescript(sheets: dict[str, PromotedSheet]) -> str:
    lines = [
        "/* eslint-disable */",
        "// GENERATED by tools/promote_prop_candidates.py from hash-bound interactive review decisions.",
        "// DO NOT EDIT. Change the candidate in review:prefabs, then rerun the promotion tool.",
        "",
        "export interface PromotedPrefabSource {",
        "  candidateId: string;",
        "  sourceSha256: string;",
        "  candidateSha256: string;",
        "  selectionSha256: string;",
        "}",
        "",
        "export interface PromotedPrefab {",
        "  x: number;",
        "  y: number;",
        "  w: number;",
        "  h: number;",
        "  footprintRows: number;",
        "  footprint?: { x: number; w: number };",
        "  class:",
        '    | "prop"',
        '    | "structure"',
        '    | "canopy"',
        '    | "vehicle"',
        '    | "drape"',
        '    | "wall-mount"',
        '    | "ground-decal"',
        '    | "flora";',
        "  semanticRoles: string[];",
        "  zoneTags: string[];",
        "  terrainTags: string[];",
        "  placementAnchors: string[];",
        "  source: PromotedPrefabSource;",
        "}",
        "",
        "export interface PromotedPrefabSheet {",
        "  image: string;",
        "  packName: string;",
        '  retone: "oklab" | "lut";',
        "  copyright: string;",
        "  columns: number;",
        "  rows: number;",
        "  prefabs: Record<string, PromotedPrefab>;",
        "}",
        "",
    ]
    if not sheets:
        lines.append(
            "export const PROMOTED_PROP_PREFAB_SHEETS: Record<string, PromotedPrefabSheet> = {};"
        )
        return "\n".join(lines) + "\n"

    lines.append(
        "export const PROMOTED_PROP_PREFAB_SHEETS: Record<string, PromotedPrefabSheet> = {"
    )
    for source_key, sheet in sorted(sheets.items()):
        config = sheet.config
        lines.extend(
            [
                f"  {json.dumps(source_key)}: {{",
                f'    image: "lpc-composed/prefabs-reviewed-{source_key}.png",',
                f"    packName: {json.dumps(config.pack_name)},",
                f"    retone: {json.dumps(config.retone)},",
                f"    copyright: {json.dumps(config.copyright)},",
                f"    columns: {ATLAS_COLUMNS},",
                f"    rows: {sheet.image.height // review.TILE},",
                "    prefabs: {",
            ]
        )
        for name, prefab in sorted(sheet.prefabs.items()):
            footprint = ""
            if "footprint" in prefab:
                footprint = (
                    f', footprint: {{ x: {prefab["footprint"]["x"]}, '
                    f'w: {prefab["footprint"]["w"]} }}'
                )
            source = prefab["source"]
            lines.extend(
                [
                    f"      {json.dumps(name)}: {{",
                    f'        x: {prefab["x"]}, y: {prefab["y"]}, w: {prefab["w"]}, h: {prefab["h"]}, footprintRows: {prefab["footprintRows"]}{footprint},',
                    f"        class: {json.dumps(prefab['class'])},",
                    f"        semanticRoles: {json.dumps(prefab['semanticRoles'])},",
                    f"        zoneTags: {json.dumps(prefab['zoneTags'])},",
                    f"        terrainTags: {json.dumps(prefab['terrainTags'])},",
                    f"        placementAnchors: {json.dumps(prefab['placementAnchors'])},",
                    "        source: {",
                    f"          candidateId: {json.dumps(source['candidateId'])},",
                    f"          sourceSha256: {json.dumps(source['sourceSha256'])},",
                    f"          candidateSha256: {json.dumps(source['candidateSha256'])},",
                    f"          selectionSha256: {json.dumps(source['selectionSha256'])},",
                    "        },",
                    "      },",
                ]
            )
        lines.extend(["    },", "  },"])
    lines.append("};")
    return "\n".join(lines) + "\n"


def png_bytes(image: Image.Image) -> bytes:
    output = io.BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


def write_outputs(
    sheets: dict[str, PromotedSheet],
    output_ts: Path = DEFAULT_OUTPUT_TS,
    output_dir: Path = DEFAULT_OUTPUT_DIR,
    *,
    check: bool = False,
) -> None:
    typescript = render_typescript(sheets).encode()
    expected_images = {
        output_dir / f"prefabs-reviewed-{source}.png": png_bytes(sheet.image)
        for source, sheet in sheets.items()
    }
    existing_images = (
        set(output_dir.glob("prefabs-reviewed-*.png")) if output_dir.exists() else set()
    )
    stale_images = existing_images - set(expected_images)

    if check:
        if not output_ts.is_file() or output_ts.read_bytes() != typescript:
            raise ValueError(f"generated promoted prefab catalog is stale: {output_ts}")
        for path, content in expected_images.items():
            if not path.is_file() or path.read_bytes() != content:
                raise ValueError(f"generated promoted prefab atlas is stale: {path}")
        if stale_images:
            raise ValueError(
                f"stale promoted prefab atlases: {', '.join(map(str, sorted(stale_images)))}"
            )
        return

    output_ts.parent.mkdir(parents=True, exist_ok=True)
    output_dir.mkdir(parents=True, exist_ok=True)
    output_ts.write_bytes(typescript)
    for path, content in expected_images.items():
        path.write_bytes(content)
    for path in stale_images:
        path.unlink()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--decisions", type=Path, default=DEFAULT_DECISIONS)
    parser.add_argument("--retries", type=Path, default=DEFAULT_RETRIES)
    parser.add_argument("--output-ts", type=Path, default=DEFAULT_OUTPUT_TS)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--check", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    # Merge the human review ledger with the owner-approved authored decisions
    # (Path-A architectural sections). Both use the same decision schema; the
    # authored ledger lives beside it so batch-authored promotions stay auditable
    # and separate from interactive review.
    decisions = review.load_review_decisions(args.decisions)
    authored = review.load_review_decisions(DEFAULT_AUTHORED_DECISIONS)
    overlap = sorted(set(decisions) & set(authored))
    if overlap:
        raise ValueError(f"authored decisions collide with the review ledger: {', '.join(overlap)}")
    sheets = build_promoted_sheets(
        list(review.SOURCES.values()),
        PROMOTION_SOURCES,
        args.decisions,
        args.retries,
        legacy_prefab_names(),
        decisions={**decisions, **authored},
    )
    write_outputs(sheets, args.output_ts, args.output_dir, check=args.check)
    count = sum(len(sheet.prefabs) for sheet in sheets.values())
    verb = "verified" if args.check else "generated"
    print(f"{verb} {count} promoted prefabs across {len(sheets)} source atlases")


if __name__ == "__main__":
    main()
