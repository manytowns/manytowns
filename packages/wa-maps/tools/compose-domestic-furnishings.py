#!/usr/bin/env python3
"""Compose the curated LPC-Revised domestic-furnishing atlas.

The source clone is an ignored art quarry and must never be registered as a
runtime pack directly. This tool fail-closes on the reviewed source PNGs and
their six item-scoped credit registers, then crops exactly thirteen approved
sprites onto a tile-aligned atlas:

  output: assets/lpc-composed/domestic-furnishings.png
  grid:   8 columns x 6 rows of 32px cells (256x192px)

The two transparent cells at (3,5) and (4,5) are intentional. Add ``--check``
to verify the existing ignored atlas is byte-identical without writing it.
"""

from __future__ import annotations

import argparse
import hashlib
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

from PIL import Image

TILE_SIZE = 32
ATLAS_COLUMNS = 8
ATLAS_ROWS = 6
EXPECTED_ITEM_COUNT = 13

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_SOURCE_ROOT = REPO_ROOT / "assets/lpc-revised-upstream/Objects"
DEFAULT_OUTPUT = REPO_ROOT / "assets/lpc-composed/domestic-furnishings.png"


@dataclass(frozen=True)
class SourceSpec:
    path: str
    sha256: str
    width: int
    height: int


@dataclass(frozen=True)
class CropSpec:
    name: str
    source: str
    source_col: int
    source_row: int
    width: int
    height: int
    atlas_col: int
    atlas_row: int


SOURCES = {
    "bar-stools": SourceSpec(
        "Furniture/Seating/Bar Stools.png",
        "b9b98695eb5fbdf14ee4108b0c34bf7245954510447d65b23e2bb5b503f2b42c",
        256,
        32,
    ),
    "sofa-casual-a": SourceSpec(
        "Furniture/Seating/Sofa, Casual A.png",
        "81636f0850643d2fb4fbc612182c72ec0500cc876e5449e8bbd55751c706829e",
        480,
        256,
    ),
    "diamond-rug": SourceSpec(
        "Furniture/Rugs/Diamond Rug, tiling.png",
        "b12ca267d19f343f535f90b910004aa0b29629ab97d5fc52525ff5cf47d8612b",
        384,
        192,
    ),
    "swirling-vine-rug": SourceSpec(
        "Furniture/Rugs/Swirling Vine Rug.png",
        "40255017b36b59fbd08166dd77195df7b12397d69912a6f8395ece3dfebcef1d",
        160,
        128,
    ),
    "floor-lighting": SourceSpec(
        "Furniture/Lighting, Floor.png",
        "f07f83b5cd3819deb9d50de0f08d40b21d47542470833ffde2ebbb657fb2c13c",
        192,
        192,
    ),
    "table-lighting": SourceSpec(
        "Small Items/Lighting, Table.png",
        "16a90021cabee1a5878fd5b6f23ce9d10fea461496062b1b62a1b983706e18ad",
        256,
        96,
    ),
    "wall-lighting": SourceSpec(
        "Wall Items/Lighting, Wall.png",
        "33ec7027db9abe6e0725dae83d309abc7f34f34d0086639ea13d311fc708fc83",
        192,
        64,
    ),
    "single-beds-b": SourceSpec(
        "Furniture/Beds/Beds, Single B.png",
        "f49959d936a85bc424f183e2ba650f5a9e6d98bd362163fbf2e63afe6966856d",
        512,
        448,
    ),
    "end-tables": SourceSpec(
        "Furniture/End Table.png",
        "9aa5ffd054cd65915e758ec6b9da4e46af035ad210c5c2c5cd3cf1674c41b57d",
        64,
        224,
    ),
    "wall-mirrors": SourceSpec(
        "Wall Items/Mirrors.png",
        "96083be6e683de8cc2a9fa5277010daf1af739603b26e6f477c43cb0336e7e12",
        128,
        64,
    ),
    "still-life-paintings": SourceSpec(
        "Wall Items/Paintings, Still Life.png",
        "953b5bc48a01b121bcab3eb79dee8637f06a2f324dd25531d8ceaa25c7787004",
        128,
        64,
    ),
}

# Paths are relative to DEFAULT_SOURCE_ROOT. These are the exact local notices
# for every selected spritesheet, in addition to the clone-wide Credits.txt
# already shipped by the lpc-composed catalog entry.
CREDIT_SOURCES = {
    "Furniture/Credits.txt": ("a8b68ab8853d14ad1712c5d8203889766ba035bbec17e28cc0bab2ecc65bfdcb"),
    "Furniture/Beds/Credits.txt": (
        "48ae51a076a0016e533e829de641d2254799b610490ba2e00868fdd4a62d02b0"
    ),
    "Furniture/Rugs/Credits.txt": (
        "154ff81f52441afe43d722f7ebd8d19f0fd1a2af363e5d712157cf33c8d603c0"
    ),
    "Furniture/Seating/Credits.txt": (
        "25d3bc8e9a150d05735617381208687eef992e34a9d2f2859678fe88d7e781f0"
    ),
    "Small Items/Credits.txt": ("a271706939f7725af53129344493f57492c902b5e7669c9efb34d39e0943c2f4"),
    "Wall Items/Credits.txt": ("77d4508c8b68399f666b34995b898c51020f8c15835191351bc2acb7e2c357ca"),
}

# Source and atlas coordinates are zero-based 32px cells.
CROPS = (
    CropSpec("RUG_DIAMOND_DARK_PURPLE", "diamond-rug", 3, 3, 3, 3, 0, 0),
    CropSpec("SOFA_TAN", "sofa-casual-a", 5, 0, 3, 2, 3, 0),
    CropSpec("BED_SINGLE_BROWN_VERTICAL", "single-beds-b", 0, 7, 2, 3, 6, 0),
    CropSpec("STOOL_RED_BROWN", "bar-stools", 1, 0, 1, 1, 3, 2),
    CropSpec("STOOL_DARK_BROWN", "bar-stools", 4, 0, 1, 1, 4, 2),
    CropSpec("FLOOR_LAMP_WARM", "floor-lighting", 2, 2, 1, 2, 5, 2),
    CropSpec("RUG_VINE_RUST", "swirling-vine-rug", 0, 2, 5, 2, 0, 3),
    CropSpec("CANDLESTICK_LIT", "table-lighting", 4, 0, 1, 1, 6, 3),
    CropSpec("WALL_SCONCE_LIT", "wall-lighting", 0, 1, 1, 1, 7, 3),
    CropSpec("BED_SINGLE_BROWN_HORIZONTAL", "single-beds-b", 0, 12, 3, 2, 5, 4),
    CropSpec("END_TABLE_DARK_BROWN", "end-tables", 0, 2, 1, 1, 0, 5),
    CropSpec("WALL_MIRROR_OVAL", "wall-mirrors", 0, 1, 1, 1, 1, 5),
    CropSpec("PAINTING_STILL_LIFE_YELLOW", "still-life-paintings", 3, 0, 1, 1, 2, 5),
)


def file_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def verified_sources(source_root: Path) -> dict[str, Image.Image]:
    images: dict[str, Image.Image] = {}
    for key, source in SOURCES.items():
        path = source_root / source.path
        if not path.is_file():
            raise FileNotFoundError(f"reviewed domestic source is missing: {path}")
        raw = path.read_bytes()
        actual_hash = file_sha256(raw)
        if actual_hash != source.sha256:
            raise RuntimeError(
                f"reviewed domestic source drifted: {path}; "
                f"expected {source.sha256}, got {actual_hash}"
            )
        with Image.open(BytesIO(raw)) as opened:
            if opened.format != "PNG":
                raise RuntimeError(f"reviewed domestic source is not PNG: {path}")
            if opened.size != (source.width, source.height):
                raise RuntimeError(
                    f"reviewed domestic source dimensions drifted: {path}; "
                    f"expected {source.width}x{source.height}, "
                    f"got {opened.width}x{opened.height}"
                )
            images[key] = opened.convert("RGBA")

    for relative_path, expected_hash in CREDIT_SOURCES.items():
        path = source_root / relative_path
        if not path.is_file():
            raise FileNotFoundError(f"domestic furnishing credit source is missing: {path}")
        actual_hash = file_sha256(path.read_bytes())
        if actual_hash != expected_hash:
            raise RuntimeError(
                f"domestic furnishing credit source drifted: {path}; "
                f"expected {expected_hash}, got {actual_hash}"
            )
    return images


def validate_layout(images: dict[str, Image.Image]) -> None:
    if len(CROPS) != EXPECTED_ITEM_COUNT:
        raise RuntimeError(
            f"domestic atlas must contain {EXPECTED_ITEM_COUNT} items, got {len(CROPS)}"
        )
    names = [crop.name for crop in CROPS]
    if len(names) != len(set(names)):
        raise RuntimeError("domestic atlas contains duplicate item names")

    occupied: set[tuple[int, int]] = set()
    for crop in CROPS:
        source = images[crop.source]
        source_right = (crop.source_col + crop.width) * TILE_SIZE
        source_bottom = (crop.source_row + crop.height) * TILE_SIZE
        if source_right > source.width or source_bottom > source.height:
            raise RuntimeError(f"source crop exceeds reviewed sheet bounds: {crop.name}")
        if crop.atlas_col + crop.width > ATLAS_COLUMNS or crop.atlas_row + crop.height > ATLAS_ROWS:
            raise RuntimeError(f"atlas crop exceeds the 8x6 output grid: {crop.name}")

        source_box = (
            crop.source_col * TILE_SIZE,
            crop.source_row * TILE_SIZE,
            source_right,
            source_bottom,
        )
        if source.crop(source_box).getbbox() is None:
            raise RuntimeError(f"reviewed source crop is fully transparent: {crop.name}")

        for row in range(crop.atlas_row, crop.atlas_row + crop.height):
            for col in range(crop.atlas_col, crop.atlas_col + crop.width):
                cell = (col, row)
                if cell in occupied:
                    raise RuntimeError(f"domestic atlas crops overlap at cell {cell}")
                occupied.add(cell)

    expected_transparent = {(3, 5), (4, 5)}
    actual_transparent = {
        (col, row)
        for row in range(ATLAS_ROWS)
        for col in range(ATLAS_COLUMNS)
        if (col, row) not in occupied
    }
    if actual_transparent != expected_transparent:
        raise RuntimeError(
            "domestic atlas packing drifted: expected only cells "
            f"{sorted(expected_transparent)} to be unused, got {sorted(actual_transparent)}"
        )


def render_atlas(images: dict[str, Image.Image]) -> Image.Image:
    validate_layout(images)
    atlas = Image.new(
        "RGBA",
        (ATLAS_COLUMNS * TILE_SIZE, ATLAS_ROWS * TILE_SIZE),
        (0, 0, 0, 0),
    )
    for crop in CROPS:
        source = images[crop.source]
        source_box = (
            crop.source_col * TILE_SIZE,
            crop.source_row * TILE_SIZE,
            (crop.source_col + crop.width) * TILE_SIZE,
            (crop.source_row + crop.height) * TILE_SIZE,
        )
        atlas.alpha_composite(
            source.crop(source_box),
            (crop.atlas_col * TILE_SIZE, crop.atlas_row * TILE_SIZE),
        )
    return atlas


def encode_png(atlas: Image.Image) -> bytes:
    output = BytesIO()
    atlas.save(output, format="PNG", optimize=False, compress_level=9)
    return output.getvalue()


def verify_or_write(output: Path, expected: bytes, check: bool) -> None:
    if check:
        if not output.is_file():
            raise FileNotFoundError(f"domestic atlas is missing: {output}")
        actual = output.read_bytes()
        if actual != expected:
            raise RuntimeError(
                f"domestic atlas drifted: {output}; expected {file_sha256(expected)}, "
                f"got {file_sha256(actual)}"
            )
        return
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(expected)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source-root",
        type=Path,
        default=DEFAULT_SOURCE_ROOT,
        help="path to the reviewed LPC-Revised Objects directory",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help="ignored domestic-furnishings.png output path",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="verify source pins and byte-identical output without writing",
    )
    args = parser.parse_args()

    source_root = args.source_root.resolve()
    output = args.output.resolve()
    images = verified_sources(source_root)
    encoded = encode_png(render_atlas(images))
    verify_or_write(output, encoded, args.check)

    action = "verified" if args.check else "wrote"
    print(
        f"{action} {output} ({ATLAS_COLUMNS}x{ATLAS_ROWS} tiles, "
        f"{len(CROPS)} items, sha256={file_sha256(encoded)})"
    )
    for crop in CROPS:
        print(
            f"  {crop.name}: atlas=({crop.atlas_col},{crop.atlas_row},"
            f"{crop.width},{crop.height}) source={crop.source}"
            f"@({crop.source_col},{crop.source_row},{crop.width},{crop.height})"
        )


if __name__ == "__main__":
    main()
