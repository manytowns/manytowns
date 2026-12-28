#!/usr/bin/env python3
"""Render bounded POI studies from approved, naming-pending prop candidates."""

from __future__ import annotations

import json
import re
from collections import defaultdict
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path

from PIL import Image, ImageDraw

import render_prop_candidates as review

DEFAULT_OUTPUT = review.PKG / "preview/prop-scene-studies-current"
TILE = review.WORLD_TILE
CANVAS_SIZE = (960, 512)
WORLD_ORIGIN = (16, 56)
WORLD_SIZE = (20 * TILE, 13 * TILE)


@dataclass(frozen=True)
class StudyAsset:
    source: str
    candidate_id: str
    candidate_sha256: str
    semantic_name: str
    family: str
    image: Image.Image
    footprint_x: int
    footprint_width: int
    footprint_rows: int


@dataclass(frozen=True)
class Placement:
    family: str
    variant: int
    x: int
    baseline: int


@dataclass(frozen=True)
class Scene:
    key: str
    title: str
    ground: str
    placements: tuple[Placement, ...]


SCENES = (
    Scene(
        "memorial-court",
        "Memorial court",
        "stone",
        (
            Placement("STONE_MONUMENT", 1, 10, 5),
            Placement("STONE_GRAVE_MARKER", 0, 4, 7),
            Placement("STONE_GRAVE_MARKER", 3, 7, 8),
            Placement("STONE_GRAVE_MARKER", 6, 13, 8),
            Placement("STONE_GRAVE_MARKER", 9, 16, 7),
            Placement("STONE_FOUNTAIN", 0, 10, 11),
            Placement("CONIFER_GREEN", 2, 2, 11),
            Placement("CONIFER_GREEN", 3, 18, 11),
            Placement("FLOWERING_PLANT", 0, 12, 12),
        ),
    ),
    Scene(
        "farmyard-loading",
        "Farmyard loading yard",
        "dirt",
        (
            Placement("WOODEN_STORAGE_SHED", 0, 15, 7),
            Placement("HAY_BALE", 0, 3, 9),
            Placement("HAY_BALE", 1, 5, 10),
            Placement("WOODEN_HANDCART", 0, 8, 9),
            Placement("WOODEN_HANDCART", 1, 11, 10),
            Placement("HAY_TROUGH_OR_BENCH", 0, 7, 12),
            Placement("FARM_HAND_TOOL", 0, 13, 11),
            Placement("STACKED_FIREWOOD", 0, 17, 10),
            Placement("WOODEN_BARREL", 0, 18, 12),
        ),
    ),
    Scene(
        "market-corner",
        "Market corner",
        "cobble",
        (
            Placement("MARKET_STALL_OR_WAGON", 0, 14, 7),
            Placement("MARKET_STALL_FRAME", 0, 9, 8),
            Placement("MARKET_CURTAIN", 0, 18, 8),
            Placement("MARKET_COUNTER", 0, 6, 10),
            Placement("MARKET_COUNTER_OR_CRATE", 1, 11, 11),
            Placement("HANGING_SHOP_SIGN", 0, 4, 8),
            Placement("HANGING_BANNER", 0, 16, 10),
            Placement("WOODEN_HANDCART", 2, 4, 12),
            Placement("HOME_FURNISHING", 0, 8, 12),
        ),
    ),
    Scene(
        "field-camp",
        "Field camp and range",
        "grass",
        (
            Placement("ARCHERY_RANGE_PROP", 0, 4, 8),
            Placement("ARCHERY_RANGE_PROP", 1, 6, 10),
            Placement("CAMP_TRIPOD_OR_FRAME", 0, 15, 8),
            Placement("CAMP_TRIPOD_OR_FRAME", 1, 17, 10),
            Placement("CAMPFIRE", 0, 10, 10),
            Placement("CAMP_TOOL_OR_RACK", 0, 8, 12),
            Placement("FALLEN_WOOD", 0, 12, 12),
            Placement("CONIFER_GREEN", 5, 2, 11),
            Placement("GRASS_OR_REED", 0, 18, 12),
        ),
    ),
)


def semantic_family(name: str) -> str:
    return re.sub(r"_[A-Z]+$", "", name)


def load_study_assets(
    decisions_path: Path = review.DEFAULT_DECISIONS,
    retries_path: Path = review.DEFAULT_RETRIES,
    suggestions_path: Path = review.DEFAULT_SUGGESTIONS,
) -> dict[str, list[StudyAsset]]:
    decisions = review.load_review_decisions(decisions_path)
    retries = review.load_review_retries(retries_path)
    suggestions = review.load_semantic_catalog(suggestions_path)
    assets: dict[str, list[StudyAsset]] = defaultdict(list)

    for spec in review.SOURCES.values():
        material = review.materialize_source(spec)
        image, _ = review.apply_chroma_keys(material.image, spec.chroma_keys)
        source_hash = material.sha256
        discovery = review.detect_candidates(image, spec)
        refinement = review.apply_review_refinement(
            spec,
            image,
            discovery,
            decisions,
            source_hash,
            retries,
        )
        for candidate in refinement.candidates:
            selection = refinement.selection_masks[candidate.candidate_id]
            _, metadata = review.resolve_metadata(
                spec,
                candidate,
                selection,
                source_hash,
                {},
                suggestions,
            )
            if metadata.get("origin") != "batch":
                continue
            semantic_name = str(metadata["semanticName"])
            family = semantic_family(semantic_name)
            seated = review.runtime_asset_view(review.seat_candidate(image, candidate, selection))
            assets[family].append(
                StudyAsset(
                    source=spec.key,
                    candidate_id=candidate.candidate_id,
                    candidate_sha256=review.candidate_sha256(candidate, selection),
                    semantic_name=semantic_name,
                    family=family,
                    image=seated,
                    footprint_x=candidate.footprint_x,
                    footprint_width=candidate.footprint_width,
                    footprint_rows=candidate.footprint_rows,
                )
            )
    for family in assets:
        assets[family].sort(key=lambda asset: asset.semantic_name)
    return dict(assets)


GROUND_COLORS = {
    "stone": ((76, 73, 67, 255), (86, 82, 74, 255)),
    "dirt": ((91, 67, 48, 255), (101, 75, 51, 255)),
    "cobble": ((69, 66, 62, 255), (80, 75, 68, 255)),
    "grass": ((57, 78, 54, 255), (65, 88, 58, 255)),
}


def ground_panel(kind: str) -> Image.Image:
    colors = GROUND_COLORS[kind]
    panel = Image.new("RGBA", WORLD_SIZE, colors[0])
    draw = ImageDraw.Draw(panel)
    for y in range(0, panel.height, TILE):
        for x in range(0, panel.width, TILE):
            color = colors[(x // TILE + y // TILE) % 2]
            draw.rectangle((x, y, x + TILE - 1, y + TILE - 1), fill=color)
            draw.line((x, y, x + TILE - 1, y), fill=(34, 31, 28, 70))
            draw.line((x, y, x, y + TILE - 1), fill=(34, 31, 28, 70))
    return panel


def resolve_scene_assets(
    scene: Scene, assets: dict[str, list[StudyAsset]]
) -> list[tuple[Placement, StudyAsset]]:
    resolved = []
    for placement in scene.placements:
        variants = assets.get(placement.family, [])
        if placement.variant >= len(variants):
            raise ValueError(
                f"{scene.key}: {placement.family} variant {placement.variant} is unavailable "
                f"({len(variants)} candidates)"
            )
        resolved.append((placement, variants[placement.variant]))
    return resolved


def render_scene(
    scene: Scene,
    resolved: list[tuple[Placement, StudyAsset]],
    *,
    collision: bool,
) -> Image.Image:
    canvas = Image.new("RGBA", CANVAS_SIZE, (19, 18, 17, 255))
    canvas.alpha_composite(ground_panel(scene.ground), WORLD_ORIGIN)
    draw = ImageDraw.Draw(canvas)
    draw.text((16, 16), scene.title.upper(), fill=(222, 171, 72, 255))
    draw.text(
        (CANVAS_SIZE[0] - 284, 16),
        "REVIEW STUDY / UNPROMOTED",
        fill=(177, 164, 143, 255),
    )

    ordered = sorted(resolved, key=lambda item: (item[0].baseline, item[0].x))
    legend_x = WORLD_ORIGIN[0] + WORLD_SIZE[0] + 22
    for index, (placement, asset) in enumerate(ordered, start=1):
        center_x = WORLD_ORIGIN[0] + placement.x * TILE
        baseline = WORLD_ORIGIN[1] + placement.baseline * TILE
        image_x = center_x - asset.image.width // 2
        image_y = baseline - asset.image.height
        canvas.alpha_composite(asset.image, (image_x, image_y))
        if collision and asset.footprint_rows:
            collision_layer = Image.new("RGBA", CANVAS_SIZE, (0, 0, 0, 0))
            collision_draw = ImageDraw.Draw(collision_layer)
            x0 = image_x + asset.footprint_x * TILE
            x1 = x0 + asset.footprint_width * TILE - 1
            y0 = baseline - asset.footprint_rows * TILE
            collision_draw.rectangle(
                (x0, y0, x1, baseline - 1),
                fill=(218, 62, 52, 118),
                outline=(239, 92, 75, 255),
            )
            canvas.alpha_composite(collision_layer)
        draw.ellipse(
            (center_x - 8, baseline - 8, center_x + 8, baseline + 8),
            fill=(19, 18, 17, 230),
            outline=(222, 171, 72, 255),
        )
        draw.text((center_x - 3, baseline - 6), str(index), fill=(245, 231, 202, 255))
        legend_y = 54 + (index - 1) * 44
        draw.text(
            (legend_x, legend_y), f"{index}. {asset.semantic_name}", fill=(245, 231, 202, 255)
        )
        draw.text(
            (legend_x, legend_y + 16),
            asset.candidate_id,
            fill=(148, 137, 120, 255),
        )
    return canvas


def asset_record(asset: StudyAsset) -> dict[str, object]:
    record = asdict(asset)
    record.pop("image")
    return record


def index_html(scene_records: list[dict[str, object]]) -> str:
    studies = "\n".join(
        f"""
<section>
  <header><h2>{scene['title']}</h2><span>{len(scene['assets'])} assets</span></header>
  <div class="views">
    <figure><img src="{scene['image']}" alt="{scene['title']} composition"><figcaption>Composition</figcaption></figure>
    <figure><img src="{scene['collisionImage']}" alt="{scene['title']} collision view"><figcaption>Collision</figcaption></figure>
  </div>
</section>"""
        for scene in scene_records
    )
    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Prop scene studies</title>
  <style>
    :root {{ color-scheme: dark; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }}
    * {{ box-sizing: border-box; }}
    body {{ margin: 0; background: #131211; color: #f5e7ca; }}
    main {{ width: min(1800px, 100%); margin: 0 auto; padding: 24px; }}
    h1, h2 {{ margin: 0; font-size: 18px; letter-spacing: 0; }}
    .status {{ margin: 8px 0 24px; color: #b19f86; }}
    section {{ padding: 16px 0 24px; border-top: 1px solid #463e34; }}
    section header {{ display: flex; justify-content: space-between; gap: 16px; margin-bottom: 12px; }}
    section header span, figcaption {{ color: #b19f86; font-size: 13px; }}
    .views {{ display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }}
    figure {{ min-width: 0; margin: 0; }}
    img {{ display: block; width: 100%; height: auto; image-rendering: pixelated; border: 1px solid #463e34; }}
    figcaption {{ padding-top: 6px; }}
    @media (max-width: 900px) {{ .views {{ grid-template-columns: 1fr; }} main {{ padding: 16px; }} }}
  </style>
</head>
<body><main>
  <h1>Prop scene studies</h1>
  <p class="status">Review-only / unpromoted batch proposals</p>
  {studies}
</main></body>
</html>
"""


def build_studies(
    output: Path = DEFAULT_OUTPUT,
    assets: dict[str, list[StudyAsset]] | None = None,
) -> dict[str, object]:
    review.reset_output(output)
    available = assets if assets is not None else load_study_assets()
    scene_records = []
    previews = []
    for scene in SCENES:
        resolved = resolve_scene_assets(scene, available)
        standard = render_scene(scene, resolved, collision=False)
        collision = render_scene(scene, resolved, collision=True)
        standard_path = output / f"{scene.key}.png"
        collision_path = output / f"{scene.key}-collision.png"
        standard.convert("RGB").save(standard_path)
        collision.convert("RGB").save(collision_path)
        previews.append(standard.resize((480, 256), Image.Resampling.NEAREST))
        scene_records.append(
            {
                "key": scene.key,
                "title": scene.title,
                "ground": scene.ground,
                "image": standard_path.name,
                "collisionImage": collision_path.name,
                "assets": [asset_record(asset) for _, asset in resolved],
            }
        )
    index = Image.new("RGB", (960, 512), (19, 18, 17))
    for position, preview in enumerate(previews):
        index.paste(preview, ((position % 2) * 480, (position // 2) * 256))
    index.save(output / "index.png")
    manifest = {
        "schemaVersion": "prop-scene-studies@1",
        "generatedAt": datetime.now(UTC).isoformat(),
        "retention": "replace-current",
        "status": "review-only-unpromoted",
        "scenes": scene_records,
    }
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    (output / "index.html").write_text(index_html(scene_records))
    print(f"open {output / 'index.html'}")
    return manifest


if __name__ == "__main__":
    build_studies()
