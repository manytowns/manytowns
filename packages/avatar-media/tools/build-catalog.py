#!/usr/bin/env python3
"""Build the ULPC creator catalog (Increment 2, P1).

Reads every `sheet_definitions/*.json` and emits ONE normalized allow-list at
`packages/avatar-media/generated/lpc-catalog.json` that the compositor, API validator,
and the SPA all read — so they cannot disagree about what is selectable.

Per item (one sheet_definition): stem, typeName, name, variants (colors),
matchBodyColor, tags, requiredTags, path, supportedBodyTypes, forcesShareAlike,
zPos bands, preview hints. Filters to the SELECTABLE set: walk-capable only (drops
the 5 attack-only weapon defs) and records `forcesShareAlike` so the UI can keep a
CC-BY-SA-clean preset. Body-type support = the body keys present in EVERY
layer_N (mirrors resolve_item: any missing body prefix -> the whole item drops).

Run: python packages/avatar-media/tools/build-catalog.py
"""

import json
import os
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
ULPC = Path(os.environ.get("LPC_ASSETS_ROOT", REPO / "assets/universal-lpc-generator"))
DEFS = ULPC / "sheet_definitions"
OUT = REPO / "packages/avatar-media/generated/lpc-catalog.json"

ALL_BODY_TYPES = ["male", "female", "muscular", "pregnant", "teen", "child"]
# A layer whose licenses include NONE of these forces the sheet to CC-BY-SA.
ATTRIB_ONLY = {"OGA-BY 3.0", "OGA-BY 3.0+", "CC0", "CC-BY 3.0", "CC-BY 4.0"}
# Non-body-type keys that can appear inside a layer_N block.
LAYER_META = {"zPos", "custom_animation", "is_mask"}

# body/frame -> source head token used by sheet_definitions replace_in_path.
HEAD_REPLACE_KEYS = {
    "male": "Human_male",
    "female": "Human_female",
    "muscular": "Human_male",
    "teen": "Human_male_small",
    "pregnant": "Human_female",
    "child": "Human_child",
}

# Fallback for defs that contain ${head} but omit replace_in_path.
HEAD_TEMPLATE_DEFAULTS = {
    "male": "male",
    "female": "female",
    "muscular": "male",
    "teen": "male",
    "pregnant": "female",
    "child": "child",
}

# path[0] top-level nav groups, in display order.
GROUP_ORDER = ["head", "torso", "arms", "legs", "feet", "body", "weapons", "tools"]

# Rail regions (Increment 2 P4) — a semantic grouping DERIVED deterministically
# from (type_name, path[0]); no per-item maintenance. The 8 raw `groups` are the
# asset spine, but `head` alone holds 449 items across 45 categories, so the rail
# would be unusable. Regions split `head` into face/hair/headwear/accessories and
# lift ears/horns/fins into `body`, and split outerwear out of `torso`. Base map
# keys on path[0]; the override sets move specific type_name families off it.
REGION_ORDER = [
    "body",
    "face",
    "hair",
    "headwear",
    "accessories",
    "torso",
    "outerwear",
    "legs",
    "feet",
    "gear",
]
PATH0_REGION = {
    "head": "face",
    "torso": "torso",
    "arms": "accessories",
    "legs": "legs",
    "feet": "feet",
    "body": "body",
    "weapons": "gear",
    "tools": "gear",
}
TYPE_REGION: dict[str, str] = {}
for _region, _names in {
    "hair": [
        "hair",
        "hairextl",
        "hairextr",
        "ponytail",
        "updo",
        "hairtie",
        "hairtie_rune",
        "beard",
        "mustache",
    ],
    "headwear": [
        "hat",
        "hat_accessory",
        "hat_overlay",
        "hat_trim",
        "hat_buckle",
        "headcover",
        "headcover_rune",
        "bandana",
        "bandana_overlay",
        "visor",
    ],
    "accessories": [
        "accessory",
        "charm",
        "earring_left",
        "earring_right",
        "earrings",
        "neck",
        "necklace",
    ],
    "body": ["ears", "ears_inner", "furry_ears", "furry_ears_skin", "horns", "fins"],
    "outerwear": [
        "jacket",
        "jacket_collar",
        "jacket_pockets",
        "jacket_trim",
        "cape",
        "cape_trim",
        "vest",
    ],
}.items():
    for _n in _names:
        TYPE_REGION[_n] = _region


def region_of(type_name: str, path: list[str]) -> str:
    """The rail region for an item: an explicit type_name override wins, else the
    path[0] base map, else `accessories` as a catch-all for unknown families."""
    if type_name in TYPE_REGION:
        return TYPE_REGION[type_name]
    return PATH0_REGION.get(path[0] if path else "", "accessories")


def humanize(s: str) -> str:
    return s.replace("_", " ").strip().title()


def forces_share_alike(defn: dict) -> bool:
    licenses: set[str] = set()
    for cr in defn.get("credits", []):
        licenses.update(cr.get("licenses", []))
    return bool(licenses) and not (licenses & ATTRIB_ONLY)


def template_value(defn: dict, name: str, body: str) -> str:
    replacements = defn.get("replace_in_path", {}).get(name, {})
    if name == "head":
        key = HEAD_REPLACE_KEYS.get(body, "Human_male")
        return replacements.get(key, HEAD_TEMPLATE_DEFAULTS.get(body, "male"))
    if name == "expression":
        return replacements.get("none", "default")
    return replacements.get("none", "")


def resolve_prefix_template(defn: dict, prefix: str, body: str) -> str:
    for name in ("head", "expression"):
        prefix = prefix.replace("${" + name + "}", template_value(defn, name, body))
    return prefix


def layer_has_walk_sheet(defn: dict, layer: dict, body: str) -> bool:
    prefix = layer.get(body)
    if not isinstance(prefix, str):
        return False
    prefix = resolve_prefix_template(defn, prefix, body)
    base = ULPC / "spritesheets" / prefix
    # Whoever has a wheelchair sits in it, and its wheels turn instead (lpc2woka.WHEELCHAIR).
    if layer.get("custom_animation") != "wheelchair":
        base /= "walk"
    variants = defn.get("variants", [])
    candidates = []
    if variants:
        candidates.append(base / f"{variants[0]}.png")
    candidates.append(ULPC / "spritesheets" / prefix / "walk.png")
    if any(c.exists() for c in candidates):
        return True
    return base.is_dir() and any(base.glob("*.png"))


def supported_body_types(defn: dict, layers: list[dict]) -> list[str]:
    """Body types present in EVERY layer and backed by actual walk sheets.

    This mirrors lpc2woka.resolve_item: any missing body prefix or missing layer
    file makes the whole item non-renderable for that body.
    """
    per_layer = [
        {k for k in layer if k not in LAYER_META and isinstance(layer[k], str)} for layer in layers
    ]
    if not per_layer:
        return []
    common = set.intersection(*per_layer)
    return [
        b
        for b in ALL_BODY_TYPES
        if b in common and all(layer_has_walk_sheet(defn, layer, b) for layer in layers)
    ]


def walk_capable(defn: dict) -> bool:
    anims = defn.get("animations")
    return anims is None or "walk" in anims


def build() -> dict:
    items: dict[str, dict] = {}
    categories: dict[str, dict] = {}
    dropped_nowalk: list[str] = []
    dropped_nosheet: list[str] = []

    for f in sorted(DEFS.glob("*.json")):
        stem = f.stem
        d = json.loads(f.read_text())
        if not walk_capable(d):
            dropped_nowalk.append(stem)
            continue
        layer_blocks = [d[k] for k in sorted(d) if k.startswith("layer_")]
        bodies = supported_body_types(d, layer_blocks)
        if not bodies:
            dropped_nosheet.append(stem)
            continue  # nothing renders for any body type
        type_name = d["type_name"]
        path = d.get("path", [])
        preview = {
            k2: d[k1]
            for k1, k2 in (
                ("preview_row", "row"),
                ("preview_column", "column"),
                ("preview_x_offset", "xOffset"),
                ("preview_y_offset", "yOffset"),
            )
            if k1 in d
        }
        items[stem] = {
            "typeName": type_name,
            "name": d.get("name", humanize(stem)),
            "variants": d.get("variants", []),
            "matchBodyColor": bool(d.get("match_body_color", False)),
            "tags": d.get("tags", []),
            "requiredTags": d.get("required_tags", []),
            "path": path,
            "region": region_of(type_name, path),
            "supportedBodyTypes": bodies,
            "forcesShareAlike": forces_share_alike(d),
            "zBands": sorted({int(b.get("zPos", 50)) for b in layer_blocks}),
            **({"preview": preview} if preview else {}),
        }
        cat = categories.setdefault(
            type_name,
            {
                "label": humanize(type_name),
                "group": path[0] if path else "other",
                "stems": [],
            },
        )
        cat["stems"].append(stem)

    # A category is a sub-part (overlay) when EVERY item requires a parent tag —
    # trims/patterns/dots that are surfaced only when their parent is selected.
    # Its `region` is the region of its type_name (all its items share one).
    for type_name, cat in categories.items():
        cat["isSubPart"] = all(items[s]["requiredTags"] for s in cat["stems"])
        cat["region"] = region_of(type_name, [cat["group"]])
        cat["stems"].sort()

    groups: dict[str, list[str]] = {}
    for type_name, cat in categories.items():
        groups.setdefault(cat["group"], []).append(type_name)
    for g in groups:
        groups[g].sort()
    ordered_groups = {g: groups[g] for g in GROUP_ORDER if g in groups} | {
        g: groups[g] for g in sorted(groups) if g not in GROUP_ORDER
    }

    regions: dict[str, list[str]] = {}
    for type_name, cat in categories.items():
        regions.setdefault(cat["region"], []).append(type_name)
    for r in regions:
        regions[r].sort()
    ordered_regions = {r: regions[r] for r in REGION_ORDER if r in regions} | {
        r: regions[r] for r in sorted(regions) if r not in REGION_ORDER
    }

    return {
        "counts": {
            "items": len(items),
            "categories": len(categories),
            "groups": len(ordered_groups),
            "regions": len(ordered_regions),
            "droppedNoWalk": len(dropped_nowalk),
            "droppedNoSheet": len(dropped_nosheet),
            "sharesAlike": sum(1 for it in items.values() if it["forcesShareAlike"]),
        },
        "groups": ordered_groups,
        "regions": ordered_regions,
        "categories": categories,
        "items": items,
    }


def main() -> int:
    catalog = build()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(catalog, indent=1, sort_keys=True), encoding="utf-8")
    print(f"wrote {OUT.relative_to(REPO)}: {catalog['counts']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
