#!/usr/bin/env python3
"""AI image -> shippable pixel-art source sprite (custom-asset pipeline).

Bridges a Magica (Nano Banana / FLUX) generation into a clean transparent sprite
at our authoring tile grid, so it can drop into a pack + prefab like any hand
art. Stages:

  1. GRID-SNAP   — shell out to the vendored pixeldetector.py, which detects the
     AI output's true pixel scale (pixel-difference peaks) and kCentroid-
     downscales to it. This is the step that turns a 1024px painterly render into
     honest pixels.
  2. ALPHA/KEY   — preserve provider-supplied transparency when present;
     otherwise color-key the flat background (default near-white) to alpha.
     pixeldetector works in RGB, so only its detected output dimensions are
     reused for transparent RGBA inputs.
  2b. DESPILL    — kill the key-colour fringe on kept edge pixels. Thin
     protrusions (rebar, chains) keep a halo of the background hue that a single
     tolerance can't separate from neutral art; a chroma-key despill drops the
     strongly-spilled pixels and neutralises the rest. No-op for a grey/white bg.
  3. CROP        — tight bounding box around the opaque subject.
  4. TILE-GRID   — nearest-neighbor resize so the sprite is an integer number of
     AUTHOR_TILE_PX (32) tiles, ready for the pack. --tiles-w pins the width in
     tiles; otherwise the nearest whole-tile count to the native size is used.

Palette snap to the master palette and extrusion happen later, at build time
(retoneToPalette on a retone-flagged pack + downscaleAtlas/extrudeAtlas).

Usage: pixel-snap.py -i gen.png -o assets/pack/sprite.png [--tiles-w N]
                     [--bg RRGGBB] [--tol N] [--tile 32]
"""

import argparse
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("-i", "--input", required=True)
    ap.add_argument("-o", "--output", required=True)
    ap.add_argument("--tile", type=int, default=32, help="authoring tile px")
    ap.add_argument("--tiles-w", type=int, default=0, help="target width in tiles (0=auto)")
    ap.add_argument("--bg", default="ffffff", help="background hex to key to alpha")
    ap.add_argument("--tol", type=int, default=18, help="bg color match tolerance")
    ap.add_argument(
        "--despill",
        type=int,
        default=40,
        help="chroma despill strength: kept pixels leaning >this toward the bg "
        "hue are dropped, milder ones neutralised (0 disables). No-op for grey bg.",
    )
    ap.add_argument(
        "--bleed",
        type=int,
        default=-1,
        help="alpha-dilate: flood subject colour through the transparent zone so "
        "the build's straight-RGBA downscale can't halo edges. -1 = full flood "
        "(default), 0 = off, N = cap at N passes.",
    )
    args = ap.parse_args()

    snapped = HERE / "_snap_tmp.png"
    subprocess.run(
        [
            sys.executable,
            str(HERE / "pixeldetector.py"),
            "-i",
            args.input,
            "-o",
            str(snapped),
        ],
        check=True,
    )
    detected = Image.open(snapped).convert("RGB")
    snapped.unlink(missing_ok=True)

    source = Image.open(args.input).convert("RGBA")
    source_alpha = source.getchannel("A")
    has_transparency = source_alpha.getextrema()[0] < 255
    if has_transparency:
        snapped_rgba = source.resize(detected.size, Image.Resampling.NEAREST)
        rgb = np.asarray(snapped_rgba.convert("RGB")).astype(int)
        alpha = np.asarray(snapped_rgba.getchannel("A"), dtype=np.uint8)
    else:
        rgb = np.asarray(detected).astype(int)

        # KEY: pixels within tolerance of the bg color -> transparent
        bg = np.array([int(args.bg[i : i + 2], 16) for i in (0, 2, 4)])
        dist = np.abs(rgb - bg).max(axis=2)
        alpha = np.where(dist <= args.tol, 0, 255).astype(np.uint8)

    # DESPILL: on a saturated key (e.g. magenta ff00ff), the channels the key
    # maxes out are its "spill" channels; a kept pixel that leans toward the key
    # hue (its spill channels sit above the off-key channel) is a fringe pixel a
    # flat tolerance can't catch without also eating neutral art. Measure the
    # lean = min(spill channels) - max(off-key channels): rust (low B) and grey
    # (equal channels) score ~0 and are untouched; magenta fringe scores high.
    bg = np.array([int(args.bg[i : i + 2], 16) for i in (0, 2, 4)])
    hi = np.where(bg >= 200)[0]  # channels the key sets high
    lo = np.where(bg <= 55)[0]  # channels the key sets low
    if not has_transparency and args.despill > 0 and len(hi) and len(lo):
        opaque = alpha > 0
        lean = rgb[..., hi].min(axis=2) - rgb[..., lo].max(axis=2)
        strong = opaque & (lean > args.despill)
        alpha[strong] = 0  # really background — drop it
        mild = opaque & (lean > args.despill // 3) & ~strong
        neutral = rgb[..., lo].max(axis=2)
        for ch in hi:  # pull the fringe's spill channels down to neutral
            rgb[..., ch] = np.where(mild, np.minimum(rgb[..., ch], neutral), rgb[..., ch])

    # BLEED (alpha dilate): transparent pixels keep the key RGB under alpha 0,
    # and both retone (which skips alpha 0) and the build's downscaleAtlas (a
    # *straight* RGBA box-average) then pull that key colour back into thin edges
    # (rebar, chains) as a halo on the 2x downscale. Flood the subject's colours
    # across the WHOLE transparent field so no key RGB survives anywhere to be
    # averaged in. Alpha is untouched; only the dead RGB under it changes. `bleed`
    # caps the passes; a flood runs to completion (default) so nothing is missed.
    if args.bleed != 0:
        rgbf = rgb.astype(float)
        known = alpha > 0
        cap = args.bleed if args.bleed > 0 else max(rgb.shape[:2])
        for _ in range(cap):
            if known.all():
                break
            acc = np.zeros_like(rgbf)
            cnt = np.zeros(known.shape, dtype=float)
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                nb_rgb = np.roll(rgbf, (dy, dx), axis=(0, 1))
                nb_known = np.roll(known, (dy, dx), axis=(0, 1))
                take = nb_known & ~known
                acc[take] += nb_rgb[take]
                cnt[take] += 1
            newly = cnt > 0
            rgbf[newly] = acc[newly] / cnt[newly, None]
            known = known | newly
        rgb = np.rint(rgbf).astype(int)

    rgba = np.dstack([rgb.astype(np.uint8), alpha])

    # CROP to the opaque bounding box
    ys, xs = np.where(alpha > 0)
    if len(xs) == 0:
        raise SystemExit("nothing left after keying — adjust --bg/--tol")
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    sprite = Image.fromarray(rgba[y0:y1, x0:x1], "RGBA")

    # TILE-GRID: nearest resize to an integer number of tiles
    t = args.tile
    tw = args.tiles_w or max(1, round(sprite.width / t))
    th = max(1, round(sprite.height * (tw * t) / sprite.width / t))
    out = sprite.resize((tw * t, th * t), Image.NEAREST)

    Path(args.output).parent.mkdir(parents=True, exist_ok=True)
    out.save(args.output)
    print(
        f"snapped->keyed->cropped {sprite.width}x{sprite.height} -> "
        f"{tw}x{th} tiles ({out.width}x{out.height}px) -> {args.output}"
    )


if __name__ == "__main__":
    main()
