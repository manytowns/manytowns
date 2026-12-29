#!/usr/bin/env python3
"""Discover and render bounded prefab candidates without touching curated markup.

This is the safe first half of the owner-review loop. It reads hydrated source
art, groups alpha-connected pixels into possible objects, seats every crop in a
tile-aligned block, and emits source/world/collision/depth review views. Nothing
is promoted to ``markup/prop-extents`` or ``packs/prop-prefabs.generated.ts``.

Usage:
  python3 tools/render_prop_candidates.py [--source medieval] [--output PATH]
"""

from __future__ import annotations

import argparse
import hashlib
import html
import io
import json
import math
import re
import shutil
from collections.abc import Iterator
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

REPO = Path(__file__).resolve().parents[3]
PKG = REPO / "packages/wa-maps"
DEFAULT_OUTPUT = PKG / "preview/prop-candidates-current"
DEFAULT_DECISIONS = PKG / "markup/prop-candidate-decisions.json"
DEFAULT_RETRIES = PKG / "markup/prop-candidate-retries.json"
DEFAULT_SEMANTICS = PKG / "markup/prop-source-semantics"
DEFAULT_SUGGESTIONS = PKG / "markup/prop-semantic-suggestions"
DEFAULT_CLASSIFIER_SUGGESTIONS = PKG / "markup/prop-semantic-classifier-suggestions"
DEFAULT_NAMING_SUGGESTIONS = PKG / "markup/prop-semantic-naming-suggestions"
DEFAULT_GENERATED_SOURCES = REPO / "assets/generated/prop-intake.json"
DEFAULT_AUTHORED_SOURCES = PKG / "markup/authored-prop-regions.json"
TILE = 32
WORLD_TILE = 32
MAX_DIRECT_REGIONS = 1024
MAX_DIRECT_COMPOSITE_DIMENSION = 8192
MAX_DIRECT_COMPOSITE_PIXELS = 16 * 1024 * 1024
SEMANTIC_CATALOG_SCHEMA = "prop-source-semantics@1"
GENERATED_SOURCE_SCHEMA = "generated-prop-sources@1"
AUTHORED_SOURCE_SCHEMA = "authored-prop-regions@1"
SEMANTIC_FIELDS = (
    "semanticName",
    "prefabClass",
    "semanticRoles",
    "zoneTags",
    "terrainTags",
    "placementAnchors",
)
SEMANTIC_LIST_FIELDS = {
    "semanticRoles",
    "zoneTags",
    "terrainTags",
    "placementAnchors",
}
SEMANTIC_CONFIDENCE = {"low": 0, "medium": 1, "high": 2}
SEMANTIC_NAME_RE = re.compile(r"^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$")
SEMANTIC_PLACEHOLDER_RE = re.compile(r"(?:^|_)(?:R\d+C\d+|S\d+)(?:_|$)")
STABLE_ID_RE = re.compile(r"^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$")
PREFAB_CLASSES = {
    "prop",
    "structure",
    "canopy",
    "vehicle",
    "drape",
    "wall-mount",
    "ground-decal",
    "flora",
}
PLACEMENT_ANCHORS = {
    "freestanding",
    "structure",
    "door",
    "feature-end",
    "patch",
    "decal",
    "self-decal",
}


@dataclass(frozen=True)
class DirectSourceRegion:
    name: str
    source_path: Path
    source_image: str
    source_x: int
    source_y: int
    rect: tuple[int, int, int, int]


@dataclass(frozen=True)
class SourceSpec:
    key: str
    title: str
    path: Path | None
    min_area: int
    join_px: int = 0
    chroma_keys: tuple[tuple[int, int, int], ...] = ()
    isolated: bool = False
    provenance: dict[str, object] | None = None
    semantic_metadata: dict[str, object] | None = None
    # Explicit owner-authored sprite rectangles (x0, y0, x1, y1) for dense
    # sheets where component detection over-segments. Each rect yields exactly
    # one candidate from its tight alpha bbox — no detection, fully
    # deterministic so promotion can regenerate and hash-verify it.
    regions: tuple[tuple[int, int, int, int], ...] = ()
    # Keep each rect whole instead: the art is already placed in its tiles (flush
    # with a wall, or running edge to edge into its neighbour), so nothing may
    # trim it and seat it again.
    keep_frame: bool = False
    # Direct authored sources retain an asset-relative crop recipe and are
    # assembled on use. This keeps asset-free imports safe while ensuring every
    # review/promotion pass hashes current upstream pixels.
    direct_regions: tuple[DirectSourceRegion, ...] = ()
    direct_assets_root: Path | None = None
    # A game's own pictures, beside the engine's.
    more_assets_roots: tuple[Path, ...] = ()
    source_label: str | None = None


@dataclass(frozen=True)
class SourceMaterial:
    image: Image.Image
    sha256: str
    label: str


@dataclass(frozen=True)
class GeneratedSourceSpec:
    source: SourceSpec
    atlas_key: str
    pack_name: str
    retone: str
    copyright: str


@dataclass(frozen=True)
class AuthoredSourceSpec:
    source: SourceSpec
    pack_name: str
    retone: str
    copyright: str


@dataclass(frozen=True)
class Candidate:
    candidate_id: str
    rect: tuple[int, int, int, int]
    opaque_area: int
    excluded_opaque_area: int
    fill_ratio: float
    exact_components: int
    tile_width: int
    tile_height: int
    footprint_x: int
    footprint_width: int
    footprint_rows: int
    status: str
    parent_candidate_id: str | None = None
    refinement: str | None = None
    retry_reason: str | None = None


@dataclass(frozen=True)
class MetadataProposal:
    semantic_name: str
    prefab_class: str
    semantic_roles: tuple[str, ...]
    zone_tags: tuple[str, ...]
    terrain_tags: tuple[str, ...]
    placement_anchors: tuple[str, ...]
    confidence: str
    basis: tuple[str, ...]
    category: str
    collision_recommendation: str


@dataclass(frozen=True)
class ConnectedComponent:
    rect: tuple[int, int, int, int]
    area: int
    seed: tuple[int, int]
    pixels: list[int] | None = None


@dataclass(frozen=True)
class Discovery:
    candidates: list[Candidate]
    selection_masks: dict[str, Image.Image]
    exact_component_count: int
    grouped_component_count: int
    discarded_component_count: int


@dataclass(frozen=True)
class ReviewRefinement:
    candidates: list[Candidate]
    selection_masks: dict[str, Image.Image]
    review_seeds: dict[str, dict[str, object]]
    feedback_exclusions: list[dict[str, str]]
    superseded_candidate_ids: list[str]
    retry_child_count: int
    collision_retry_count: int


BUILTIN_SOURCES = {
    "medieval": SourceSpec(
        key="medieval",
        title="Medieval village decorations",
        path=REPO
        / "assets/lpc-medieval-village-decorations/decoration_medieval/decorations-medieval.png",
        min_area=100,
        join_px=1,
        chroma_keys=((129, 161, 0),),
    ),
    "interior": SourceSpec(
        key="interior",
        title="House interior and decorations",
        path=REPO / "assets/lpc-house-interior-and-decorations/LPC_house_interior/interior.png",
        min_area=40,
    ),
    "ruins": SourceSpec(
        key="ruins",
        title="Desert ruins",
        path=REPO / "assets/lpc-desert-ruins/lpc-desert-ruins/desert-ruins.png",
        min_area=100,
        join_px=1,
    ),
    "plants-wood": SourceSpec(
        key="plants-wood",
        title="Flowers, plants, fungi, and wood",
        path=REPO / "assets/lpc-flowers-plants-fungi-wood/lpc-flowers-plants-fungi-wood/plants.png",
        min_area=300,
    ),
    "conifers": SourceSpec(
        key="conifers",
        title="Conifers",
        path=REPO / "assets/lpc-conifers/lpc-conifers/conifers.png",
        min_area=200,
        join_px=1,
    ),
    "home-objects": SourceSpec(
        key="home-objects",
        title="Home objects",
        path=REPO / "assets/home-objects/House Objects 1 Revised.png",
        min_area=100,
    ),
    "city-inside": SourceSpec(
        key="city-inside",
        title="City interior objects",
        path=REPO / "assets/lpc-city-inside/LPC_city_inside/city_inside.png",
        min_area=40,
    ),
    "city-outside": SourceSpec(
        key="city-outside",
        title="City exterior objects",
        path=REPO / "assets/lpc-city-outside/LPC_city_outside/city_outside.png",
        min_area=40,
    ),
    "modern-sign-poles": SourceSpec(
        key="modern-sign-poles",
        title="Modern street sign poles",
        path=REPO / "assets/lpc-modern-streets/decor/sign_poles.png",
        min_area=40,
    ),
    "modern-traffic-cones": SourceSpec(
        key="modern-traffic-cones",
        title="Modern traffic cones",
        path=REPO / "assets/lpc-modern-streets/decor/traffic_cones.png",
        min_area=40,
    ),
    "modern-trash-bins": SourceSpec(
        key="modern-trash-bins",
        title="Modern street trash bins",
        path=REPO / "assets/lpc-modern-streets/decor/trash_bins.png",
        min_area=40,
    ),
    "modern-tires": SourceSpec(
        key="modern-tires",
        title="Modern wheels and tires",
        path=REPO / "assets/lpc-modern-streets/decor/wheels_and_tires.png",
        min_area=40,
    ),
}

STATUS_COLORS = {
    "likely": (92, 190, 114, 255),
    "review": (229, 166, 52, 255),
    "merged": (210, 83, 65, 255),
}


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def direct_layout_size(
    label: str, regions: tuple[DirectSourceRegion, ...] | list[DirectSourceRegion]
) -> tuple[int, int]:
    if not regions:
        raise ValueError(f"{label}: direct source must define at least one region")
    if len(regions) > MAX_DIRECT_REGIONS:
        raise ValueError(
            f"{label}: direct source has {len(regions)} regions; limit is {MAX_DIRECT_REGIONS}"
        )
    for region_index, region in enumerate(regions):
        x, y, width, height = region.rect
        for previous in regions[:region_index]:
            previous_x, previous_y, previous_width, previous_height = previous.rect
            if (
                x < previous_x + previous_width
                and previous_x < x + width
                and y < previous_y + previous_height
                and previous_y < y + height
            ):
                raise ValueError(
                    f"{label}:{region.name}: destination rect overlaps {previous.name}"
                )
    canvas_width = max(region.rect[0] + region.rect[2] for region in regions)
    canvas_height = max(region.rect[1] + region.rect[3] for region in regions)
    if (
        canvas_width > MAX_DIRECT_COMPOSITE_DIMENSION
        or canvas_height > MAX_DIRECT_COMPOSITE_DIMENSION
        or canvas_width * canvas_height > MAX_DIRECT_COMPOSITE_PIXELS
    ):
        raise ValueError(
            f"{label}: direct composite {canvas_width}x{canvas_height} exceeds "
            "the authored source size limit"
        )
    return canvas_width, canvas_height


def materialize_source(spec: SourceSpec, repo: Path = REPO) -> SourceMaterial:
    """Load the exact image artifact whose bytes bind review and promotion."""

    if spec.direct_regions:
        if spec.path is not None or spec.direct_assets_root is None or not spec.source_label:
            raise ValueError(f"{spec.key}: invalid direct source configuration")
        canvas_width, canvas_height = direct_layout_size(spec.source_label, spec.direct_regions)
        assets_root = spec.direct_assets_root.resolve()
        regions_by_source: dict[Path, list[DirectSourceRegion]] = {}
        for region in spec.direct_regions:
            if not region.source_path.is_file():
                raise ValueError(
                    f"{spec.source_label}:{region.name}: sourceImage does not exist: "
                    f"{region.source_image}"
                )
            resolved_upstream = region.source_path.resolve()
            roots = (assets_root, *(root.resolve() for root in spec.more_assets_roots))
            if not any(resolved_upstream.is_relative_to(root) for root in roots):
                raise ValueError(
                    f"{spec.source_label}:{region.name}: sourceImage escapes assets/: "
                    f"{region.source_image}"
                )
            regions_by_source.setdefault(resolved_upstream, []).append(region)

        composite = Image.new("RGBA", (canvas_width, canvas_height), (0, 0, 0, 0))
        for upstream_path, source_regions in regions_by_source.items():
            try:
                with Image.open(upstream_path) as source:
                    upstream = source.convert("RGBA")
            except OSError as error:
                raise ValueError(
                    f"{spec.source_label}:{source_regions[0].name}: cannot read "
                    f"sourceImage {upstream_path}: {error}"
                ) from error
            for region in source_regions:
                x, y, width, height = region.rect
                if (
                    region.source_x + width > upstream.width
                    or region.source_y + height > upstream.height
                ):
                    raise ValueError(
                        f"{spec.source_label}:{region.name}: source crop "
                        f"[{region.source_x}, {region.source_y}, {width}, {height}] "
                        f"exceeds sourceImage bounds {upstream.width}x{upstream.height}"
                    )
                crop = upstream.crop(
                    (
                        region.source_x,
                        region.source_y,
                        region.source_x + width,
                        region.source_y + height,
                    )
                )
                composite.paste(crop, (x, y))
            del upstream
        encoded = io.BytesIO()
        composite.save(encoded, format="PNG")
        png_bytes = encoded.getvalue()
        return SourceMaterial(
            image=composite,
            sha256=hashlib.sha256(png_bytes).hexdigest(),
            label=spec.source_label,
        )

    if spec.path is None:
        raise ValueError(f"{spec.key}: source has neither a path nor direct regions")
    if not spec.path.is_file():
        raise FileNotFoundError(f"{spec.key}: source image not found: {spec.path}")
    with Image.open(spec.path) as source:
        image = source.convert("RGBA")
    try:
        label = str(spec.path.relative_to(repo))
    except ValueError:
        label = str(spec.path)
    return SourceMaterial(image=image, sha256=file_sha256(spec.path), label=label)


def candidate_sha256(candidate: Candidate, selection: Image.Image) -> str:
    stable = {
        "rect": candidate.rect,
        "opaqueArea": candidate.opaque_area,
        "excludedOpaqueArea": candidate.excluded_opaque_area,
        "exactComponents": candidate.exact_components,
        "tileWidth": candidate.tile_width,
        "tileHeight": candidate.tile_height,
        "footprintX": candidate.footprint_x,
        "footprintWidth": candidate.footprint_width,
        "footprintRows": candidate.footprint_rows,
    }
    if candidate.parent_candidate_id is not None:
        stable["parentCandidateId"] = candidate.parent_candidate_id
    if candidate.refinement is not None:
        stable["refinement"] = candidate.refinement
    digest = hashlib.sha256(json.dumps(stable, sort_keys=True, separators=(",", ":")).encode())
    digest.update(selection.tobytes())
    return digest.hexdigest()


def selection_sha256(candidate: Candidate, selection: Image.Image) -> str:
    """Hash the reviewed pixels independently from collision and lineage metadata."""

    stable = {
        "rect": candidate.rect,
        "width": selection.width,
        "height": selection.height,
    }
    digest = hashlib.sha256(json.dumps(stable, sort_keys=True, separators=(",", ":")).encode())
    digest.update(selection.tobytes())
    return digest.hexdigest()


def binary_alpha(image: Image.Image) -> Image.Image:
    return image.getchannel("A").point(lambda value: 255 if value else 0)


def apply_chroma_keys(
    image: Image.Image, keys: tuple[tuple[int, int, int], ...]
) -> tuple[Image.Image, int]:
    if not keys:
        return image.copy(), 0
    keyed = set(keys)
    raw = bytearray(image.convert("RGBA").tobytes())
    removed = 0
    for offset in range(0, len(raw), 4):
        if tuple(raw[offset : offset + 3]) in keyed and raw[offset + 3]:
            raw[offset : offset + 4] = b"\x00\x00\x00\x00"
            removed += 1
    return Image.frombytes("RGBA", image.size, bytes(raw)), removed


def iter_components(
    mask: Image.Image, *, keep_pixels: bool = False
) -> Iterator[ConnectedComponent]:
    """Yield four-connected components from an 8-bit binary image."""

    width, height = mask.size
    pixels = bytearray(mask.tobytes())
    seen = bytearray(len(pixels))
    for start, value in enumerate(pixels):
        if value == 0 or seen[start]:
            continue
        seen[start] = 1
        stack = [start]
        members = [] if keep_pixels else None
        area = 0
        x0 = x1 = start % width
        y0 = y1 = start // width
        while stack:
            index = stack.pop()
            area += 1
            if members is not None:
                members.append(index)
            x = index % width
            y = index // width
            x0 = min(x0, x)
            x1 = max(x1, x)
            y0 = min(y0, y)
            y1 = max(y1, y)
            if x > 0:
                neighbor = index - 1
                if pixels[neighbor] and not seen[neighbor]:
                    seen[neighbor] = 1
                    stack.append(neighbor)
            if x + 1 < width:
                neighbor = index + 1
                if pixels[neighbor] and not seen[neighbor]:
                    seen[neighbor] = 1
                    stack.append(neighbor)
            if y > 0:
                neighbor = index - width
                if pixels[neighbor] and not seen[neighbor]:
                    seen[neighbor] = 1
                    stack.append(neighbor)
            if y + 1 < height:
                neighbor = index + width
                if pixels[neighbor] and not seen[neighbor]:
                    seen[neighbor] = 1
                    stack.append(neighbor)
        yield ConnectedComponent(
            rect=(x0, y0, x1 + 1, y1 + 1),
            area=area,
            seed=(start % width, start // width),
            pixels=members,
        )


def exact_component_count(
    rect: tuple[int, int, int, int],
    selection: Image.Image,
    exact_components: list[ConnectedComponent],
) -> int:
    x0, y0, x1, y1 = rect
    return sum(
        1
        for component in exact_components
        if x0 <= component.seed[0] < x1
        and y0 <= component.seed[1] < y1
        and selection.getpixel((component.seed[0] - x0, component.seed[1] - y0))
    )


def selected_pixels(
    original: bytes,
    width: int,
    component: ConnectedComponent,
) -> tuple[tuple[int, int, int, int], int, Image.Image] | None:
    """Intersect a proximity-joined component with real alpha and retain its lasso mask."""

    assert component.pixels is not None
    selected = [index for index in component.pixels if original[index]]
    if not selected:
        return None
    xs = [index % width for index in selected]
    ys = [index // width for index in selected]
    rect = (min(xs), min(ys), max(xs) + 1, max(ys) + 1)
    local_width = rect[2] - rect[0]
    local_height = rect[3] - rect[1]
    local = bytearray(local_width * local_height)
    for index in selected:
        x = index % width - rect[0]
        y = index // width - rect[1]
        local[y * local_width + x] = 255
    return rect, len(selected), Image.frombytes("L", (local_width, local_height), bytes(local))


def proposed_footprint(
    selection: Image.Image,
    tile_width: int,
    tile_height: int,
) -> tuple[int, int, int]:
    """Mirror the production parser's bottom-band footprint proposal."""

    width, height = selection.size
    if height < 48:
        return (0, tile_width, 1)
    band_height = min(24, max(8, height // 4))
    band = selection.crop((0, height - band_height, width, height))
    data = bytearray(band.tobytes())
    good: list[int] = []
    for x in range(width):
        covered = sum(1 for y in range(band_height) if data[y * width + x])
        if covered >= band_height * 0.3:
            good.append(x)
    if not good:
        return (0, tile_width, 1)

    art_offset_x = (tile_width * TILE - width) // 2
    art_offset_y = tile_height * TILE - height
    footprint_x0 = art_offset_x + min(good)
    footprint_x1 = art_offset_x + max(good) + 1
    col0 = max(0, footprint_x0 // TILE)
    col1 = min(tile_width, math.ceil(footprint_x1 / TILE))
    local_y0 = height - band_height
    rows = min(
        tile_height,
        max(1, math.ceil((tile_height * TILE - (art_offset_y + local_y0)) / TILE)),
    )
    if footprint_x1 - footprint_x0 >= 0.8 * width or col1 <= col0:
        return (0, tile_width, rows)
    return (col0, col1 - col0, rows)


def candidate_status(
    width: int,
    height: int,
    tile_width: int,
    tile_height: int,
    fill_ratio: float,
    components: int,
) -> str:
    tile_cells = tile_width * tile_height
    if width >= 192 or height > 320 or tile_cells > 80 or components > 24:
        return "merged"
    packed_strip = (width >= 128 and height <= 64) or (height >= 128 and width <= 64)
    if (
        width > 160
        or height > 192
        or tile_cells > 24
        or components > 8
        or fill_ratio < 0.05
        or packed_strip
    ):
        return "review"
    return "likely"


def stable_values(*values: str) -> tuple[str, ...]:
    return tuple(sorted(set(values)))


def candidate_location(candidate: Candidate) -> str:
    match = re.search(r"(R\d+C\d+_\d+(?:_S\d+)*)$", candidate.candidate_id)
    return match.group(1) if match else candidate.candidate_id


def proposal(
    candidate: Candidate,
    *,
    category: str,
    prefab_class: str,
    semantic_roles: tuple[str, ...],
    zone_tags: tuple[str, ...],
    terrain_tags: tuple[str, ...],
    placement_anchors: tuple[str, ...],
    confidence: str,
    basis: tuple[str, ...],
) -> MetadataProposal:
    if candidate.status != "likely":
        confidence = (
            "low"
            if candidate.status == "merged"
            else {
                "high": "medium",
                "medium": "medium",
                "low": "low",
            }[confidence]
        )
    return MetadataProposal(
        semantic_name=f"{category}_{candidate_location(candidate)}",
        prefab_class=prefab_class,
        semantic_roles=stable_values(*semantic_roles),
        zone_tags=stable_values(*zone_tags),
        terrain_tags=stable_values(*terrain_tags),
        placement_anchors=stable_values(*placement_anchors),
        confidence=confidence,
        basis=basis,
        category=category.lower().replace("_", "-"),
        collision_recommendation=(
            "none"
            if candidate.footprint_rows == 0
            or prefab_class in {"drape", "ground-decal", "wall-mount"}
            else "footprint"
        ),
    )


def infer_metadata(spec: SourceSpec, candidate: Candidate) -> MetadataProposal:
    """Produce a deterministic first-pass taxonomy from source layout and geometry."""

    if spec.semantic_metadata is not None:
        metadata = spec.semantic_metadata
        prefab_class = str(metadata["prefabClass"])
        return MetadataProposal(
            semantic_name=str(metadata["semanticName"]),
            prefab_class=prefab_class,
            semantic_roles=tuple(metadata["semanticRoles"]),
            zone_tags=tuple(metadata["zoneTags"]),
            terrain_tags=tuple(metadata["terrainTags"]),
            placement_anchors=tuple(metadata["placementAnchors"]),
            confidence="medium" if candidate.status != "merged" else "low",
            basis=("generated-source-manifest", "generation-prompt", "candidate-geometry"),
            category=str(metadata["semanticName"]).lower().replace("_", "-"),
            collision_recommendation=(
                "none"
                if candidate.footprint_rows == 0
                or prefab_class in {"drape", "ground-decal", "wall-mount"}
                else "footprint"
            ),
        )

    x0, y0, x1, y1 = candidate.rect
    width = x1 - x0
    height = y1 - y0
    cells = candidate.tile_width * candidate.tile_height
    source_basis = ("source-family", "source-region", "candidate-geometry")

    if spec.key == "conifers":
        snow = y0 >= 224
        return proposal(
            candidate,
            category="CONIFER_SNOW" if snow else "CONIFER_GREEN",
            prefab_class="flora",
            semantic_roles=("conifer", "tree", "vegetation"),
            zone_tags=("exterior", "wilderness", "winter" if snow else "woodland"),
            terrain_tags=("snow", "soil") if snow else ("soil",),
            placement_anchors=("feature-end", "freestanding"),
            confidence="high",
            basis=source_basis,
        )

    if spec.key == "plants-wood":
        if y0 < 288:
            category, roles, prefab_class = (
                "FLOWERING_PLANT",
                ("flower", "vegetation"),
                "flora",
            )
        elif y0 < 448:
            category, roles, prefab_class = (
                "GRASS_OR_REED",
                ("ground-cover", "vegetation"),
                "flora",
            )
        elif y0 < 672:
            category, roles, prefab_class = (
                "FUNGUS_OR_VINE",
                ("fungus-or-vine", "vegetation"),
                "flora",
            )
        elif y0 < 864:
            category, roles, prefab_class = "SHRUB", ("shrub", "vegetation"), "flora"
        elif width >= height * 1.5:
            category, roles, prefab_class = (
                "FALLEN_WOOD",
                ("deadwood", "natural-prop"),
                "prop",
            )
        else:
            category, roles, prefab_class = (
                "WOODLAND_FLORA",
                ("tree-or-shrub", "vegetation"),
                "flora",
            )
        return proposal(
            candidate,
            category=category,
            prefab_class=prefab_class,
            semantic_roles=roles,
            zone_tags=("exterior", "garden", "wilderness"),
            terrain_tags=("soil",),
            placement_anchors=("feature-end", "freestanding"),
            confidence="medium",
            basis=source_basis,
        )

    if spec.key == "ruins":
        if y0 < 320 or cells > 16:
            category, prefab_class, roles, anchors = (
                "DESERT_RUIN_STRUCTURE",
                "structure",
                ("architecture", "ruin"),
                ("structure",),
            )
        elif y0 < 704 and height >= width:
            category, prefab_class, roles, anchors = (
                "DESERT_RUIN_COLUMN",
                "structure",
                ("architecture", "column", "ruin"),
                ("freestanding", "structure"),
            )
        elif y0 >= 800 and height <= 48:
            category, prefab_class, roles, anchors = (
                "DESERT_RUIN_DEBRIS",
                "ground-decal",
                ("debris", "ruin"),
                ("decal", "patch"),
            )
        else:
            category, prefab_class, roles, anchors = (
                "DESERT_RUIN_ORNAMENT",
                "prop",
                ("architectural-ornament", "ruin"),
                ("feature-end", "freestanding"),
            )
        return proposal(
            candidate,
            category=category,
            prefab_class=prefab_class,
            semantic_roles=roles,
            zone_tags=("desert", "exterior", "ruins"),
            terrain_tags=("sand", "stone"),
            placement_anchors=anchors,
            confidence="medium",
            basis=source_basis,
        )

    if spec.key == "medieval":
        if y0 < 192 and x0 < 208:
            category, prefab_class, roles, zones, anchors = (
                "MEMORIAL_MARKER",
                "prop",
                ("memorial", "marker"),
                ("cemetery", "exterior", "settlement"),
                ("feature-end", "freestanding"),
            )
        elif y0 < 192 and x0 >= 384:
            category, prefab_class, roles, zones, anchors = (
                "HANGING_SIGN_OR_BANNER",
                "wall-mount",
                ("banner-or-sign", "wayfinding"),
                ("exterior", "market", "settlement"),
                ("structure",),
            )
        elif y0 < 416:
            category, prefab_class, roles, zones, anchors = (
                "SETTLEMENT_FIXTURE",
                "structure" if cells > 12 else "prop",
                ("civic-fixture", "settlement-decor"),
                ("exterior", "settlement"),
                ("feature-end", "freestanding"),
            )
        elif y0 < 704:
            category, prefab_class, roles, zones, anchors = (
                "VILLAGE_FURNISHING",
                "structure" if cells > 12 else "prop",
                ("furnishing", "settlement-prop"),
                ("exterior", "settlement"),
                ("feature-end", "freestanding"),
            )
        elif y0 < 1056:
            category, prefab_class, roles, zones, anchors = (
                "AGRICULTURAL_PROP",
                "prop",
                ("agricultural", "storage-or-cart"),
                ("exterior", "farm", "settlement"),
                ("feature-end", "freestanding"),
            )
        elif y0 < 1536:
            category, prefab_class, roles, zones, anchors = (
                "MARKET_FIXTURE",
                "structure" if cells > 12 else "prop",
                ("market", "vendor-fixture"),
                ("exterior", "market", "settlement"),
                ("freestanding", "structure") if cells > 12 else ("freestanding",),
            )
        else:
            category, prefab_class, roles, zones, anchors = (
                "CAMP_STRUCTURE" if cells > 12 else "CAMP_PROP",
                "structure" if cells > 12 else "prop",
                ("camp", "shelter-or-activity"),
                ("camp", "exterior", "settlement"),
                ("freestanding", "structure") if cells > 12 else ("freestanding",),
            )
        return proposal(
            candidate,
            category=category,
            prefab_class=prefab_class,
            semantic_roles=roles,
            zone_tags=zones,
            terrain_tags=("floor", "soil"),
            placement_anchors=anchors,
            confidence="medium",
            basis=source_basis,
        )

    if spec.key == "interior":
        wall_mounted = height <= 32 and width >= 48
        hearth = x0 >= 288 and y0 >= 64
        grouped = candidate.status == "merged" or cells > 16
        if hearth:
            category, prefab_class, roles, anchors = (
                "HEARTH_FIXTURE",
                "structure",
                ("hearth", "interior-fixture"),
                ("structure",),
            )
        elif wall_mounted:
            category, prefab_class, roles, anchors = (
                "WALL_FURNISHING",
                "wall-mount",
                ("decor", "interior-furnishing"),
                ("structure",),
            )
        elif grouped:
            category, prefab_class, roles, anchors = (
                "INTERIOR_FIXTURE_GROUP",
                "structure",
                ("furnishing-group", "interior-fixture"),
                ("freestanding", "structure"),
            )
        else:
            category, prefab_class, roles, anchors = (
                "HOUSEHOLD_OBJECT",
                "prop",
                ("household", "interior-furnishing"),
                ("freestanding",),
            )
        return proposal(
            candidate,
            category=category,
            prefab_class=prefab_class,
            semantic_roles=roles,
            zone_tags=("interior", "settlement"),
            terrain_tags=("floor",),
            placement_anchors=anchors,
            confidence="medium",
            basis=source_basis,
        )

    if spec.key == "home-objects":
        grouped = candidate.status == "merged" or cells > 16
        return proposal(
            candidate,
            category="HOME_FURNISHING_GROUP" if grouped else "HOME_FURNISHING",
            prefab_class="structure" if grouped else "prop",
            semantic_roles=("furnishing-group" if grouped else "furnishing", "household"),
            zone_tags=("interior", "settlement"),
            terrain_tags=("floor",),
            placement_anchors=("freestanding", "structure") if grouped else ("freestanding",),
            confidence="low" if grouped else "medium",
            basis=source_basis,
        )

    if spec.key == "city-inside":
        grouped = candidate.status in {"merged", "review"} or cells > 16
        return proposal(
            candidate,
            category="CITY_INTERIOR_FIXTURE_GROUP" if grouped else "CITY_INTERIOR_FURNISHING",
            prefab_class="structure" if grouped else "prop",
            semantic_roles=(
                "furnishing-group" if grouped else "furnishing",
                "urban-interior",
            ),
            zone_tags=("interior", "settlement", "urban"),
            terrain_tags=("floor",),
            placement_anchors=("freestanding", "structure") if grouped else ("freestanding",),
            confidence="low" if grouped else "medium",
            basis=source_basis,
        )

    if spec.key == "city-outside":
        grouped = candidate.status == "merged" or cells > 16
        banner = x0 >= 640 and 96 <= y0 < 224
        facade_mount = (576 <= x0 < 640 and y0 < 160) or (340 <= x0 < 400 and y0 >= 352)
        market_fixture = x0 < 288 and y0 >= 352
        if banner:
            category, prefab_class, roles, anchors = (
                "CITY_BANNER",
                "drape",
                ("banner", "urban-exterior"),
                ("structure",),
            )
        elif facade_mount:
            category, prefab_class, roles, anchors = (
                "CITY_FACADE_ORNAMENT",
                "wall-mount",
                ("architectural-ornament", "urban-exterior"),
                ("structure",),
            )
        elif market_fixture:
            category, prefab_class, roles, anchors = (
                "CITY_MARKET_FIXTURE",
                "structure",
                ("market", "urban-exterior"),
                ("freestanding", "structure"),
            )
        elif grouped:
            category, prefab_class, roles, anchors = (
                "CITY_EXTERIOR_STRUCTURE_GROUP",
                "structure",
                ("architecture", "urban-exterior"),
                ("structure",),
            )
        else:
            category, prefab_class, roles, anchors = (
                "CITY_EXTERIOR_PROP",
                "prop",
                ("street-furnishing", "urban-exterior"),
                ("feature-end", "freestanding"),
            )
        return proposal(
            candidate,
            category=category,
            prefab_class=prefab_class,
            semantic_roles=roles,
            zone_tags=("exterior", "settlement", "urban"),
            terrain_tags=("floor", "pavement"),
            placement_anchors=anchors,
            confidence="low" if grouped else "medium",
            basis=source_basis,
        )

    modern_source = spec.key.startswith("modern-")
    if modern_source:
        if spec.key == "modern-sign-poles":
            category = "STREET_SIGN_POLE" if height > 32 else "STREET_SIGN_POLE_PART"
            roles = ("sign-support", "wayfinding")
        elif spec.key == "modern-traffic-cones":
            category = "TRAFFIC_CONE"
            roles = ("road-safety", "traffic-control")
        elif spec.key == "modern-trash-bins":
            category = "STREET_TRASH_BIN" if height > 16 else "STREET_TRASH_BIN_LID"
            roles = ("street-furnishing", "waste-container")
        else:
            category = "TIRE_STACK" if height > 32 else "VEHICLE_WHEEL_OR_TIRE"
            roles = ("salvage", "vehicle-part")
        return proposal(
            candidate,
            category=category,
            prefab_class="prop",
            semantic_roles=roles,
            zone_tags=("exterior", "industrial", "roadside"),
            terrain_tags=("floor", "pavement"),
            placement_anchors=("feature-end", "freestanding"),
            confidence="high" if spec.key == "modern-traffic-cones" else "medium",
            basis=("source-file", "candidate-geometry"),
        )

    source_slug = re.sub(r"[^A-Z0-9]+", "_", spec.key.upper()).strip("_")
    return proposal(
        candidate,
        category=f"{source_slug}_ASSET",
        prefab_class="prop",
        semantic_roles=("decorative-object",),
        zone_tags=("settlement",),
        terrain_tags=("floor",),
        placement_anchors=("freestanding",),
        confidence="low",
        basis=("source-family", "candidate-geometry"),
    )


def detect_candidates(image: Image.Image, spec: SourceSpec) -> Discovery:
    mask = binary_alpha(image)
    exact_components = list(iter_components(mask))
    if spec.isolated:
        rect = mask.getbbox()
        if rect is None:
            return Discovery([], {}, 0, 0, 1)
        selection = mask.crop(rect)
        area = opaque_area(selection)
        width = rect[2] - rect[0]
        height = rect[3] - rect[1]
        if area < spec.min_area or width < 6 or height < 6:
            return Discovery([], {}, len(exact_components), 1, 1)
        kept = [(rect, area, len(exact_components), selection)]
        grouped_count = 1
        discarded = 0
    elif spec.regions:
        # Owner-authored rectangles: one candidate per rect, cropped to its
        # tight alpha bbox (matching the isolated path's getbbox framing).
        kept = []
        discarded = 0
        for x0, y0, x1, y1 in spec.regions:
            box = mask.crop((x0, y0, x1, y1)).getbbox()
            if box is None:
                discarded += 1
                continue
            rect = (x0 + box[0], y0 + box[1], x0 + box[2], y0 + box[3])
            if spec.keep_frame:
                rect = (x0, y0, x1, y1)
            selection = mask.crop(rect)
            area = opaque_area(selection)
            width = rect[2] - rect[0]
            height = rect[3] - rect[1]
            if area < spec.min_area or width < 6 or height < 6:
                discarded += 1
                continue
            kept.append(
                (rect, area, exact_component_count(rect, selection, exact_components), selection)
            )
        grouped_count = len(kept)
    else:
        grouped_mask = (
            mask.filter(ImageFilter.MaxFilter(spec.join_px * 2 + 1)) if spec.join_px else mask
        )
        original = mask.tobytes()
        kept = []
        discarded = 0
        grouped_count = 0
        for grouped_component in iter_components(grouped_mask, keep_pixels=True):
            grouped_count += 1
            selected = selected_pixels(original, mask.width, grouped_component)
            if selected is None:
                discarded += 1
                continue
            rect, area, selection = selected
            width = rect[2] - rect[0]
            height = rect[3] - rect[1]
            if area < spec.min_area or width < 6 or height < 6:
                discarded += 1
                continue
            kept.append(
                (rect, area, exact_component_count(rect, selection, exact_components), selection)
            )

    candidates: list[Candidate] = []
    selection_masks: dict[str, Image.Image] = {}
    for index, (rect, area, components, selection) in enumerate(
        sorted(kept, key=lambda item: (item[0][1], item[0][0])), start=1
    ):
        width = rect[2] - rect[0]
        height = rect[3] - rect[1]
        tile_width = max(1, math.ceil(width / TILE))
        tile_height = max(1, math.ceil(height / TILE))
        fill_ratio = area / (width * height)
        footprint_x, footprint_width, footprint_rows = proposed_footprint(
            selection, tile_width, tile_height
        )
        slug = re.sub(r"[^A-Z0-9]+", "_", spec.key.upper()).strip("_")
        candidate_id = f"{slug}_R{rect[1] // TILE:02d}C{rect[0] // TILE:02d}_{index:03d}"
        selection_masks[candidate_id] = selection
        candidates.append(
            Candidate(
                candidate_id=candidate_id,
                rect=rect,
                opaque_area=area,
                excluded_opaque_area=max(0, mask.crop(rect).histogram()[255] - area),
                fill_ratio=round(fill_ratio, 4),
                exact_components=components,
                tile_width=tile_width,
                tile_height=tile_height,
                footprint_x=footprint_x,
                footprint_width=footprint_width,
                footprint_rows=footprint_rows,
                status=candidate_status(
                    width,
                    height,
                    tile_width,
                    tile_height,
                    fill_ratio,
                    components,
                ),
            )
        )
    return Discovery(
        candidates=candidates,
        selection_masks=selection_masks,
        exact_component_count=len(exact_components),
        grouped_component_count=grouped_count,
        discarded_component_count=discarded,
    )


def opaque_area(mask: Image.Image) -> int:
    return mask.histogram()[255]


def trimmed_selection(
    selection: Image.Image,
    x: int,
    y: int,
) -> tuple[tuple[int, int, int, int], Image.Image] | None:
    box = selection.getbbox()
    if box is None:
        return None
    return (
        (x + box[0], y + box[1], x + box[2], y + box[3]),
        selection.crop(box),
    )


def grid_edges(start: int, end: int, pitch: int) -> list[int]:
    first = math.ceil(start / pitch) * pitch
    return [start, *range(first, end, pitch), end]


def grid_split_regions(
    candidate: Candidate,
    selection: Image.Image,
    unit: tuple[int, int],
    min_area: int,
) -> list[tuple[tuple[int, int, int, int], Image.Image]]:
    """Partition a reviewed packed sheet on its global authoring grid."""

    x0, y0, x1, y1 = candidate.rect
    xs = grid_edges(x0, x1, unit[0])
    ys = grid_edges(y0, y1, unit[1])
    regions: list[tuple[tuple[int, int, int, int], Image.Image]] = []
    seen: set[tuple[int, int, int, int]] = set()
    for gy0, gy1 in zip(ys, ys[1:]):
        for gx0, gx1 in zip(xs, xs[1:]):
            local = selection.crop((gx0 - x0, gy0 - y0, gx1 - x0, gy1 - y0))
            if opaque_area(local) < min_area:
                continue
            trimmed = trimmed_selection(local, gx0, gy0)
            if trimmed is not None and trimmed[0] not in seen:
                seen.add(trimmed[0])
                regions.append(trimmed)
    return sorted(regions, key=lambda item: (item[0][1], item[0][0]))


def reviewed_split_regions(
    spec: SourceSpec,
    candidate: Candidate,
    selection: Image.Image,
    record: dict[str, object],
) -> tuple[list[tuple[tuple[int, int, int, int], Image.Image]], str, str]:
    """Turn owner split feedback into the next deterministic crop attempt."""

    note = str(record.get("note", "")).lower()
    if spec.key == "home-objects":
        if candidate.parent_candidate_id is None:
            return (
                grid_split_regions(candidate, selection, (64, 64), 24),
                "owner-grid-64x64",
                "Owner requested separation of grid-packed home furnishings.",
            )
        unit = (32, 64) if "two beds" in note or "two cabinets" in note else (32, 32)
        return (
            grid_split_regions(candidate, selection, unit, 12),
            f"owner-grid-{unit[0]}x{unit[1]}",
            "Owner requested a finer split of a previously generated home-object crop.",
        )
    if spec.key == "interior":
        unit = (32, 32) if candidate.parent_candidate_id is not None else (64, 32)
        return (
            grid_split_regions(candidate, selection, unit, 12),
            f"owner-grid-{unit[0]}x{unit[1]}",
            "Owner requested separation on the authored interior-object grid.",
        )
    if spec.key == "conifers":
        return (
            conifer_split_regions(candidate, selection, max(24, spec.min_area // 3)),
            "owner-conifer-split",
            (
                "Owner requested separate conifers; retry preserves canopy/trunk rows "
                "and cuts only between authored tree variants."
            ),
        )

    regions = organic_split_regions(
        candidate,
        selection,
        max(24, spec.min_area // 3),
        allow_horizontal_valleys=True,
    )
    if len(regions) <= 1 and spec.key == "plants-wood" and candidate.tile_width > 1:
        regions = grid_split_regions(candidate, selection, (32, 32), 24)
        return (
            regions,
            "owner-grid-32x32",
            "Organic separation stalled; retry uses the authored plant-object grid.",
        )
    return (
        regions,
        "owner-organic-split",
        "Owner requested separation at transparent gaps and deep profile valleys.",
    )


def projection(mask: Image.Image, axis: int) -> list[int]:
    width, height = mask.size
    pixels = bytearray(mask.tobytes())
    if axis == 0:
        return [sum(bool(pixels[y * width + x]) for y in range(height)) for x in range(width)]
    return [sum(bool(pixels[y * width + x]) for x in range(width)) for y in range(height)]


def split_area(mask: Image.Image, axis: int, at: int) -> tuple[int, int]:
    if axis == 0:
        return (
            opaque_area(mask.crop((0, 0, at, mask.height))),
            opaque_area(mask.crop((at, 0, mask.width, mask.height))),
        )
    return (
        opaque_area(mask.crop((0, 0, mask.width, at))),
        opaque_area(mask.crop((0, at, mask.width, mask.height))),
    )


def best_gap_cut(
    mask: Image.Image,
    min_area: int,
    axes: tuple[int, ...] = (0, 1),
) -> tuple[int, int] | None:
    best: tuple[int, int, int] | None = None
    for axis in axes:
        values = projection(mask, axis)
        index = 0
        while index < len(values):
            if values[index]:
                index += 1
                continue
            end = index + 1
            while end < len(values) and values[end] == 0:
                end += 1
            at = (index + end) // 2
            left, right = split_area(mask, axis, at)
            if left >= min_area and right >= min_area:
                score = end - index
                if best is None or score > best[0]:
                    best = (score, axis, at)
            index = end
    return None if best is None else (best[1], best[2])


def best_valley_cut(
    mask: Image.Image,
    min_area: int,
    *,
    allow_horizontal: bool,
    threshold: float,
) -> tuple[int, int] | None:
    best: tuple[float, int, int] | None = None
    axes = (0, 1) if allow_horizontal else (0,)
    for axis in axes:
        values = projection(mask, axis)
        radius = min(4, max(1, len(values) // 16))
        smooth = [
            sum(values[max(0, i - radius) : min(len(values), i + radius + 1)])
            / len(values[max(0, i - radius) : min(len(values), i + radius + 1)])
            for i in range(len(values))
        ]
        margin = min(24, max(8, len(values) // 5))
        for index in range(margin, len(values) - margin):
            left_peak = max(smooth[:index], default=0)
            right_peak = max(smooth[index:], default=0)
            flank = min(left_peak, right_peak)
            if flank <= 0:
                continue
            ratio = smooth[index] / flank
            if ratio >= threshold:
                continue
            left, right = split_area(mask, axis, index)
            if left < min_area or right < min_area:
                continue
            if best is None or ratio < best[0]:
                best = (ratio, axis, index)
    return None if best is None else (best[1], best[2])


def organic_split_regions(
    candidate: Candidate,
    selection: Image.Image,
    min_area: int,
    *,
    allow_horizontal_valleys: bool,
    gap_axes: tuple[int, ...] = (0, 1),
    threshold: float = 0.64,
) -> list[tuple[tuple[int, int, int, int], Image.Image]]:
    """Split reviewed organic clusters at transparent gaps, then deep valleys."""

    def visit(
        mask: Image.Image,
        x: int,
        y: int,
        depth: int,
    ) -> list[tuple[tuple[int, int, int, int], Image.Image]]:
        trimmed = trimmed_selection(mask, x, y)
        if trimmed is None:
            return []
        rect, current = trimmed
        x0, y0, _, _ = rect
        if depth >= 6 or opaque_area(current) < min_area * 2:
            return [(rect, current)]
        cut = best_gap_cut(current, min_area, gap_axes)
        if cut is None:
            cut = best_valley_cut(
                current,
                min_area,
                allow_horizontal=allow_horizontal_valleys,
                threshold=threshold,
            )
        if cut is None:
            return [(rect, current)]
        axis, at = cut
        if axis == 0:
            raw_parts = [
                (current.crop((0, 0, at, current.height)), x0, y0),
                (current.crop((at, 0, current.width, current.height)), x0 + at, y0),
            ]
        else:
            raw_parts = [
                (current.crop((0, 0, current.width, at)), x0, y0),
                (current.crop((0, at, current.width, current.height)), x0, y0 + at),
            ]
        parts = [item for raw in raw_parts for item in visit(*raw, depth + 1)]
        return parts if len(parts) > 1 else [(rect, current)]

    return visit(selection, candidate.rect[0], candidate.rect[1], 0)


def conifer_split_regions(
    candidate: Candidate,
    selection: Image.Image,
    min_area: int,
) -> list[tuple[tuple[int, int, int, int], Image.Image]]:
    """Respect authored conifer rows so internal canopy gaps never become cuts."""

    x0, y0, x1, y1 = candidate.rect

    def vertical_only(
        rect: tuple[int, int, int, int],
        mask: Image.Image,
    ) -> list[tuple[tuple[int, int, int, int], Image.Image]]:
        local_candidate = replace(candidate, rect=rect)
        return organic_split_regions(
            local_candidate,
            mask,
            min_area,
            allow_horizontal_valleys=False,
            gap_axes=(0,),
        )

    if candidate.tile_height >= 10 and candidate.tile_width >= 6 and selection.height >= 448:
        offsets = [0, 96, 224, 320, y1 - y0]
        bands = [
            (
                (x0, y0 + start, x1, y0 + end),
                selection.crop((0, start, selection.width, end)),
            )
            for start, end in zip(offsets, offsets[1:])
            if start < selection.height and end <= selection.height
        ]
        return [part for rect, mask in bands for part in vertical_only(rect, mask)]

    if candidate.tile_height > candidate.tile_width * 1.5:
        values = projection(selection, 1)
        cuts: list[int] = []
        index = 0
        while index < len(values):
            if values[index]:
                index += 1
                continue
            end = index + 1
            while end < len(values) and values[end] == 0:
                end += 1
            at = (index + end) // 2
            left, right = split_area(selection, 1, at)
            if left >= min_area and right >= min_area:
                cuts.append(at)
            index = end
        if cuts:
            at = max(cuts)
            raw = [
                ((x0, y0, x1, y0 + at), selection.crop((0, 0, selection.width, at))),
                ((x0, y0 + at, x1, y1), selection.crop((0, at, selection.width, selection.height))),
            ]
            return [part for rect, mask in raw for part in vertical_only(rect, mask)]

    return vertical_only(candidate.rect, selection)


def refined_candidate(
    parent: Candidate,
    source_mask: Image.Image,
    rect: tuple[int, int, int, int],
    selection: Image.Image,
    index: int,
    refinement: str,
    retry_reason: str,
) -> Candidate:
    width = rect[2] - rect[0]
    height = rect[3] - rect[1]
    tile_width = max(1, math.ceil(width / TILE))
    tile_height = max(1, math.ceil(height / TILE))
    area = opaque_area(selection)
    components = sum(1 for _ in iter_components(selection))
    footprint_x, footprint_width, footprint_rows = proposed_footprint(
        selection, tile_width, tile_height
    )
    return Candidate(
        candidate_id=f"{parent.candidate_id}_S{index:02d}",
        rect=rect,
        opaque_area=area,
        excluded_opaque_area=max(0, opaque_area(source_mask.crop(rect)) - area),
        fill_ratio=round(area / (width * height), 4),
        exact_components=components,
        tile_width=tile_width,
        tile_height=tile_height,
        footprint_x=footprint_x,
        footprint_width=footprint_width,
        footprint_rows=footprint_rows,
        status=candidate_status(
            width, height, tile_width, tile_height, area / (width * height), components
        ),
        parent_candidate_id=parent.candidate_id,
        refinement=refinement,
        retry_reason=retry_reason,
    )


def load_review_decisions(path: Path | None) -> dict[str, dict[str, object]]:
    if path is None or not path.is_file():
        return {}
    document = json.loads(path.read_text())
    if document.get("schemaVersion") != "prop-candidate-decisions@1":
        raise ValueError(f"{path}: unsupported prop candidate decision schema")
    decisions = document.get("decisions")
    if not isinstance(decisions, dict):
        raise ValueError(f"{path}: decisions must be an object")
    return {key: value for key, value in decisions.items() if isinstance(value, dict)}


def load_review_retries(path: Path | None) -> dict[str, dict[str, object]]:
    if path is None or not path.is_file():
        return {}
    document = json.loads(path.read_text())
    if document.get("schemaVersion") != "prop-candidate-retries@1":
        raise ValueError(f"{path}: unsupported prop candidate retry schema")
    retries = document.get("retries")
    if not isinstance(retries, dict):
        raise ValueError(f"{path}: retries must be an object")
    return {key: value for key, value in retries.items() if isinstance(value, dict)}


def semantic_field_value(field_name: str, raw: object, path: Path, entry_id: str) -> object:
    prefix = f"{path}:{entry_id}:{field_name}"
    if field_name == "semanticName":
        if (
            not isinstance(raw, str)
            or not SEMANTIC_NAME_RE.fullmatch(raw)
            or SEMANTIC_PLACEHOLDER_RE.search(raw)
        ):
            raise ValueError(f"{prefix}: invalid semantic name")
        return raw
    if field_name == "prefabClass":
        if not isinstance(raw, str) or raw not in PREFAB_CLASSES:
            raise ValueError(f"{prefix}: unsupported prefab class")
        return raw
    if not isinstance(raw, list) or not raw:
        raise ValueError(f"{prefix}: expected a non-empty list")
    if not all(isinstance(value, str) and STABLE_ID_RE.fullmatch(value) for value in raw):
        raise ValueError(f"{prefix}: values must be sorted unique stable ids")
    if raw != sorted(set(raw)):
        raise ValueError(f"{prefix}: values must be sorted unique stable ids")
    if field_name == "placementAnchors" and not set(raw) <= PLACEMENT_ANCHORS:
        raise ValueError(f"{prefix}: unsupported placement anchor")
    return raw


def load_generated_sources(
    path: Path = DEFAULT_GENERATED_SOURCES,
    repo: Path = REPO,
) -> list[GeneratedSourceSpec]:
    if not path.is_file():
        return []
    document = json.loads(path.read_text())
    if document.get("schemaVersion") != GENERATED_SOURCE_SCHEMA:
        raise ValueError(f"{path}: unsupported generated prop source schema")

    promotion = document.get("promotion")
    records = document.get("sources")
    if not isinstance(promotion, dict) or not isinstance(records, list):
        raise ValueError(f"{path}: promotion must be an object and sources must be a list")
    atlas_key = promotion.get("atlasKey")
    pack_name = promotion.get("packName")
    retone = promotion.get("retone")
    copyright_notice = promotion.get("copyright")
    if (
        not isinstance(atlas_key, str)
        or not STABLE_ID_RE.fullmatch(atlas_key)
        or not isinstance(pack_name, str)
        or not STABLE_ID_RE.fullmatch(pack_name)
        or retone not in {"oklab", "lut"}
        or not isinstance(copyright_notice, str)
        or not copyright_notice.strip()
    ):
        raise ValueError(f"{path}: invalid generated promotion configuration")

    root = repo.resolve()
    generated_root = (root / "assets/generated").resolve()
    sources: list[GeneratedSourceSpec] = []
    seen: set[str] = set()
    for index, record in enumerate(records):
        label = f"{path}:sources[{index}]"
        if not isinstance(record, dict):
            raise ValueError(f"{label}: source must be an object")
        key = record.get("key")
        title = record.get("title")
        relative_path = record.get("path")
        min_area = record.get("minArea", 1)
        join_px = record.get("joinPx", 0)
        chroma_keys = record.get("chromaKeys", [])
        provenance = record.get("provenance")
        semantics = record.get("semantics")
        if (
            not isinstance(key, str)
            or not key.startswith("generated-")
            or not STABLE_ID_RE.fullmatch(key)
            or key in seen
            or key in BUILTIN_SOURCES
        ):
            raise ValueError(f"{label}: invalid or duplicate generated source key")
        if not isinstance(title, str) or not title.strip():
            raise ValueError(f"{label}: title must be a non-empty string")
        if not isinstance(relative_path, str) or Path(relative_path).is_absolute():
            raise ValueError(f"{label}: path must be repository-relative")
        source_path = (root / relative_path).resolve()
        if not source_path.is_relative_to(generated_root) or source_path.suffix.lower() != ".png":
            raise ValueError(f"{label}: path must be a PNG under assets/generated")
        if not source_path.is_file():
            raise ValueError(f"{label}: source PNG does not exist")
        if not isinstance(min_area, int) or isinstance(min_area, bool) or min_area < 1:
            raise ValueError(f"{label}: minArea must be a positive integer")
        if not isinstance(join_px, int) or isinstance(join_px, bool) or join_px < 0:
            raise ValueError(f"{label}: joinPx must be a non-negative integer")
        if not isinstance(chroma_keys, list) or not all(
            isinstance(color, list)
            and len(color) == 3
            and all(isinstance(channel, int) and 0 <= channel <= 255 for channel in color)
            for color in chroma_keys
        ):
            raise ValueError(f"{label}: chromaKeys must contain RGB triplets")

        if not isinstance(provenance, dict):
            raise ValueError(f"{label}: provenance must be an object")
        required_provenance = {
            "provider",
            "model",
            "prompt",
            "generatedAt",
            "license",
            "generationCredits",
            "settings",
        }
        if not required_provenance <= set(provenance):
            raise ValueError(f"{label}: provenance is missing required fields")
        if not all(
            isinstance(provenance[field], str) and str(provenance[field]).strip()
            for field in ("provider", "model", "prompt", "generatedAt", "license")
        ):
            raise ValueError(f"{label}: provenance strings must be non-empty")
        try:
            generated_at = datetime.fromisoformat(
                str(provenance["generatedAt"]).replace("Z", "+00:00")
            )
        except ValueError as error:
            raise ValueError(f"{label}: generatedAt must be an ISO-8601 timestamp") from error
        if generated_at.tzinfo is None:
            raise ValueError(f"{label}: generatedAt must include a timezone")
        credits = provenance["generationCredits"]
        if not isinstance(credits, int) or isinstance(credits, bool) or credits < 0:
            raise ValueError(f"{label}: generationCredits must be a non-negative integer")
        if provenance["license"] != "project-owned" or not isinstance(provenance["settings"], dict):
            raise ValueError(
                f"{label}: generated art must record project-owned output and settings"
            )

        if not isinstance(semantics, dict) or set(semantics) != set(SEMANTIC_FIELDS):
            raise ValueError(f"{label}: semantics must define every review field")
        normalized_semantics = {
            field_name: semantic_field_value(field_name, semantics[field_name], path, key)
            for field_name in SEMANTIC_FIELDS
        }
        seen.add(key)
        sources.append(
            GeneratedSourceSpec(
                source=SourceSpec(
                    key=key,
                    title=title,
                    path=source_path,
                    min_area=min_area,
                    join_px=join_px,
                    chroma_keys=tuple(tuple(color) for color in chroma_keys),
                    isolated=True,
                    provenance=dict(provenance),
                    semantic_metadata=normalized_semantics,
                ),
                atlas_key=atlas_key,
                pack_name=pack_name,
                retone=retone,
                copyright=copyright_notice,
            )
        )
    return sources


def load_authored_sources(
    path: Path = DEFAULT_AUTHORED_SOURCES,
    repo: Path = REPO,
    *,
    require_direct_assets: bool = True,
    game: str | None = None,
) -> list[AuthoredSourceSpec]:
    """Load owner-authored sprite rectangles.

    A source either carves rectangles from one existing sheet or builds the
    equivalent sheet in memory from per-region upstream crops. Direct calls
    validate those assets by default; the module registry opts into lazy asset
    validation so asset-free imports remain available. Detection is bypassed;
    each rect becomes one deterministic candidate. A game's own sources may also
    be cut from pictures under its games/<game>/assets/.
    """
    if not path.is_file():
        return []
    document = json.loads(path.read_text())
    if document.get("schemaVersion") != AUTHORED_SOURCE_SCHEMA:
        raise ValueError(f"{path}: unsupported authored prop source schema")
    records = document.get("sources")
    if not isinstance(records, list):
        raise ValueError(f"{path}: sources must be a list")
    root = repo.resolve()
    assets_root = root / "assets"
    game_assets = None
    if game:
        # One of the engine's own packs says so in its name: "themes/offices".
        game_assets = (*(game.split("/") if "/" in game else ("games", game)), "assets")
    result: list[AuthoredSourceSpec] = []
    seen: set[str] = set()
    for index, record in enumerate(records):
        label = f"{path}:sources[{index}]"
        if not isinstance(record, dict):
            raise ValueError(f"{label}: source must be an object")
        key = record.get("key")
        title = record.get("title")
        relative_path = record.get("path")
        keep_frame = record.get("keepFrame", False)
        promotion = record.get("promotion")
        prefabs = record.get("prefabs")
        if (
            not isinstance(key, str)
            or not key.startswith("authored-")
            or not STABLE_ID_RE.fullmatch(key)
            or key in seen
            or key in BUILTIN_SOURCES
        ):
            raise ValueError(f"{label}: invalid or duplicate authored source key")
        if not isinstance(title, str) or not title.strip():
            raise ValueError(f"{label}: title must be a non-empty string")
        if not isinstance(keep_frame, bool):
            raise ValueError(f"{label}: keepFrame must be true or false")

        prefab_items = prefabs.items() if isinstance(prefabs, dict) else ()
        direct_fields = ("sourceImage", "sourceX", "sourceY")
        has_direct_fields = any(
            isinstance(prefab, dict) and any(field in prefab for field in direct_fields)
            for _, prefab in prefab_items
        )
        has_sheet_path = "path" in record
        if has_sheet_path and has_direct_fields:
            raise ValueError(
                f"{label}: path sheet form cannot be mixed with per-region sourceImage fields"
            )
        direct = not has_sheet_path
        if direct and not has_direct_fields:
            raise ValueError(
                f"{label}: source must declare either path or per-region sourceImage fields"
            )

        source_path: Path | None = None
        if not direct:
            if not isinstance(relative_path, str) or Path(relative_path).is_absolute():
                raise ValueError(f"{label}: path must be repository-relative")
            relative = Path(relative_path)
            # Reject traversal on the literal path (not resolve()) so a symlinked
            # assets/ in a git worktree still validates as in-repository.
            if ".." in relative.parts or relative.suffix.lower() != ".png":
                raise ValueError(f"{label}: path must be a repository-relative PNG")
            source_path = root / relative
            if not source_path.is_file():
                # Existing sheets point at gitignored asset packs. Keep their
                # asset-free import behavior unchanged; direct sources are
                # validated separately and always fail closed when a crop is absent.
                continue

        if not isinstance(promotion, dict):
            raise ValueError(f"{label}: promotion must be an object")
        pack_name = promotion.get("packName")
        retone = promotion.get("retone")
        copyright_notice = promotion.get("copyright")
        if (
            not isinstance(pack_name, str)
            or not STABLE_ID_RE.fullmatch(pack_name)
            # Only a game may leave its art in its own colors.
            or retone not in ({"oklab", "lut", "none"} if game else {"oklab", "lut"})
            or not isinstance(copyright_notice, str)
            or not copyright_notice.strip()
        ):
            raise ValueError(f"{label}: invalid authored promotion configuration")
        if not isinstance(prefabs, dict) or not prefabs:
            raise ValueError(f"{label}: prefabs must be a non-empty object")
        regions: list[tuple[int, int, int, int]] = []
        direct_regions: list[DirectSourceRegion] = []
        for name, prefab in prefabs.items():
            if not SEMANTIC_NAME_RE.fullmatch(name) or SEMANTIC_PLACEHOLDER_RE.search(name):
                raise ValueError(f"{label}:{name}: invalid semantic name")
            rect = prefab.get("rect") if isinstance(prefab, dict) else None
            if (
                not isinstance(rect, list)
                or len(rect) != 4
                or not all(isinstance(value, int) and value >= 0 for value in rect)
                or rect[2] < 6
                or rect[3] < 6
            ):
                raise ValueError(f"{label}:{name}: rect must be [x, y, w, h] with w,h >= 6")
            x, y, w, h = rect
            regions.append((x, y, x + w, y + h))

            if not direct:
                continue
            assert isinstance(prefab, dict)
            present_direct_fields = [field for field in direct_fields if field in prefab]
            if len(present_direct_fields) != len(direct_fields):
                raise ValueError(
                    f"{label}:{name}: direct region must define sourceImage, sourceX, and sourceY"
                )
            source_image = prefab["sourceImage"]
            source_x = prefab["sourceX"]
            source_y = prefab["sourceY"]
            if not isinstance(source_image, str):
                raise ValueError(f"{label}:{name}: sourceImage must be a path under assets/")
            relative_source = Path(source_image)
            if (
                relative_source.is_absolute()
                or ".." in relative_source.parts
                or not relative_source.parts
                or (
                    relative_source.parts[0] != "assets"
                    and (game_assets is None or relative_source.parts[: len(game_assets)] != game_assets)
                )
                or relative_source.suffix.lower() != ".png"
            ):
                raise ValueError(
                    f"{label}:{name}: sourceImage must be a PNG under assets/ without "
                    f"absolute or .. traversal: {source_image}"
                )
            upstream_path = root / relative_source
            if (
                not isinstance(source_x, int)
                or isinstance(source_x, bool)
                or source_x < 0
                or not isinstance(source_y, int)
                or isinstance(source_y, bool)
                or source_y < 0
            ):
                raise ValueError(
                    f"{label}:{name}: sourceX and sourceY must be non-negative integers"
                )
            direct_regions.append(
                DirectSourceRegion(
                    name=name,
                    source_path=upstream_path,
                    source_image=source_image,
                    source_x=source_x,
                    source_y=source_y,
                    rect=(x, y, w, h),
                )
            )

        source_label: str | None = None
        if direct:
            direct_layout_size(label, direct_regions)
            try:
                manifest_label = str(path.resolve().relative_to(root))
            except ValueError:
                manifest_label = str(path)
            source_label = f"{manifest_label}#{key}"

        source_spec = SourceSpec(
            key=key,
            title=title,
            path=source_path,
            min_area=1,
            regions=tuple(regions),
            keep_frame=keep_frame,
            direct_regions=tuple(direct_regions),
            direct_assets_root=assets_root if direct else None,
            source_label=source_label,
            more_assets_roots=(root.joinpath(*game_assets),) if game_assets else (),
        )
        if direct and require_direct_assets:
            materialize_source(source_spec, root)

        seen.add(key)
        result.append(
            AuthoredSourceSpec(
                source=source_spec,
                pack_name=pack_name,
                retone=retone,
                copyright=copyright_notice,
            )
        )
    return result


GENERATED_SOURCES = load_generated_sources()
AUTHORED_SOURCES = load_authored_sources(require_direct_assets=False)
SOURCES = {
    **BUILTIN_SOURCES,
    **{generated.source.key: generated.source for generated in GENERATED_SOURCES},
    **{authored.source.key: authored.source for authored in AUTHORED_SOURCES},
}


def load_semantic_catalog(path: Path | None) -> dict[str, dict[str, object]]:
    if path is None or not path.exists():
        return {}
    if not path.is_dir():
        raise ValueError(f"{path}: semantic catalog must be a directory")
    sources: dict[str, dict[str, object]] = {}
    for document_path in sorted(path.glob("*.json")):
        document = json.loads(document_path.read_text())
        if document.get("schemaVersion") != SEMANTIC_CATALOG_SCHEMA:
            raise ValueError(f"{document_path}: unsupported semantic catalog schema")
        source = document.get("source")
        source_sha256 = document.get("sourceSha256")
        entries = document.get("entries")
        if (
            not isinstance(source, str)
            or source in sources
            or not isinstance(source_sha256, str)
            or not re.fullmatch(r"[0-9a-f]{64}", source_sha256)
            or not isinstance(entries, list)
        ):
            raise ValueError(f"{document_path}: invalid semantic catalog document")
        normalized_entries = []
        seen_entries: set[tuple[tuple[int, int, int, int], str]] = set()
        for entry in entries:
            if not isinstance(entry, dict):
                raise ValueError(f"{document_path}: semantic entry must be an object")
            entry_id = entry.get("id")
            rect = entry.get("rect")
            selection_hash = entry.get("selectionSha256")
            fields = entry.get("fields")
            if (
                not isinstance(entry_id, str)
                or not entry_id
                or not isinstance(rect, list)
                or len(rect) != 4
                or not all(isinstance(value, int) for value in rect)
                or rect[2] <= rect[0]
                or rect[3] <= rect[1]
                or not isinstance(selection_hash, str)
                or not re.fullmatch(r"[0-9a-f]{64}", selection_hash)
                or not isinstance(fields, dict)
                or not fields
                or not set(fields) <= set(SEMANTIC_FIELDS)
            ):
                raise ValueError(f"{document_path}:{entry_id}: invalid semantic entry")
            key = (tuple(rect), selection_hash)
            if key in seen_entries:
                raise ValueError(f"{document_path}:{entry_id}: duplicate semantic region")
            seen_entries.add(key)
            normalized_fields = {}
            for field_name, field_record in fields.items():
                if not isinstance(field_record, dict):
                    raise ValueError(f"{document_path}:{entry_id}:{field_name}: invalid field")
                confidence = field_record.get("confidence")
                evidence = field_record.get("evidence")
                if confidence not in SEMANTIC_CONFIDENCE:
                    raise ValueError(f"{document_path}:{entry_id}:{field_name}: invalid confidence")
                if (
                    not isinstance(evidence, list)
                    or not evidence
                    or evidence != sorted(set(evidence))
                    or not all(isinstance(value, str) and value for value in evidence)
                ):
                    raise ValueError(f"{document_path}:{entry_id}:{field_name}: invalid evidence")
                normalized_fields[field_name] = {
                    "value": semantic_field_value(
                        field_name, field_record.get("value"), document_path, entry_id
                    ),
                    "confidence": confidence,
                    "evidence": evidence,
                }
            normalized_entries.append(
                {
                    "id": entry_id,
                    "rect": rect,
                    "selectionSha256": selection_hash,
                    "fields": normalized_fields,
                }
            )
        sources[source] = {
            "sourceSha256": source_sha256,
            "entries": normalized_entries,
            "path": str(document_path),
        }
    return sources


def merge_semantic_catalogs(
    *catalogs: dict[str, dict[str, object]],
) -> dict[str, dict[str, object]]:
    merged: dict[str, dict[str, object]] = {}
    for catalog in catalogs:
        for source, document in catalog.items():
            current = merged.get(source)
            if current is None:
                merged[source] = {
                    **document,
                    "entries": list(document["entries"]),
                }
                continue
            if current["sourceSha256"] != document["sourceSha256"]:
                raise ValueError(f"{source}: semantic catalog source hashes disagree")
            existing = {
                (tuple(entry["rect"]), entry["selectionSha256"]) for entry in current["entries"]
            }
            for entry in document["entries"]:
                key = (tuple(entry["rect"]), entry["selectionSha256"])
                if key in existing:
                    raise ValueError(f"{source}: semantic catalogs overlap at {entry['id']}")
                current["entries"].append(entry)
                existing.add(key)
            current["path"] = f"{current['path']} + {document['path']}"
    return merged


def exact_retry_regions(
    candidate: Candidate,
    source_mask: Image.Image,
    record: dict[str, object],
    retry: dict[str, object],
    source_sha256: str,
) -> list[tuple[tuple[int, int, int, int], Image.Image]] | None:
    if (
        retry.get("sourceSha256") != source_sha256
        or retry.get("candidateSha256") != record.get("candidateSha256")
        or retry.get("decision") != record.get("decision")
    ):
        raise ValueError(f"{candidate.candidate_id}: stale hash-bound retry instruction")
    if retry.get("action") == "exclude":
        return None
    raw_regions = retry.get("regions")
    if retry.get("action") != "replace-with-regions" or not isinstance(raw_regions, list):
        raise ValueError(f"{candidate.candidate_id}: invalid retry action")

    regions: list[tuple[tuple[int, int, int, int], Image.Image]] = []
    for raw_rect in raw_regions:
        if (
            not isinstance(raw_rect, list)
            or len(raw_rect) != 4
            or not all(isinstance(value, int) for value in raw_rect)
        ):
            raise ValueError(f"{candidate.candidate_id}: retry rect must contain four integers")
        x0, y0, x1, y1 = raw_rect
        if (
            x0 < 0
            or y0 < 0
            or x1 <= x0
            or y1 <= y0
            or x1 > source_mask.width
            or y1 > source_mask.height
        ):
            raise ValueError(f"{candidate.candidate_id}: retry rect is outside the source image")
        trimmed = trimmed_selection(source_mask.crop((x0, y0, x1, y1)), x0, y0)
        if trimmed is None:
            raise ValueError(f"{candidate.candidate_id}: retry rect contains no source pixels")
        regions.append(trimmed)
    if not regions:
        raise ValueError(f"{candidate.candidate_id}: retry must contain at least one region")
    return regions


def current_review_target(
    spec: SourceSpec,
    candidate: Candidate,
    selection: Image.Image,
    source_sha256: str,
    decisions: dict[str, dict[str, object]],
) -> tuple[dict[str, object], Candidate] | None:
    record = decisions.get(candidate.candidate_id)
    if (
        record is None
        or record.get("source") != spec.key
        or record.get("sourceSha256") != source_sha256
    ):
        return None
    target_sha256 = record.get("candidateSha256")
    if target_sha256 == candidate_sha256(candidate, selection):
        return record, candidate

    # Collision retries retain the crop and candidate id while changing only the
    # proposed tile footprint. Recover that reviewed geometry so a subsequent
    # gallery generation does not revert an accepted retry or mark it stale.
    variant_count = (candidate.tile_height + 1) * (
        (candidate.tile_width + 1) * (candidate.tile_width + 2) // 2
    )
    if variant_count > 8192:
        return None
    for footprint_rows in range(candidate.tile_height + 1):
        for footprint_width in range(candidate.tile_width + 1):
            for footprint_x in range(candidate.tile_width - footprint_width + 1):
                retried = replace(
                    candidate,
                    footprint_x=footprint_x,
                    footprint_width=footprint_width,
                    footprint_rows=footprint_rows,
                    refinement="collision-retry",
                )
                if target_sha256 == candidate_sha256(retried, selection):
                    return record, retried
    return None


def review_seed(record: dict[str, object]) -> dict[str, object]:
    return {
        "source": record.get("source", ""),
        "decision": record.get("decision", "pending"),
        "collisionDecision": "pending",
        "metadataDecision": record.get("metadataDecision", "pending"),
        "semanticName": record.get("semanticName", ""),
        "prefabClass": record.get("prefabClass", ""),
        "semanticRoles": record.get("semanticRoles", []),
        "zoneTags": record.get("zoneTags", []),
        "terrainTags": record.get("terrainTags", []),
        "placementAnchors": record.get("placementAnchors", []),
        "collisionNote": record.get("collisionNote", ""),
        "note": record.get("note", ""),
    }


def collision_retry(
    spec: SourceSpec,
    candidate: Candidate,
    record: dict[str, object],
) -> Candidate | None:
    if (
        record.get("decision") != "approved"
        or record.get("collisionDecision") != "needs-adjustment"
    ):
        return None
    collision_note = " ".join(
        str(record.get(field, "")) for field in ("collisionNote", "note")
    ).lower()
    inferred = infer_metadata(spec, candidate)
    requests_full_block = "block collision" in collision_note or (
        spec.key == "medieval" and inferred.category == "camp-structure"
    )
    requests_two_wide = bool(re.search(r"(?:^|[/\s-])2\s*wide(?:$|[/\s-])", collision_note))
    requests_centered = "center" in collision_note
    requests_narrower = "too wide" in collision_note or collision_note.strip() in {
        "narrow",
        "narrow it",
    }
    requests_smaller = "too large" in collision_note
    if requests_full_block:
        if (
            candidate.footprint_x == 0
            and candidate.footprint_width == candidate.tile_width
            and candidate.footprint_rows == candidate.tile_height
        ):
            return None
        return replace(
            candidate,
            footprint_x=0,
            footprint_width=candidate.tile_width,
            footprint_rows=candidate.tile_height,
            refinement="collision-retry",
            retry_reason="Owner requested full block collision across the complete prop footprint.",
        )
    if requests_two_wide:
        width = min(2, candidate.tile_width)
        x = max(0, (candidate.tile_width - width) // 2)
        rows = max(1, candidate.footprint_rows)
        if (
            candidate.footprint_width == width
            and candidate.footprint_x == x
            and candidate.footprint_rows == rows
        ):
            return None
        return replace(
            candidate,
            footprint_x=x,
            footprint_width=width,
            footprint_rows=rows,
            refinement="collision-retry",
            retry_reason="Owner requested a centered two-tile collision footprint.",
        )
    if "too tall" in collision_note:
        rows = max(0, candidate.footprint_rows - 1)
        if candidate.footprint_rows == rows:
            return None
        return replace(
            candidate,
            footprint_rows=rows,
            refinement="collision-retry",
            retry_reason="Owner requested a shorter collision footprint.",
        )
    if requests_smaller and candidate.footprint_rows > 0:
        return replace(
            candidate,
            footprint_rows=0,
            refinement="collision-retry",
            retry_reason=(
                "Owner requested collision smaller than the minimum tile footprint; "
                "the retry proposes no collision."
            ),
        )
    if "too narrow" in collision_note:
        width = min(candidate.tile_width, max(2, candidate.footprint_width + 1))
        x = max(0, (candidate.tile_width - width) // 2)
        if candidate.footprint_width == width and candidate.footprint_x == x:
            return None
        return replace(
            candidate,
            footprint_x=x,
            footprint_width=width,
            refinement="collision-retry",
            retry_reason="Owner requested wider centered collision; retry expands the contact area.",
        )
    if requests_narrower and candidate.footprint_width <= 1:
        if candidate.footprint_rows == 0:
            return None
        return replace(
            candidate,
            footprint_rows=0,
            refinement="collision-retry",
            retry_reason=(
                "Owner requested sub-tile collision; runtime collision is tile-granular, "
                "so the retry proposes no collision."
            ),
        )
    if requests_centered:
        width = candidate.footprint_width
        if candidate.tile_width % 2 == 0 and width % 2 == 1:
            width = min(candidate.tile_width, width + 1)
        width = max(1, width)
        x = max(0, (candidate.tile_width - width) // 2)
        rows = max(1, candidate.footprint_rows)
        if (
            candidate.footprint_width == width
            and candidate.footprint_x == x
            and candidate.footprint_rows == rows
        ):
            return None
        return replace(
            candidate,
            footprint_x=x,
            footprint_width=width,
            footprint_rows=rows,
            refinement="collision-retry",
            retry_reason="Owner requested collision centered on the prop footprint.",
        )
    if spec.key == "conifers" or requests_narrower:
        width = 1
        x = max(0, (candidate.tile_width - width) // 2)
        if candidate.footprint_width == width and candidate.footprint_x == x:
            return None
        return replace(
            candidate,
            footprint_x=x,
            footprint_width=width,
            refinement="collision-retry",
            retry_reason="Owner requested trunk/contact-width collision; retry uses one centered tile.",
        )
    if not collision_note.strip() and candidate.footprint_rows == 0:
        return replace(
            candidate,
            footprint_rows=1,
            refinement="collision-retry",
            retry_reason=(
                "Owner reopened a non-blocking footprint without a note; the retry "
                "restores one bottom collision row for review."
            ),
        )
    return None


def apply_review_refinement(
    spec: SourceSpec,
    image: Image.Image,
    discovery: Discovery,
    decisions: dict[str, dict[str, object]],
    source_sha256: str,
    retries: dict[str, dict[str, object]] | None = None,
) -> ReviewRefinement:
    source_mask = binary_alpha(image)
    candidates: list[Candidate] = []
    masks: dict[str, Image.Image] = {}
    seeds: dict[str, dict[str, object]] = {}
    exclusions: list[dict[str, str]] = []
    superseded_candidate_ids: set[str] = set()
    retry_children = 0
    collision_retries = 0
    retries = retries or {}

    def visit(candidate: Candidate, selection: Image.Image, depth: int = 0) -> None:
        nonlocal retry_children, collision_retries
        if depth > 6:
            candidates.append(candidate)
            masks[candidate.candidate_id] = selection
            return

        review_target = current_review_target(spec, candidate, selection, source_sha256, decisions)
        record = review_target[0] if review_target is not None else None
        if review_target is not None:
            candidate = review_target[1]
        regions: list[tuple[tuple[int, int, int, int], Image.Image]] = []
        refinement = ""
        reason = ""
        force_replacement = False

        retry = retries.get(candidate.candidate_id)
        if record is not None and retry is not None:
            if retry.get("source") != spec.key:
                raise ValueError(f"{candidate.candidate_id}: retry source does not match")
            exact_regions = exact_retry_regions(
                candidate,
                source_mask,
                record,
                retry,
                source_sha256,
            )
            if exact_regions is None:
                exclusions.append(
                    {
                        "candidateId": candidate.candidate_id,
                        "reason": str(retry.get("reason", "Superseded by another retry.")),
                    }
                )
                superseded_candidate_ids.add(candidate.candidate_id)
                return
            regions = exact_regions
            refinement = "owner-exact-retry"
            reason = str(retry.get("reason", "Owner-specified source-region retry."))
            force_replacement = True

        if not force_replacement and record is not None and record.get("decision") == "needs-split":
            if spec.key == "ruins" and candidate.rect[1] < 900:
                exclusions.append(
                    {
                        "candidateId": candidate.candidate_id,
                        "reason": (
                            "Reviewed as structural wall/terrain art already served by the "
                            "Desert Ruins Wang pack, not a discrete prop."
                        ),
                    }
                )
                superseded_candidate_ids.add(candidate.candidate_id)
                return
            regions, refinement, reason = reviewed_split_regions(spec, candidate, selection, record)
        elif not force_replacement and (
            record is None
            and spec.key in {"medieval", "plants-wood"}
            and candidate.status == "merged"
        ):
            refinement = "learned-merged-split"
            reason = "Conservative pre-review split learned from reviewed packed and organic collections."
            regions = organic_split_regions(
                candidate,
                selection,
                max(24, spec.min_area // 3),
                allow_horizontal_valleys=spec.key == "medieval",
                threshold=0.6,
            )

        if force_replacement or len(regions) > 1:
            superseded_candidate_ids.add(candidate.candidate_id)
            for index, (rect, child_selection) in enumerate(regions, start=1):
                child = refined_candidate(
                    candidate,
                    source_mask,
                    rect,
                    child_selection,
                    index,
                    refinement,
                    reason,
                )
                retry_children += 1
                visit(child, child_selection, depth + 1)
            return

        if record is not None:
            retried = collision_retry(spec, candidate, record)
            if retried is not None:
                candidate = retried
                seeds[candidate.candidate_id] = review_seed(record)
                collision_retries += 1
        candidates.append(candidate)
        masks[candidate.candidate_id] = selection

    for candidate in discovery.candidates:
        visit(candidate, discovery.selection_masks[candidate.candidate_id])

    return ReviewRefinement(
        candidates=candidates,
        selection_masks=masks,
        review_seeds=seeds,
        feedback_exclusions=exclusions,
        superseded_candidate_ids=sorted(superseded_candidate_ids),
        retry_child_count=retry_children,
        collision_retry_count=collision_retries,
    )


def checkerboard(size: tuple[int, int], cell: int = 8) -> Image.Image:
    image = Image.new("RGBA", size, (39, 37, 34, 255))
    draw = ImageDraw.Draw(image)
    for y in range(0, size[1], cell):
        for x in range(0, size[0], cell):
            if (x // cell + y // cell) % 2:
                draw.rectangle(
                    (x, y, min(size[0] - 1, x + cell - 1), min(size[1] - 1, y + cell - 1)),
                    fill=(55, 52, 47, 255),
                )
    return image


def seat_candidate(
    image: Image.Image, candidate: Candidate, selection: Image.Image | None = None
) -> Image.Image:
    crop = image.crop(candidate.rect)
    if selection is not None:
        crop.putalpha(ImageChops.multiply(crop.getchannel("A"), selection))
    block = Image.new(
        "RGBA", (candidate.tile_width * TILE, candidate.tile_height * TILE), (0, 0, 0, 0)
    )
    x = (block.width - crop.width) // 2
    y = block.height - crop.height
    block.alpha_composite(crop, (x, y))
    return block


def runtime_asset_view(image: Image.Image) -> Image.Image:
    """Return the native 32px runtime pixels without a review-only transform."""

    if WORLD_TILE != TILE:
        raise ValueError(f"author/runtime tile mismatch: {TILE}/{WORLD_TILE}")
    return image.copy()


def placeholder_avatar() -> Image.Image:
    avatar = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(avatar)
    draw.ellipse(
        (22, 4, 40, 22),
        fill=(224, 184, 112, 255),
        outline=(27, 24, 21, 255),
        width=2,
    )
    draw.rectangle(
        (18, 22, 44, 48),
        fill=(48, 113, 123, 255),
        outline=(27, 24, 21, 255),
        width=2,
    )
    draw.rectangle((14, 30, 18, 48), fill=(224, 184, 112, 255))
    draw.rectangle((44, 30, 48, 48), fill=(224, 184, 112, 255))
    draw.rectangle((20, 48, 28, 60), fill=(40, 37, 34, 255))
    draw.rectangle((36, 48, 44, 60), fill=(40, 37, 34, 255))
    return avatar


def load_avatar(explicit: Path | None = None) -> tuple[Image.Image, str]:
    candidates = [explicit] if explicit else []
    if not candidates:
        lpc = sorted((PKG / "dist/wokas/lpc").glob("*.png"))
        candidates = [path for path in lpc if "strain" not in path.name] or lpc
    if not candidates:
        return placeholder_avatar(), "generated placeholder"
    path = candidates[0]
    sheet = Image.open(path).convert("RGBA")
    if sheet.width == sheet.height and sheet.width in (32, 64):
        return sheet, str(path)
    if sheet.width % 3 or sheet.height % 4:
        raise ValueError(f"{path}: expected a 3x4 WOKA sheet or square WOKA frame")
    frame_width = sheet.width // 3
    frame_height = sheet.height // 4
    return (
        sheet.crop((frame_width, 0, frame_width * 2, frame_height)),
        str(path),
    )


def collision_view(world: Image.Image, candidate: Candidate) -> Image.Image:
    view = checkerboard(world.size)
    view.alpha_composite(world)
    if candidate.footprint_rows == 0:
        return view
    overlay = Image.new("RGBA", world.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    x0 = candidate.footprint_x * WORLD_TILE
    x1 = (candidate.footprint_x + candidate.footprint_width) * WORLD_TILE - 1
    y0 = world.height - candidate.footprint_rows * WORLD_TILE
    draw.rectangle((x0, y0, x1, world.height - 1), fill=(218, 62, 52, 118))
    view.alpha_composite(overlay)
    return view


def depth_view(
    world: Image.Image, candidate: Candidate, avatar: Image.Image, *, front: bool
) -> Image.Image:
    width = max(world.width, avatar.width) + 32
    object_y = avatar.height + WORLD_TILE
    object_bottom = object_y + world.height
    height = object_bottom + WORLD_TILE + 8
    canvas = checkerboard((width, height))
    object_x = (width - world.width) // 2
    split_y = world.height - candidate.footprint_rows * WORLD_TILE
    avatar_x = (width - avatar.width) // 2
    avatar_bottom = object_bottom + (WORLD_TILE if front else -WORLD_TILE)
    avatar_y = avatar_bottom - avatar.height
    if candidate.footprint_rows == 0:
        canvas.alpha_composite(world, (object_x, object_y))
        canvas.alpha_composite(avatar, (avatar_x, avatar_y))
        return canvas
    if front:
        canvas.alpha_composite(world, (object_x, object_y))
        canvas.alpha_composite(avatar, (avatar_x, avatar_y))
        return canvas
    lower = world.crop((0, split_y, world.width, world.height))
    canvas.alpha_composite(lower, (object_x, object_y + split_y))
    canvas.alpha_composite(avatar, (avatar_x, avatar_y))
    if split_y > 0:
        overhead = world.crop((0, 0, world.width, split_y))
        canvas.alpha_composite(overhead, (object_x, object_y))
    return canvas


def source_context(image: Image.Image, candidate: Candidate, padding: int = 24) -> Image.Image:
    x0, y0, x1, y1 = candidate.rect
    box = (
        max(0, x0 - padding),
        max(0, y0 - padding),
        min(image.width, x1 + padding),
        min(image.height, y1 + padding),
    )
    context = checkerboard((box[2] - box[0], box[3] - box[1]))
    context.alpha_composite(image.crop(box))
    draw = ImageDraw.Draw(context)
    color = STATUS_COLORS[candidate.status]
    draw.rectangle((x0 - box[0], y0 - box[1], x1 - box[0] - 1, y1 - box[1] - 1), outline=color)
    return context


def fitted(image: Image.Image, size: tuple[int, int]) -> Image.Image:
    max_width, max_height = size
    scale = min(max_width / image.width, max_height / image.height)
    if scale >= 1:
        scale = max(1, math.floor(scale))
        resized = image.resize(
            (image.width * scale, image.height * scale), Image.Resampling.NEAREST
        )
    else:
        resized = image.resize(
            (max(1, round(image.width * scale)), max(1, round(image.height * scale))),
            Image.Resampling.NEAREST,
        )
    return resized


def render_card(
    image: Image.Image,
    candidate: Candidate,
    selection: Image.Image,
    avatar: Image.Image,
    output: Path,
) -> None:
    seated = seat_candidate(image, candidate, selection)
    world = runtime_asset_view(seated)
    panels = [
        ("SOURCE CONTEXT", source_context(image, candidate)),
        ("AUTHORED 32PX/TILE", checkerboard(seated.size)),
        ("RUNTIME 32PX/TILE", checkerboard(world.size)),
        ("SHIPPED COLLISION", collision_view(world, candidate)),
        ("BEHIND", depth_view(world, candidate, avatar, front=False)),
        ("FRONT", depth_view(world, candidate, avatar, front=True)),
    ]
    panels[1][1].alpha_composite(seated)
    panels[2][1].alpha_composite(world)
    panel_width = 180
    panel_height = 184
    card = Image.new("RGBA", (panel_width * len(panels), panel_height + 28), (24, 22, 20, 255))
    draw = ImageDraw.Draw(card)
    draw.text((8, 7), candidate.candidate_id, fill=STATUS_COLORS[candidate.status])
    previews: list[tuple[Image.Image, int, int]] = []
    for index, (title, panel) in enumerate(panels):
        x = index * panel_width
        draw.rectangle((x, 28, x + panel_width - 1, card.height - 1), outline=(69, 64, 57, 255))
        draw.text((x + 7, 34), title, fill=(222, 171, 72, 255))
        preview = fitted(panel, (panel_width - 14, panel_height - 38))
        px = x + (panel_width - preview.width) // 2
        py = 52 + (panel_height - 44 - preview.height) // 2
        previews.append((preview, px, py))
    for preview, px, py in previews:
        card.alpha_composite(preview, (px, py))
    output.parent.mkdir(parents=True, exist_ok=True)
    card.convert("RGB").save(output)


def render_source_overlay(image: Image.Image, candidates: list[Candidate], output: Path) -> None:
    overlay = checkerboard(image.size)
    overlay.alpha_composite(image)
    draw = ImageDraw.Draw(overlay)
    for index, candidate in enumerate(candidates, start=1):
        color = STATUS_COLORS[candidate.status]
        x0, y0, x1, y1 = candidate.rect
        draw.rectangle((x0, y0, x1 - 1, y1 - 1), outline=color)
        draw.text(
            (x0 + 1, max(0, y0 - 9)),
            f"{index:03d}",
            fill=color,
            stroke_width=1,
            stroke_fill=(0, 0, 0, 255),
        )
    overlay.convert("RGB").save(output)


def status_counts(candidates: list[Candidate]) -> dict[str, int]:
    return {
        status: sum(candidate.status == status for candidate in candidates)
        for status in STATUS_COLORS
    }


def metadata_proposal_record(value: MetadataProposal) -> dict[str, object]:
    origin = "manifest" if "generated-source-manifest" in value.basis else "heuristic"
    record: dict[str, object] = {
        "semanticName": value.semantic_name,
        "prefabClass": value.prefab_class,
        "semanticRoles": list(value.semantic_roles),
        "zoneTags": list(value.zone_tags),
        "terrainTags": list(value.terrain_tags),
        "placementAnchors": list(value.placement_anchors),
        "confidence": value.confidence,
        "basis": list(value.basis),
        "category": value.category,
        "collisionRecommendation": value.collision_recommendation,
        "origin": origin,
        "evidence": [],
    }
    record["fieldConfidence"] = {field_name: value.confidence for field_name in SEMANTIC_FIELDS}
    record["fieldEvidence"] = {field_name: list(value.basis) for field_name in SEMANTIC_FIELDS}
    return record


def resolve_metadata(
    spec: SourceSpec,
    candidate: Candidate,
    selection: Image.Image,
    source_sha256: str,
    catalog: dict[str, dict[str, object]],
    suggestions: dict[str, dict[str, object]] | None = None,
    classifier_suggestions: dict[str, dict[str, object]] | None = None,
) -> tuple[dict[str, object], dict[str, object]]:
    fallback = metadata_proposal_record(infer_metadata(spec, candidate))
    resolved = {
        **fallback,
        "fieldConfidence": dict(fallback["fieldConfidence"]),
        "fieldEvidence": {
            field_name: list(values) for field_name, values in fallback["fieldEvidence"].items()
        },
    }
    selection_hash = selection_sha256(candidate, selection)
    matched_origins: list[str] = []
    all_evidence = set()
    for origin, layer, basis, id_field in (
        ("batch", suggestions or {}, "batch-semantic-suggestion", "suggestionEntryId"),
        (
            "classifier",
            classifier_suggestions or {},
            "classifier-semantic-suggestion",
            "classifierSuggestionEntryId",
        ),
        ("catalog", catalog, "source-semantic-catalog", "catalogEntryId"),
    ):
        source = layer.get(spec.key)
        if source is None:
            continue
        if source.get("sourceSha256") != source_sha256:
            source_reference = spec.source_label or str(spec.path)
            raise ValueError(f"{source['path']}: source hash no longer matches {source_reference}")
        matches = [
            entry
            for entry in source["entries"]
            if entry["rect"] == list(candidate.rect) and entry["selectionSha256"] == selection_hash
        ]
        if len(matches) > 1:
            raise ValueError(
                f"{spec.key}:{candidate.candidate_id}: multiple {origin} semantic entries match"
            )
        if not matches:
            continue
        entry = matches[0]
        matched_origins.append(origin)
        resolved[id_field] = entry["id"]
        resolved["basis"] = sorted(set(resolved["basis"]) | {basis})
        for field_name, field_record in entry["fields"].items():
            value = field_record["value"]
            resolved[field_name] = list(value) if isinstance(value, list) else value
            resolved["fieldConfidence"][field_name] = field_record["confidence"]
            resolved["fieldEvidence"][field_name] = list(field_record["evidence"])
            all_evidence.update(field_record["evidence"])
    if not matched_origins:
        return fallback, resolved
    resolved["origin"] = "+".join(matched_origins)
    resolved["evidence"] = sorted(all_evidence)
    resolved["confidence"] = min(
        resolved["fieldConfidence"].values(), key=lambda value: SEMANTIC_CONFIDENCE[value]
    )
    return fallback, resolved


def source_page(spec: SourceSpec, record: dict[str, object]) -> str:
    cards = []
    for candidate in record["candidates"]:
        candidate_id = html.escape(str(candidate["candidate_id"]))
        rect = candidate["rect"]
        metadata = candidate["metadata_proposal"]
        metadata_json = html.escape(
            json.dumps(metadata, sort_keys=True, separators=(",", ":")), quote=True
        )
        fallback_json = html.escape(
            json.dumps(candidate["metadata_fallback"], sort_keys=True, separators=(",", ":")),
            quote=True,
        )
        review_seed = candidate.get("review_seed")
        review_seed_attr = (
            f' data-review-seed="{html.escape(json.dumps(review_seed, sort_keys=True, separators=(",", ":")), quote=True)}"'
            if review_seed is not None
            else ""
        )
        retry_reason = str(candidate.get("retry_reason") or "")
        retry_context = (
            f'<p class="retry-context"><strong>Retry:</strong> {html.escape(retry_reason)}</p>'
            if retry_reason
            else ""
        )
        retry_label = (
            f'<span class="retry-label">{html.escape(str(candidate["refinement"]))}</span>'
            if candidate.get("refinement")
            else ""
        )
        proposal_origin = str(metadata.get("origin", "heuristic"))
        proposal_source = {
            "manifest": "Manifest",
            "batch": "Batch",
            "batch+classifier": "Classifier",
            "classifier": "Classifier",
            "catalog": "Catalog",
            "batch+catalog": "Catalog + batch",
            "batch+classifier+catalog": "Catalog + classifier",
            "classifier+catalog": "Catalog + classifier",
        }.get(proposal_origin, "Auto")
        proposal_label = f"{proposal_source} {metadata['confidence']}"
        proposal_heading = {
            "manifest": "Generation manifest starting point",
            "batch": "Hash-bound batch suggestion",
            "batch+classifier": "Collision-safe classifier suggestion",
            "classifier": "Collision-safe classifier suggestion",
            "catalog": "Hash-bound catalog starting point",
            "batch+catalog": "Catalog fields over hash-bound batch suggestion",
            "batch+classifier+catalog": "Owner catalog over classifier suggestion",
            "classifier+catalog": "Owner catalog over classifier suggestion",
        }.get(proposal_origin, "Generated starting point")
        proposal_basis = ", ".join(str(value).replace("-", " ") for value in metadata["basis"])
        collision_hint = (
            "no independent collision"
            if metadata["collisionRecommendation"] == "none"
            else "review proposed footprint"
        )
        cards.append(
            f"""
<article class="candidate" data-candidate-id="{candidate_id}" data-source-key="{spec.key}"
  data-detection-status="{candidate['status']}" data-decision="pending"
  data-collision-decision="pending" data-metadata-decision="pending"
  data-promotion-decision="pending"
  data-metadata="incomplete" data-crop-ready="false" data-semantics-accepted="false"
  data-promotion-eligible="false" data-promotion-ready="false"
  data-name-duplicate="false"
  data-metadata-origin="{metadata.get('origin', 'heuristic')}"
  data-metadata-proposal="{metadata_json}" data-metadata-fallback="{fallback_json}"{review_seed_attr}>
  <header>
    <h2>{candidate_id}</h2>
    <div class="candidate-state">
      <span class="status {candidate['status']}">{candidate['status']}</span>
      {retry_label}
      <span class="proposal-label" data-proposal-label>{proposal_label}</span>
      <span class="decision-label" data-decision-label>Pending</span>
      <span class="collision-label" data-collision-label>Collision pending</span>
      <span class="metadata-label" data-metadata-label>Naming pending</span>
      <span class="promotion-label" data-promotion-label>Not promoted</span>
      <span class="readiness-label" data-readiness-label></span>
    </div>
  </header>
  <img src="cards/{candidate_id}.png" alt="Review views for {candidate_id}" loading="lazy">
  {retry_context}
  <dl>
    <dt>Source rect</dt><dd>{rect[0]},{rect[1]} - {rect[2]},{rect[3]}</dd>
    <dt>Tile block</dt><dd>{candidate['tile_width']} x {candidate['tile_height']}</dd>
    <dt>Opaque fill</dt><dd>{float(candidate['fill_ratio']) * 100:.1f}%</dd>
    <dt>Lasso removed</dt><dd>{candidate['excluded_opaque_area']} px</dd>
    <dt>Alpha components</dt><dd>{candidate['exact_components']}</dd>
    <dt>Proposed footprint</dt><dd>x{candidate['footprint_x']} w{candidate['footprint_width']} rows{candidate['footprint_rows']}</dd>
  </dl>
  <section class="review-panel" aria-label="Review decision">
    <div class="decision-controls" role="group" aria-label="Crop decision">
      <button type="button" data-decision="approved" aria-pressed="false">Approve crop</button>
      <button type="button" data-decision="needs-split" aria-pressed="false">Needs split</button>
      <button type="button" data-decision="needs-combine" aria-pressed="false">Needs combine</button>
      <button type="button" data-decision="rejected" aria-pressed="false">Reject crop</button>
      <button type="button" data-decision="pending" aria-pressed="true">Clear</button>
    </div>
    <div class="collision-controls" role="group" aria-label="Collision decision">
      <span>Collision</span>
      <button type="button" data-collision-decision="correct" aria-pressed="false">Correct</button>
      <button type="button" data-collision-decision="needs-adjustment" aria-pressed="false">Adjust</button>
      <button type="button" data-collision-decision="none" aria-pressed="false">None</button>
      <button type="button" data-collision-decision="pending" aria-pressed="true">Clear</button>
    </div>
    <details class="classification" data-classification>
      <summary>
        <span class="classification-summary-copy">
          <strong>Name and classify</strong>
          <small><code data-semantic-name-summary>{html.escape(str(metadata['semanticName']))}</code>
            <span data-semantic-state-summary>Review proposed name and tags</span></small>
        </span>
        <span class="classification-summary-action" data-classification-summary-action>Review</span>
      </summary>
      <div class="proposal-head">
        <p>{proposal_heading}: <strong>{html.escape(str(metadata['category']))}</strong>
          from {html.escape(proposal_basis)}. Collision hint: {collision_hint}.</p>
        <button type="button" data-apply-proposed-name>Use proposed name</button>
        <button type="button" data-reset-metadata>Reset to current proposal</button>
      </div>
      <div class="metadata-controls" role="group" aria-label="Naming decision">
        <span>Name + tags</span>
        <button type="button" data-metadata-decision="accepted" aria-pressed="false">Accept name + tags</button>
        <button type="button" data-metadata-decision="pending" aria-pressed="true">Reopen</button>
      </div>
      <div class="classification-grid">
        <label class="review-field"><span>Semantic name</span>
          <input type="text" data-field="semanticName" maxlength="100" placeholder="CAMP_CHAIR_A" spellcheck="false">
        </label>
        <label class="review-field"><span>Runtime class</span>
          <select data-field="prefabClass">
            <option value="">Unclassified</option><option value="prop">Prop</option>
            <option value="structure">Structure</option><option value="canopy">Canopy</option>
            <option value="vehicle">Vehicle</option><option value="drape">Drape</option>
            <option value="wall-mount">Wall mount</option><option value="ground-decal">Ground decal</option>
            <option value="flora">Flora</option>
          </select>
        </label>
        <label class="review-field"><span>Semantic roles</span>
          <input type="text" data-field="semanticRoles" placeholder="seating, camp-furniture" spellcheck="false">
        </label>
        <label class="review-field"><span>Zone tags</span>
          <input type="text" data-field="zoneTags" placeholder="camp, settlement, exterior" spellcheck="false">
        </label>
        <label class="review-field"><span>Terrain tags</span>
          <input type="text" data-field="terrainTags" placeholder="floor, soil" spellcheck="false">
        </label>
        <fieldset class="anchor-field">
          <legend>Composition anchors</legend>
          <label><input type="checkbox" value="freestanding" data-placement-anchor>Freestanding</label>
          <label><input type="checkbox" value="structure" data-placement-anchor>Structure</label>
          <label><input type="checkbox" value="door" data-placement-anchor>Door</label>
          <label><input type="checkbox" value="feature-end" data-placement-anchor>Feature end</label>
          <label><input type="checkbox" value="patch" data-placement-anchor>Patch</label>
          <label><input type="checkbox" value="decal" data-placement-anchor>Decal</label>
          <label><input type="checkbox" value="self-decal" data-placement-anchor>Self decal</label>
        </fieldset>
        <label class="review-field note-field"><span>Collision note</span>
          <textarea data-field="collisionNote" maxlength="1000"></textarea>
        </label>
        <label class="review-field note-field"><span>Review note</span>
          <textarea data-field="note" maxlength="1000"></textarea>
        </label>
      </div>
    </details>
    <div class="promotion-controls" role="group" aria-label="Runtime promotion decision">
      <span>Runtime</span>
      <button type="button" data-promotion-decision="promoted" aria-pressed="false" disabled>Promote</button>
      <button type="button" data-promotion-decision="pending" aria-pressed="true" disabled>Remove</button>
    </div>
  </section>
</article>"""
        )
    counts = record["counts"]
    exclusions = "".join(
        f"<li><code>{html.escape(str(item['candidateId']))}</code> - {html.escape(str(item['reason']))}</li>"
        for item in record["feedback_exclusions"]
    )
    exclusions_panel = (
        f'<details class="feedback-exclusions"><summary>Feedback exclusions ({len(record["feedback_exclusions"])})</summary><ul>{exclusions}</ul></details>'
        if exclusions
        else ""
    )
    provenance = record.get("provenance")
    provenance_panel = ""
    if isinstance(provenance, dict):
        settings = html.escape(json.dumps(provenance.get("settings", {}), sort_keys=True))
        provenance_panel = f"""
<details class="source-overview" open>
  <summary>Generation provenance</summary>
  <dl class="summary">
    <dt>Provider</dt><dd>{html.escape(str(provenance.get('provider', 'unknown')))}</dd>
    <dt>Model</dt><dd>{html.escape(str(provenance.get('model', 'unknown')))}</dd>
    <dt>Generated</dt><dd>{html.escape(str(provenance.get('generatedAt', 'unknown')))}</dd>
    <dt>Credits</dt><dd>{html.escape(str(provenance.get('generationCredits', 'unknown')))}</dd>
    <dt>License</dt><dd>{html.escape(str(provenance.get('license', 'unknown')))}</dd>
  </dl>
  <p><strong>Prompt:</strong> {html.escape(str(provenance.get('prompt', '')))}</p>
  <p><strong>Settings:</strong> <code>{settings}</code></p>
</details>"""
    return html_document(
        spec.title,
        f"""
<nav><a href="../index.html">All sources</a></nav>
<header class="page-head">
  <div><p class="eyebrow">PREFAB CANDIDATE REVIEW</p><h1>{html.escape(spec.title)}</h1></div>
  <dl class="summary">
    <dt>Likely</dt><dd>{counts['likely']}</dd><dt>Review</dt><dd>{counts['review']}</dd>
    <dt>Merged</dt><dd>{counts['merged']}</dd><dt>Lasso-dependent</dt><dd>{record['lasso_dependent_count']}</dd>
    <dt>Discarded</dt><dd>{record['discarded_component_count']}</dd>
    <dt>Retry children</dt><dd>{record['retry_child_count']}</dd>
    <dt>Collision retries</dt><dd>{record['collision_retry_count']}</dd>
  </dl>
</header>
<section class="review-toolbar" aria-label="Review controls">
  <div class="review-progress">
    <strong data-review-progress>0 / {len(record['candidates'])} reviewed</strong>
    <span data-crop-ready-progress>0 / 0 geometry ready</span>
    <span data-metadata-progress>0 / 0 names accepted</span>
    <span data-ready-progress>0 / 0 promotion ready</span>
    <span data-save-status>Loading</span>
  </div>
  <div class="review-filters">
    <label>Detection
      <select data-detection-filter><option value="all">All</option><option value="likely">Likely</option><option value="review">Review</option><option value="merged">Merged</option></select>
    </label>
    <label>Crop
      <select data-decision-filter><option value="all">All</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="needs-split">Needs split</option><option value="needs-combine">Needs combine</option><option value="rejected">Rejected</option></select>
    </label>
    <label>Collision
      <select data-collision-filter><option value="all">All</option><option value="pending">Pending</option><option value="correct">Correct</option><option value="needs-adjustment">Needs adjustment</option><option value="none">None</option></select>
    </label>
    <label>Naming
      <select data-metadata-filter><option value="all">All</option><option value="pending">Pending</option><option value="accepted">Accepted</option><option value="classifier">Classifier review</option><option value="catalog">Catalog-backed</option><option value="manifest">Generated manifest</option><option value="heuristic">Heuristic</option><option value="duplicate">Duplicate name</option></select>
    </label>
    <label>Runtime
      <select data-promotion-filter><option value="all">All</option><option value="pending">Not promoted</option><option value="ready">Ready</option><option value="promoted">Promoted</option></select>
    </label>
    <label>Search<input type="search" data-search-filter></label>
    <button type="button" data-export-decisions>Export JSON</button>
  </div>
</section>
{exclusions_panel}
{provenance_panel}
<details class="source-overview">
  <summary>Source overlay</summary>
  <img src="source-overlay.png" alt="Detected source extents">
</details>
<main class="review-groups" data-review-groups>
  <details class="review-group manual" data-review-group="manual" data-default-open="true" open>
    <summary>
      <span><strong>Needs crop / collision review</strong><small>Pending, split/combine, or unresolved collision work</small></span>
      <span class="review-group-count" data-review-group-count>0</span>
    </summary>
    <div class="candidate-grid" data-review-group-cards="manual">{''.join(cards)}</div>
  </details>
  <details class="review-group naming" data-review-group="naming" data-default-open="true" open>
    <summary>
      <span><strong>Name and classify</strong><small>Geometry is ready; review the proposed name and tags</small></span>
      <span class="review-group-count" data-review-group-count>0</span>
    </summary>
    <div class="candidate-grid" data-review-group-cards="naming"></div>
  </details>
  <details class="review-group promotion" data-review-group="promotion">
    <summary>
      <span><strong>Ready to promote</strong><small>Geometry and unique semantic metadata are accepted</small></span>
      <span class="review-group-count" data-review-group-count>0</span>
    </summary>
    <div class="candidate-grid" data-review-group-cards="promotion"></div>
  </details>
  <details class="review-group promoted" data-review-group="promoted">
    <summary>
      <span><strong>Promoted</strong><small>Included in the generated runtime prefab catalog</small></span>
      <span class="review-group-count" data-review-group-count>0</span>
    </summary>
    <div class="candidate-grid" data-review-group-cards="promoted"></div>
  </details>
  <details class="review-group rejected" data-review-group="rejected">
    <summary>
      <span><strong>Rejected</strong><small>Retained for traceability</small></span>
      <span class="review-group-count" data-review-group-count>0</span>
    </summary>
    <div class="candidate-grid" data-review-group-cards="rejected"></div>
  </details>
</main>
""",
        "../",
    )


def html_document(title: str, body: str, asset_prefix: str) -> str:
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html.escape(title)} - Prefab candidates</title>
<link rel="stylesheet" href="{asset_prefix}review.css">
<script src="{asset_prefix}review.js" defer></script>
</head><body>{body}</body></html>
"""


def index_page(records: list[dict[str, object]]) -> str:
    cards = []
    for record in records:
        counts = record["counts"]
        cards.append(
            f"""
<a class="source-card" href="{record['key']}/index.html" data-source-key="{record['key']}"
  data-candidate-count="{len(record['candidates'])}">
  <strong>{html.escape(str(record['title']))}</strong>
  <span>{counts['likely']} likely / {counts['review']} review / {counts['merged']} merged</span>
  <span data-source-progress>0 / {len(record['candidates'])} reviewed</span>
</a>"""
        )
    return html_document(
        "Prefab candidate review",
        f"""
<header class="page-head">
  <div><p class="eyebrow">BOUNDED CURRENT OUTPUT</p><h1>Prefab candidate review</h1></div>
  <p>Native 32px clips and shipped runtime probes at the same resolution.</p>
</header>
<section class="review-toolbar" aria-label="Review progress">
  <div class="review-progress"><strong data-review-progress>0 / 0 reviewed</strong><span data-save-status>Loading</span></div>
  <button type="button" data-export-decisions>Export JSON</button>
</section>
<main class="source-list">{''.join(cards)}</main>
""",
        "",
    )


def reset_output(output: Path) -> None:
    resolved = output.resolve()
    protected = {
        Path("/").resolve(),
        Path.home().resolve(),
        REPO.resolve(),
        PKG.resolve(),
        (PKG / "preview").resolve(),
    }
    if resolved in protected or len(resolved.parts) < 4:
        raise ValueError(f"refusing to replace unsafe output directory: {resolved}")
    if output.exists():
        shutil.rmtree(output)
    output.mkdir(parents=True)


def build_review(
    specs: list[SourceSpec],
    output: Path = DEFAULT_OUTPUT,
    avatar_path: Path | None = None,
    decisions_path: Path | None = DEFAULT_DECISIONS,
    retries_path: Path | None = DEFAULT_RETRIES,
    semantics_path: Path | None = DEFAULT_SEMANTICS,
    suggestions_path: Path | None = DEFAULT_SUGGESTIONS,
    classifier_suggestions_path: Path | None = DEFAULT_CLASSIFIER_SUGGESTIONS,
    naming_suggestions_path: Path | None = DEFAULT_NAMING_SUGGESTIONS,
) -> dict[str, object]:
    reset_output(output)
    shutil.copyfile(PKG / "tools/prop_candidate_review.css", output / "review.css")
    shutil.copyfile(PKG / "tools/prop_candidate_review.js", output / "review.js")
    avatar, avatar_source = load_avatar(avatar_path)
    decisions = load_review_decisions(decisions_path)
    retries = load_review_retries(retries_path)
    semantic_catalog = load_semantic_catalog(semantics_path)
    semantic_suggestions = load_semantic_catalog(suggestions_path)
    classifier_suggestions = merge_semantic_catalogs(
        load_semantic_catalog(classifier_suggestions_path),
        load_semantic_catalog(naming_suggestions_path),
    )
    records: list[dict[str, object]] = []
    checklist = [
        "# Prefab candidate review",
        "",
        "Generated candidates are not production prefabs.",
        "",
    ]
    for spec in specs:
        material = materialize_source(spec)
        image, keyed_pixels = apply_chroma_keys(material.image, spec.chroma_keys)
        discovery = detect_candidates(image, spec)
        source_sha256 = material.sha256
        refinement = apply_review_refinement(
            spec,
            image,
            discovery,
            decisions,
            source_sha256,
            retries,
        )
        source_dir = output / spec.key
        cards_dir = source_dir / "cards"
        cards_dir.mkdir(parents=True)
        render_source_overlay(image, refinement.candidates, source_dir / "source-overlay.png")
        candidate_records = []
        for candidate in refinement.candidates:
            selection = refinement.selection_masks[candidate.candidate_id]
            card_path = cards_dir / f"{candidate.candidate_id}.png"
            render_card(
                image,
                candidate,
                selection,
                avatar,
                card_path,
            )
            record = asdict(candidate)
            record["rect"] = list(candidate.rect)
            metadata_fallback, metadata_suggestion = resolve_metadata(
                spec,
                candidate,
                selection,
                source_sha256,
                {},
                semantic_suggestions,
                classifier_suggestions,
            )
            _, metadata_proposal = resolve_metadata(
                spec,
                candidate,
                selection,
                source_sha256,
                semantic_catalog,
                semantic_suggestions,
                classifier_suggestions,
            )
            record["metadata_fallback"] = metadata_fallback
            record["metadata_suggestion"] = metadata_suggestion
            record["metadata_proposal"] = metadata_proposal
            if candidate.candidate_id in refinement.review_seeds:
                record["review_seed"] = refinement.review_seeds[candidate.candidate_id]
            record["selection_sha256"] = selection_sha256(candidate, selection)
            record["candidate_sha256"] = candidate_sha256(candidate, selection)
            record["preview_sha256"] = file_sha256(card_path)
            candidate_records.append(record)
            checklist.append(
                f"- [ ] `{spec.key}/{candidate.candidate_id}` ({candidate.status}) - keep / split / reject / rename"
            )
        counts = status_counts(refinement.candidates)
        record: dict[str, object] = {
            "key": spec.key,
            "title": spec.title,
            "source": material.label,
            "source_sha256": source_sha256,
            "width": image.width,
            "height": image.height,
            "min_area": spec.min_area,
            "join_px": spec.join_px,
            "chroma_keys": [list(color) for color in spec.chroma_keys],
            "isolated": spec.isolated,
            "keyed_pixels": keyed_pixels,
            "exact_component_count": discovery.exact_component_count,
            "grouped_component_count": discovery.grouped_component_count,
            "discarded_component_count": discovery.discarded_component_count,
            "lasso_dependent_count": sum(
                candidate.excluded_opaque_area > 0 for candidate in refinement.candidates
            ),
            "initial_candidate_count": len(discovery.candidates),
            "retry_child_count": refinement.retry_child_count,
            "collision_retry_count": refinement.collision_retry_count,
            "feedback_exclusions": refinement.feedback_exclusions,
            "superseded_candidate_ids": refinement.superseded_candidate_ids,
            "counts": counts,
            "candidates": candidate_records,
        }
        if spec.provenance is not None:
            record["provenance"] = spec.provenance
        records.append(record)
        (source_dir / "index.html").write_text(source_page(spec, record))
        checklist.append("")
        print(
            f"{spec.key}: {len(candidate_records)} candidates "
            f"({counts['likely']} likely, {counts['review']} review, {counts['merged']} merged)"
        )
    manifest = {
        "schemaVersion": "prop-candidate-review@1",
        "generatedAt": datetime.now(UTC).isoformat(),
        "retention": "replace-current",
        "scale": {
            "authorTilePx": TILE,
            "worldTilePx": WORLD_TILE,
            "worldDownscale": TILE // WORLD_TILE,
        },
        "avatar": avatar_source,
        "sources": records,
    }
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    (output / "review-checklist.md").write_text("\n".join(checklist) + "\n")
    (output / "index.html").write_text(index_page(records))
    print(f"open {output / 'index.html'}")
    return manifest


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source",
        action="append",
        choices=sorted(SOURCES),
        help="source family to render; repeat for several (default: all)",
    )
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--avatar", type=Path)
    parser.add_argument("--decisions", type=Path, default=DEFAULT_DECISIONS)
    parser.add_argument("--retries", type=Path, default=DEFAULT_RETRIES)
    parser.add_argument("--semantics", type=Path, default=DEFAULT_SEMANTICS)
    parser.add_argument("--suggestions", type=Path, default=DEFAULT_SUGGESTIONS)
    parser.add_argument(
        "--classifier-suggestions",
        type=Path,
        default=DEFAULT_CLASSIFIER_SUGGESTIONS,
    )
    parser.add_argument(
        "--naming-suggestions",
        type=Path,
        default=DEFAULT_NAMING_SUGGESTIONS,
    )
    parser.add_argument(
        "--ignore-decisions",
        action="store_true",
        help="render first-pass candidates without owner review retries",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    keys = args.source or list(SOURCES)
    build_review(
        [SOURCES[key] for key in keys],
        args.output,
        args.avatar,
        None if args.ignore_decisions else args.decisions,
        None if args.ignore_decisions else args.retries,
        args.semantics,
        args.suggestions,
        args.classifier_suggestions,
        args.naming_suggestions,
    )


if __name__ == "__main__":
    main()
