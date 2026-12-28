#!/usr/bin/env python3
"""Build a bounded visual-review bundle for every rendered Test Gallery case."""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import os
import re
import shutil
import textwrap
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

from tmj_render import TmjRenderer, crop_with_background, nearest

PKG = Path(__file__).resolve().parent.parent
DEFAULT_DIST = PKG / "dist"
DEFAULT_OUTPUT = PKG / "preview" / "gallery-review"
DEFAULT_KEEP_RUNS = 3
PADDING_TILES = 1


@dataclass(frozen=True)
class GalleryCase:
    hall: str
    number: int
    case_id: str
    proves: str
    area: dict[str, Any]


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def safe_slug(value: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", value.strip()).strip("-.")
    return slug[:120] or "unknown"


def build_id_for(dist: Path) -> str:
    build_id_file = dist / "BUILD_ID"
    if build_id_file.exists() and build_id_file.read_text().strip():
        return build_id_file.read_text().strip()
    digest = hashlib.sha256((dist / "zoo" / "legend.json").read_bytes()).hexdigest()
    return f"unstamped-{digest[:12]}"


def load_avatar(dist: Path, explicit: Path | None = None) -> tuple[Image.Image, str]:
    candidates: list[Path]
    if explicit:
        candidates = [explicit]
    else:
        lpc = sorted((dist / "wokas" / "lpc").glob("*.png"))
        preferred = [path for path in lpc if "strain" not in path.name]
        candidates = preferred or lpc or sorted((dist / "wokas").rglob("*.png"))
    if not candidates:
        raise FileNotFoundError(
            "no WOKA sheet found; generate hydrated dist output or pass --avatar"
        )
    path = candidates[0]
    sheet = Image.open(path).convert("RGBA")
    if sheet.size == (32, 32):
        return sheet, str(path)
    if sheet.width % 3 or sheet.height % 4:
        raise ValueError(f"{path}: expected a 3x4 WOKA sheet or a 32x32 frame")
    frame_width, frame_height = sheet.width // 3, sheet.height // 4
    frame = sheet.crop((frame_width, 0, frame_width * 2, frame_height))
    return frame, str(path)


def load_cases(dist: Path, hall: str, renderer: TmjRenderer) -> list[GalleryCase]:
    legend = json.loads((dist / "zoo" / "legend.json").read_text())
    if hall not in legend:
        raise ValueError(f'legend has no hall "{hall}"')
    wam = json.loads((dist / "zoo" / f"{hall}.wam").read_text())
    areas = {area["name"]: area for area in wam["areas"]}
    cases: list[GalleryCase] = []
    for entry in legend[hall]:
        number = int(entry["n"])
        case_id = str(entry["id"])
        area_name = f"{number:02d} {case_id}"
        if area_name not in areas:
            raise ValueError(f'{hall}: WAM is missing gallery area "{area_name}"')
        area = areas[area_name]
        for key, unit in (("x", renderer.tile_width), ("y", renderer.tile_height)):
            if int(area[key]) % unit:
                raise ValueError(f"{area_name}: {key} is not tile-aligned")
        for key, unit in (("width", renderer.tile_width), ("height", renderer.tile_height)):
            if int(area[key]) <= 0 or int(area[key]) % unit:
                raise ValueError(f"{area_name}: {key} is not a positive tile multiple")
        cases.append(
            GalleryCase(
                hall=hall,
                number=number,
                case_id=case_id,
                proves=str(entry["proves"]),
                area=area,
            )
        )
    return cases


def tile_bounds(case: GalleryCase, renderer: TmjRenderer) -> tuple[int, int, int, int]:
    return (
        int(case.area["x"]) // renderer.tile_width,
        int(case.area["y"]) // renderer.tile_height,
        int(case.area["width"]) // renderer.tile_width,
        int(case.area["height"]) // renderer.tile_height,
    )


def crop_box(case: GalleryCase, renderer: TmjRenderer) -> tuple[int, int, int, int]:
    pad_x = PADDING_TILES * renderer.tile_width
    pad_y = PADDING_TILES * renderer.tile_height
    return (
        int(case.area["x"]) - pad_x,
        int(case.area["y"]) - pad_y,
        int(case.area["x"]) + int(case.area["width"]) + pad_x,
        int(case.area["y"]) + int(case.area["height"]) + pad_y,
    )


def nearest_walkable(
    target: tuple[int, int],
    bounds: tuple[int, int, int, int],
    blocked: set[tuple[int, int]],
    *,
    y_limit: tuple[str, int] | None = None,
) -> tuple[int, int]:
    x0, y0, width, height = bounds
    candidates = [
        (x, y)
        for y in range(y0, y0 + height)
        for x in range(x0, x0 + width)
        if (x, y) not in blocked
    ]
    if y_limit:
        direction, edge = y_limit
        if direction not in {"before", "after"}:
            raise ValueError(f'unknown y-limit direction "{direction}"')
        limited = [
            cell
            for cell in candidates
            if (direction == "before" and cell[1] <= edge)
            or (direction == "after" and cell[1] >= edge)
        ]
        if limited:
            candidates = limited
    if not candidates:
        raise ValueError("gallery bay has no walkable avatar probe cell")
    tx, ty = target
    return min(
        candidates, key=lambda cell: (abs(cell[0] - tx) + abs(cell[1] - ty), cell[1], cell[0])
    )


def select_avatar_probes(
    case: GalleryCase,
    renderer: TmjRenderer,
) -> dict[str, tuple[int, int]]:
    bounds = tile_bounds(case, renderer)
    x0, y0, width, height = bounds
    bay_cells = {(x, y) for y in range(y0, y0 + height) for x in range(x0, x0 + width)}
    blocked = renderer.collision_cells() & bay_cells
    art = renderer.art_cells(bounds)
    anchors = blocked or art
    if anchors:
        min_x = min(x for x, _ in anchors)
        max_x = max(x for x, _ in anchors)
        min_y = min(y for _, y in anchors)
        max_y = max(y for _, y in anchors)
        center_x = (min_x + max_x) // 2
        behind = nearest_walkable(
            (center_x, min_y - 1),
            bounds,
            blocked,
            y_limit=("before", min_y),
        )
        front = nearest_walkable(
            (center_x, max_y + 1),
            bounds,
            blocked,
            y_limit=("after", max_y),
        )
    else:
        center_x = x0 + width // 2
        center_y = y0 + height // 2
        behind = nearest_walkable((center_x, center_y - 2), bounds, blocked)
        front = nearest_walkable((center_x, center_y + 2), bounds, blocked)
    if front == behind:
        front = nearest_walkable((front[0] + 2, front[1] + 2), bounds, blocked)
    return {"behind": behind, "front": front}


def save_scaled(image: Image.Image, path: Path, zoom: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    nearest(image, zoom).save(path)


def contact_sheet(
    hall: str,
    rows: list[tuple[GalleryCase, dict[str, Image.Image]]],
) -> Image.Image:
    if not rows:
        raise ValueError(f"{hall}: cannot make an empty contact sheet")
    font = ImageFont.load_default()
    label_width = 280
    gap = 8
    panel_width = max(image.width for _, images in rows for image in images.values())
    panel_height = max(image.height for _, images in rows for image in images.values())
    columns = ["render", "collision", "behind", "front"]
    header_height = 42
    row_height = panel_height + gap
    width = label_width + len(columns) * (panel_width + gap) + gap
    height = header_height + len(rows) * row_height + gap
    sheet = Image.new("RGB", (width, height), (24, 22, 20))
    draw = ImageDraw.Draw(sheet)
    draw.text((10, 10), f"Gallery: {hall}", fill=(232, 220, 200), font=font)
    for index, label in enumerate(columns):
        x = label_width + index * (panel_width + gap)
        draw.text((x, 10), label.upper(), fill=(217, 154, 61), font=font)
    for row_index, (case, images) in enumerate(rows):
        y = header_height + row_index * row_height
        draw.text(
            (10, y + 4),
            f"{case.number:02d}  {case.case_id}",
            fill=(120, 235, 170),
            font=font,
        )
        for line_index, line in enumerate(textwrap.wrap(case.proves, width=42)[:8]):
            draw.text(
                (10, y + 22 + line_index * 12),
                line,
                fill=(176, 164, 146),
                font=font,
            )
        for column_index, label in enumerate(columns):
            x = label_width + column_index * (panel_width + gap)
            sheet.paste(images[label].convert("RGB"), (x, y))
    return sheet


def render_index(build_id: str, manifest: dict[str, Any]) -> str:
    nav = " ".join(
        f'<a href="#{html.escape(hall["hall"])}">{html.escape(hall["hall"])}</a>'
        for hall in manifest["halls"]
    )
    sections: list[str] = []
    for hall in manifest["halls"]:
        cards: list[str] = []
        for case in hall["cases"]:
            figures = "".join(
                (
                    f'<figure><a href="{html.escape(case["files"][kind])}">'
                    f'<img src="{html.escape(case["files"][kind])}" '
                    f'alt="{html.escape(case["id"])} {kind}"></a>'
                    f"<figcaption>{kind}</figcaption></figure>"
                )
                for kind in ("render", "collision", "behind", "front")
            )
            probes = case["avatarProbes"]
            cards.append(
                f'<article id="{html.escape(case["id"])}"><h3>'
                f'{case["number"]:02d} {html.escape(case["id"])}</h3>'
                f'<p>{html.escape(case["proves"])}</p><div class="variants">{figures}</div>'
                f'<code>behind={probes["behind"]} front={probes["front"]}</code></article>'
            )
        sections.append(
            f'<section id="{html.escape(hall["hall"])}"><h2>{html.escape(hall["hall"])}</h2>'
            f'<p><a href="{html.escape(hall["contactSheet"])}">Open hall contact sheet</a></p>'
            f'{"".join(cards)}</section>'
        )
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Gallery review {html.escape(build_id)}</title>
<style>
:root {{ color-scheme: dark; font-family: ui-monospace, monospace; background:#181614; color:#e8dcc8; }}
body {{ margin:0; }} header, main {{ max-width:1500px; margin:auto; padding:20px; }}
header {{ position:sticky; top:0; background:#181614f2; border-bottom:1px solid #4a4034; z-index:2; }}
nav {{ display:flex; flex-wrap:wrap; gap:12px; }} a {{ color:#d99a3d; }}
section {{ margin:32px 0 64px; }} article {{ border-top:1px solid #4a4034; padding:20px 0; }}
h1,h2,h3 {{ letter-spacing:0; }} p {{ color:#b0a492; }}
.variants {{ display:grid; grid-template-columns:repeat(4,minmax(180px,1fr)); gap:10px; }}
figure {{ margin:0; }} img {{ width:100%; image-rendering:pixelated; background:#181614; }}
figcaption {{ color:#d99a3d; text-transform:uppercase; font-size:12px; }}
code {{ display:block; margin-top:8px; color:#78ebaa; }}
@media (max-width:900px) {{ .variants {{ grid-template-columns:repeat(2,1fr); }} }}
</style></head><body>
<header><h1>Test Gallery visual review</h1><p>Build <code>{html.escape(build_id)}</code></p>
<nav>{nav}</nav></header><main>{''.join(sections)}</main></body></html>"""


def review_checklist(build_id: str, manifest: dict[str, Any]) -> str:
    lines = [
        "# Test Gallery visual review",
        "",
        f"Build: `{build_id}`",
        "",
        "Review each case for native 32px readability, palette/style cohesion, scale, collision, and",
        "front/behind avatar layering. Record defects by case ID.",
        "",
    ]
    for hall in manifest["halls"]:
        lines.extend((f'## {hall["hall"]}', ""))
        for case in hall["cases"]:
            lines.append(f'- [ ] `{case["id"]}` - {case["proves"]}')
        lines.append("")
    return "\n".join(lines)


def prune_runs(runs: Path, keep_runs: int, current: Path) -> list[str]:
    candidates = [
        path for path in runs.iterdir() if path.is_dir() and not path.name.startswith(".")
    ]
    candidates.sort(key=lambda path: path.stat().st_mtime_ns, reverse=True)
    retained = candidates[:keep_runs]
    if current not in retained:
        retained[-1:] = [current]
    retained_set = set(retained)
    removed: list[str] = []
    for path in candidates:
        if path not in retained_set:
            removed.append(path.name)
            shutil.rmtree(path)
    return removed


def generate_review(
    dist: Path,
    output_root: Path,
    *,
    keep_runs: int = DEFAULT_KEEP_RUNS,
    zoom: int = 3,
    avatar_path: Path | None = None,
) -> Path:
    if not 1 <= keep_runs <= 20:
        raise ValueError("keep_runs must be between 1 and 20")
    if not 1 <= zoom <= 8:
        raise ValueError("zoom must be between 1 and 8")
    if not (dist / "zoo" / "legend.json").exists():
        raise FileNotFoundError(f"{dist}: generated zoo/legend.json is missing; run pnpm gen")
    build_id = build_id_for(dist)
    run_slug = safe_slug(build_id)
    runs = output_root / "runs"
    runs.mkdir(parents=True, exist_ok=True)
    temporary = runs / f".{run_slug}.tmp"
    target = runs / run_slug
    shutil.rmtree(temporary, ignore_errors=True)
    temporary.mkdir(parents=True)

    avatar, avatar_source = load_avatar(dist, avatar_path)
    legend = json.loads((dist / "zoo" / "legend.json").read_text())
    manifest: dict[str, Any] = {
        "schemaVersion": "gallery-review@1",
        "buildId": build_id,
        "generatedAt": datetime.now(UTC).isoformat(),
        "zoom": zoom,
        "retention": {"keepRuns": keep_runs},
        "avatarSource": avatar_source,
        "halls": [],
    }

    try:
        for hall in legend:
            renderer = TmjRenderer(dist / "zoo" / f"{hall}.tmj")
            cases = load_cases(dist, hall, renderer)
            flat = renderer.render()
            collision = renderer.collision_overlay(flat)
            below, above = renderer.scene_planes()
            hall_manifest: dict[str, Any] = {"hall": hall, "cases": []}
            contact_rows: list[tuple[GalleryCase, dict[str, Image.Image]]] = []
            hall_dir = temporary / hall
            for case in cases:
                case_dir = hall_dir / f"{case.number:02d}-{safe_slug(case.case_id)}"
                box = crop_box(case, renderer)
                probes = select_avatar_probes(case, renderer)
                images = {
                    "render": crop_with_background(flat, box),
                    "collision": crop_with_background(collision, box),
                    "behind": crop_with_background(
                        renderer.with_avatar(below, above, avatar, probes["behind"]), box
                    ),
                    "front": crop_with_background(
                        renderer.with_avatar(below, above, avatar, probes["front"]), box
                    ),
                }
                files: dict[str, str] = {}
                digests: dict[str, str] = {}
                for kind, image in images.items():
                    path = case_dir / f"{kind}.png"
                    save_scaled(image, path, zoom)
                    files[kind] = str(path.relative_to(temporary))
                    digests[kind] = file_sha256(path)
                contact_rows.append((case, images))
                hall_manifest["cases"].append(
                    {
                        "number": case.number,
                        "id": case.case_id,
                        "proves": case.proves,
                        "area": {key: int(case.area[key]) for key in ("x", "y", "width", "height")},
                        "avatarProbes": {key: list(value) for key, value in probes.items()},
                        "files": files,
                        "sha256": digests,
                    }
                )
            contact_path = hall_dir / "contact-sheet.png"
            contact_path.parent.mkdir(parents=True, exist_ok=True)
            contact_sheet(hall, contact_rows).save(contact_path)
            hall_manifest["contactSheet"] = str(contact_path.relative_to(temporary))
            manifest["halls"].append(hall_manifest)

        (temporary / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
        (temporary / "review-checklist.md").write_text(review_checklist(build_id, manifest))
        (temporary / "index.html").write_text(render_index(build_id, manifest))
        if target.exists():
            shutil.rmtree(target)
        os.replace(temporary, target)
    except Exception:
        shutil.rmtree(temporary, ignore_errors=True)
        raise

    removed = prune_runs(runs, keep_runs, target)
    (output_root / "CURRENT").write_text(run_slug + "\n")
    (output_root / "index.html").write_text(
        '<!doctype html><meta charset="utf-8">'
        f'<meta http-equiv="refresh" content="0; url=runs/{html.escape(run_slug)}/index.html">'
        f'<a href="runs/{html.escape(run_slug)}/index.html">Open current gallery review</a>\n'
    )
    print(
        f"gallery review: {sum(len(h['cases']) for h in manifest['halls'])} cases, "
        f"build {build_id}, retained "
        f"{min(keep_runs, sum(path.is_dir() for path in runs.iterdir()))} run(s)"
    )
    if removed:
        print(f"pruned old gallery review run(s): {', '.join(removed)}")
    print(f"open {output_root / 'index.html'}")
    return target


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=DEFAULT_DIST)
    parser.add_argument("--output-root", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--keep-runs", type=int, default=DEFAULT_KEEP_RUNS)
    parser.add_argument("--zoom", type=int, default=3)
    parser.add_argument("--avatar", type=Path)
    args = parser.parse_args()
    generate_review(
        args.dist.resolve(),
        args.output_root.resolve(),
        keep_runs=args.keep_runs,
        zoom=args.zoom,
        avatar_path=args.avatar.resolve() if args.avatar else None,
    )


if __name__ == "__main__":
    main()
