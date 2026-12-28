#!/usr/bin/env python3
"""Sample a representative hex per (item, variant) from the real LPC walk PNGs.

Emits `packages/avatar-media/generated/lpc-swatches.json` = {stem: {variant: "#rrggbb"}},
a sidecar the creator SPA's color tray reads so a swatch shows the ACTUAL garment
color instead of the word "brown". Kept OUT of build-catalog.py on purpose: that
generator is pure stdlib (JSON->JSON); pixel sampling needs Pillow/numpy, a heavier
dependency that shouldn't gate the fast catalog rebuild.

Method (verified against real sheets): open each variant's `walk` PNG, keep only
opaque pixels (alpha>=250) that clear a luminance floor (>=40, drops the ~1px dark
outline + deep self-shadow), and take the MODAL surviving RGB — that lands on the
garment's flat midtone, which is what reads as "the color". Sampling a fixed pixel
is fragile (LPC outlines/feathers every sprite); the modal-across-all-frames pass
is robust (e.g. hair blonde -> #e09e2b, not the naive #331313 shadow strand).

SKIPS: `match_body_color` defs (their color is slaved to skin tint — no own tray),
single-variant defs (nothing to pick), and shape-not-color type_names (weapons,
shields, heraldic patterns, packs, cargo — the SPA shows those as text chips via
its hexOf()==null fallback).

Run: python packages/avatar-media/tools/sample-swatches.py
"""

import json
import os
from pathlib import Path

import numpy as np
from PIL import Image

REPO = Path(__file__).resolve().parents[3]
ULPC = Path(os.environ.get("LPC_ASSETS_ROOT", REPO / "assets/universal-lpc-generator"))
DEFS = ULPC / "sheet_definitions"
SHEETS = ULPC / "spritesheets"
OUT = REPO / "packages/avatar-media/generated/lpc-swatches.json"

# First body type present wins — a recolor is body-type-invariant for a given hue,
# so sampling from whichever sheet exists avoids missing items with no `male` art.
BODY_PREF = ["male", "female", "muscular", "teen", "child", "pregnant"]
ALPHA_MIN = 250  # opaque only (LPC feathers edges with partial alpha)
LUM_FLOOR = 40  # drop the 1px dark outline + deep self-shadow

# type_names whose `variants` are morphology/pattern names, not colors — a swatch
# would be a lie. The SPA renders these as labeled text chips instead.
SHAPE_TYPES = {"weapon", "shield", "shield_pattern", "backpack", "cargo"}


def layer_prefix(defn: dict) -> str | None:
    """The first body-type disk prefix on any layer (all layers share a walk dir)."""
    for key, layer in defn.items():
        if not key.startswith("layer_") or not isinstance(layer, dict):
            continue
        for bt in BODY_PREF:
            if isinstance(layer.get(bt), str) and layer[bt]:
                return layer[bt]
        for k, v in layer.items():
            if k not in ("zPos", "custom_animation", "is_mask") and isinstance(v, str) and v:
                return v
    return None


def modal_hex(path: Path) -> str | None:
    """Modal opaque non-outline RGB across the whole walk atlas (numpy-vectorized)."""
    arr = np.asarray(Image.open(path).convert("RGBA"))  # legs/*.png are mode 'P'
    rgb = arr[:, :, :3].astype(np.uint16)
    a = arr[:, :, 3]
    lum = (rgb[:, :, 0] * 77 + rgb[:, :, 1] * 150 + rgb[:, :, 2] * 29) >> 8
    keep = (a >= ALPHA_MIN) & (lum >= LUM_FLOOR)
    px = rgb[keep].astype(np.uint32)  # widen before shifting: uint16<<16 overflows
    if px.size == 0:
        return None
    packed = (px[:, 0] << 16) | (px[:, 1] << 8) | px[:, 2]
    vals, counts = np.unique(packed, return_counts=True)
    v = int(vals[counts.argmax()])
    return f"#{v:06x}"


def variant_png(walk_dir: Path, variant: str) -> Path | None:
    """Resolve a variant name to its walk PNG (defs may use spaces; disk uses _)."""
    for name in (f"{variant}.png", f"{variant.replace(' ', '_')}.png"):
        p = walk_dir / name
        if p.exists():
            return p
    return None


def main() -> int:
    out: dict[str, dict[str, str]] = {}
    scanned = decoded = 0
    for f in sorted(DEFS.glob("*.json")):
        stem = f.stem
        d = json.loads(f.read_text())
        # `body` is match_body_color, but its variants ARE the skin-tint ramp and the
        # creator needs those hexes for the skin picker + skin-matched item cells;
        # every OTHER match_body_color def is slaved to skin and gets no swatches.
        if d.get("match_body_color") and stem != "body":
            continue
        variants = d.get("variants", [])
        if len(variants) < 2 or d.get("type_name") in SHAPE_TYPES:
            continue
        prefix = layer_prefix(d)
        if not prefix:
            continue
        walk_dir = SHEETS / prefix / "walk"
        if not walk_dir.is_dir():
            continue  # single walk.png => shape/one-off, no color tray
        swatches: dict[str, str] = {}
        for variant in variants:
            scanned += 1
            png = variant_png(walk_dir, variant)
            if png is None:
                continue
            hexv = modal_hex(png)
            decoded += 1
            if hexv:
                swatches[variant] = hexv
        if swatches:
            out[stem] = swatches
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, indent=0, sort_keys=True), encoding="utf-8")
    size_kb = OUT.stat().st_size / 1024
    total = sum(len(v) for v in out.values())
    print(
        f"wrote {OUT.relative_to(REPO)}: {len(out)} items, {total} swatches, "
        f"{size_kb:.0f} KB ({decoded}/{scanned} variant PNGs decoded)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
