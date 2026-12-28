#!/usr/bin/env python3
"""Parse the owner-reviewed prop markup into prefab catalogs.

Reads markup/prop-extents/*.tmx — every surviving extent rectangle (the
owner's curation IS the catalog) plus its optional footprint — and:

1. Composes a tile-aligned atlas per sheet at assets/lpc-composed/
   prefabs-<sheet>.png. Sprites are shelf-packed into ceil(w/32) x
   ceil(h/32) tile blocks, art flush-bottom (props sit on their tile row)
   and x-centered. The raw sheets author on arbitrary offsets (doors at
   x%64=24, windows on half-tiles); composing is what makes them
   stampable as tile rects at all.
2. Quantizes pixel footprints to tile spans within each block
   (footprintRows + optional {x,w} inset — walk-behind canopies).
3. Emits packs/prop-prefabs.generated.ts (COMMITTED, asset-free import):
   per-sheet atlas geometry + prefab tuples keyed by the semantic names.

packs/prop-prefabs.ts wraps the data as ProcessedPacks and the flat
PROPS map. Re-run after any markup change:
  python3 tools/parse-prop-markup.py
"""

import xml.etree.ElementTree as ET
from math import ceil
from pathlib import Path

from PIL import Image

import prop_repairs

REPO = Path(__file__).resolve().parents[3]
MARKUP = REPO / "packages/wa-maps/markup/prop-extents"
ASSETS = REPO / "assets"
OUT_DIR = ASSETS / "lpc-composed"
OUT_TS = REPO / "packages/wa-maps/packs/prop-prefabs.generated.ts"

TILE = 32
ATLAS_COLS = 16  # 512px — matches the source sheets' footprint on disk

SHEETS = {
    "trees-dead": {
        "image": ASSETS / "lpc-trees/lpc-trees/trees-dead.png",
        "class": "flora",
    },
    "doors": {
        "image": ASSETS / "lpc-windows-doors/doors.png",
        "class": "wall-mount",
    },
    "windows": {
        "image": ASSETS / "lpc-windows-doors/windows.png",
        "class": "wall-mount",
    },
    "containers": {
        "image": ASSETS / "lpc-containers/container-v4_1/container.png",
        "class": "prop",
    },
    "beach-desert": {
        "image": ASSETS / "lpc-beach-desert/lpc-beach-desert/beach-desert.png",
        "class": "prop",
    },
    "rocks": {
        "image": ASSETS / "lpc-rocks/rocks/rocks.png",
        "class": "prop",
        "solid": True,  # boulders/piles collide the full silhouette (not a trunk)
    },
    "signposts": {
        "image": ASSETS / "lpc-signposts-graves/signpost-outsidestuff.png",
        "class": "prop",
    },
}


def read_markup(sheet):
    root = ET.parse(MARKUP / f"{sheet}.tmx").getroot()
    groups = {g.get("name"): g for g in root.findall("objectgroup")}

    def rects(group):
        out = {}
        for o in groups[group].findall("object"):
            out[o.get("name")] = tuple(
                round(float(o.get(k))) for k in ("x", "y", "width", "height")
            )
        return out

    return rects("extents"), rects("footprints")


def compose(sheet, cfg):
    extents, footprints = read_markup(sheet)
    src = Image.open(cfg["image"]).convert("RGBA")

    items = []
    for name, (x, y, w, h) in extents.items():
        tw, th = max(1, ceil(w / TILE)), max(1, ceil(h / TILE))
        items.append((name, (x, y, w, h), tw, th))
    # shelf-pack: tall first keeps shelves dense; name second for determinism
    items.sort(key=lambda it: (-it[3], -it[2], it[0]))

    shelves = []  # (y_tiles, height_tiles, cursor_x_tiles)
    placed = {}
    atlas_rows = 0
    for name, rect, tw, th in items:
        spot = None
        for s in shelves:
            if s["h"] >= th and s["x"] + tw <= ATLAS_COLS:
                spot = s
                break
        if spot is None:
            spot = {"y": atlas_rows, "h": th, "x": 0}
            shelves.append(spot)
            atlas_rows += th
        placed[name] = (spot["x"], spot["y"], tw, th, rect)
        spot["x"] += tw

    atlas = Image.new("RGBA", (ATLAS_COLS * TILE, atlas_rows * TILE))
    repairs = prop_repairs.load_repairs()
    prefabs = {}
    for name, (tx, ty, tw, th, (sx, sy, sw, sh)) in placed.items():
        art = src.crop((sx, sy, sx + sw, sy + sh))
        ox = tx * TILE + (tw * TILE - sw) // 2  # centered
        oy = ty * TILE + th * TILE - sh  # flush-bottom
        block = Image.new("RGBA", (tw * TILE, th * TILE))
        block.alpha_composite(art, (ox - tx * TILE, oy - ty * TILE))
        block = prop_repairs.repaired(block, src, repairs.get(name))
        atlas.alpha_composite(block, (tx * TILE, ty * TILE))

        entry = {"x": tx, "y": ty, "w": tw, "h": th, "footprintRows": 1}
        if cfg.get("solid"):
            # Solid obstacle (rocks, furniture): collide the WHOLE silhouette,
            # not a tree-like trunk with a walk-behind canopy above it. A rock
            # is ground-mass — you walk AROUND it, never into its upper body.
            # footprintRows = full height drives overheadRows -> 0 (all below),
            # and the row-sort still renders it over players standing behind.
            entry["footprintRows"] = th
        else:
            fp = footprints.get(name)
            if fp:
                fx, fy, fw, fh = fp
                # footprint in block-local pixels (same placement transform)
                bx0 = (ox - tx * TILE) + (fx - sx)
                by0 = (oy - ty * TILE) + (fy - sy)
                c0 = max(0, bx0 // TILE)
                c1 = min(tw, ceil((bx0 + fw) / TILE))
                rows = min(th, max(1, ceil((th * TILE - by0) / TILE)))
                entry["footprintRows"] = rows
                if c1 - c0 < tw and c1 > c0:
                    entry["footprint"] = {"x": int(c0), "w": int(c1 - c0)}
        prefabs[name] = entry

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    atlas.save(OUT_DIR / f"prefabs-{sheet}.png")
    return {
        "image": f"lpc-composed/prefabs-{sheet}.png",
        "columns": ATLAS_COLS,
        "rows": atlas_rows,
        "class": cfg["class"],
        "prefabs": dict(sorted(prefabs.items())),
    }


def emit(sheets):
    lines = [
        "/* eslint-disable */",
        "// GENERATED by tools/parse-prop-markup.py from the owner-reviewed",
        "// markup/prop-extents tmx files — DO NOT EDIT. Re-run the tool after",
        "// markup changes. Geometry is tile units on the composed atlases",
        "// (assets/lpc-composed/prefabs-*.png, rebuilt by the same run).",
        "",
        "export interface GeneratedPrefab {",
        "  x: number;",
        "  y: number;",
        "  w: number;",
        "  h: number;",
        "  footprintRows: number;",
        "  footprint?: { x: number; w: number };",
        "}",
        "",
        "export interface GeneratedPrefabSheet {",
        "  image: string;",
        "  columns: number;",
        "  rows: number;",
        '  class: "flora" | "wall-mount" | "prop" | "vehicle";',
        "  prefabs: Record<string, GeneratedPrefab>;",
        "}",
        "",
        "export const PROP_PREFAB_SHEETS: Record<string, GeneratedPrefabSheet> = {",
    ]
    for sheet, data in sheets.items():
        lines.append(f'  "{sheet}": {{')
        lines.append(f'    image: {data["image"]!r},'.replace("'", '"'))
        lines.append(f'    columns: {data["columns"]},')
        lines.append(f'    rows: {data["rows"]},')
        lines.append(f'    class: "{data["class"]}",')
        lines.append("    prefabs: {")
        for name, e in data["prefabs"].items():
            fp = (
                f', footprint: {{ x: {e["footprint"]["x"]}, w: {e["footprint"]["w"]} }}'
                if "footprint" in e
                else ""
            )
            lines.append(
                f'      {name}: {{ x: {e["x"]}, y: {e["y"]}, w: {e["w"]}, '
                f'h: {e["h"]}, footprintRows: {e["footprintRows"]}{fp} }},'
            )
        lines.append("    },")
        lines.append("  },")
    lines.append("};")
    OUT_TS.write_text("\n".join(lines) + "\n")


def main():
    out = {}
    total = 0
    for sheet, cfg in SHEETS.items():
        data = compose(sheet, cfg)
        n = len(data["prefabs"])
        total += n
        print(
            f"{sheet}: {n} prefabs -> prefabs-{sheet}.png " f"({ATLAS_COLS}x{data['rows']} tiles)"
        )
        out[sheet] = data
    emit(out)
    print(f"total {total} prefabs -> {OUT_TS.name}")


if __name__ == "__main__":
    main()
