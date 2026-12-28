#!/usr/bin/env python3
"""Auto-mark prop extents into markup/prop-extents/*.tmx (owner review loop).

Connected-component probe over each sheet's alpha channel (the same
methodology that produced LPCT_TREE_PREFABS, scaled up), plus a refinement
pass for grid-packed sheets where units touch: oversized components are
split by per-bin y-run clustering (separates zigzag door lattices and
stacked shelf rows) and then by uniform-pitch slicing (separates flush
same-row runs like the chest band). Results land as <object> rectangles on
the tmx `extents` layer with measured ground-contact rectangles on
`footprints`. The owner deletes/renames bad boxes in Tiled; the parser
(tools/parse-prop-markup.py) consumes whatever survives.

Idempotence contract: every object this tool writes carries type="auto".
Re-runs DELETE all type="auto" objects and re-emit; owner-drawn objects
(no type) are preserved and their regions excluded from new candidates.
After the owner starts cleanup, do NOT re-run — parse instead.

Optional semantic names: markup/prop-extents/names.json
  { "<sheet>": { "<AUTO_NAME>": "<SEMANTIC_NAME>", ... } }
Auto names are positional (CLASS_R<row>C<col> of the bbox top-left tile)
so they survive re-runs even when the candidate set shifts.
"""

import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

REPO = Path(__file__).resolve().parents[3]
MARKUP = REPO / "packages/wa-maps/markup/prop-extents"
PREVIEW = REPO / "packages/wa-maps/preview/markup"
ASSETS = REPO / "assets"

TILE = 32


def trect(x, y, w, h):
    """Tile rect -> pixel rect (x0, y0, x1, y1) exclusive."""
    return (x * TILE, y * TILE, (x + w) * TILE, (y + h) * TILE)


# class prefix by sheet row band (containers sheet is organized in
# horizontal sections; measured from preview/markup/containers-band*.png)
CONTAINER_BANDS = [
    (0, 8, "BARREL"),
    (8, 16, "CHEST"),
    (16, 23, "CRATE"),
    (23, 25, "BASKET"),
    (25, 32, "SACK"),
    (32, 43, "POT"),
    (43, 55, "BOTTLE"),
    (55, 59, "CHEST"),
    (59, 64, "VESSEL"),
]

TREE_BANDS = [
    (0, 7, "TREE_AUT"),
    (7, 16, "TREE_BARE"),
    (16, 21, "TREE_AUT"),
    (21, 32, "TREE_BIG"),
]

SHEETS = {
    "trees-dead": {
        "image": ASSETS / "lpc-trees/lpc-trees/trees-dead.png",
        "namer": "trees",
        "dilate": 1,  # neighbors interleave — keep the merge radius tight
        "min_area": 120,
        "refine": False,  # canopies aren't rectangles; splits would lie
        # already cataloged as LPCT_TREE_PREFABS — don't re-candidate
        "exclude": [
            trect(0, 7, 2, 4),  # SNAG_SPIRE
            trect(2, 7, 3, 4),  # DEAD_GNARLED
            trect(21, 12, 6, 4),  # DEAD_SPRAWL
            trect(22, 7, 4, 5),  # DEAD_TALL
            trect(4, 23, 4, 6),  # DEAD_LEANING
            trect(0, 11, 2, 5),  # SNAG_THIN
            trect(7, 12, 3, 3),  # BARE_SHRUB
            trect(15, 16, 6, 7),  # AUTUMN_OAK
            trect(8, 21, 9, 11),  # HERO_OAK
        ],
    },
    "doors": {
        "image": ASSETS / "lpc-windows-doors/doors.png",
        "namer": "prefix:DOOR",
        "dilate": 0,  # units interlock on half-tile offsets
        "min_area": 60,
        "refine": True,
        # stacked door rows share ~47% of a door width at their seam
        # (measured y=256/y=384); solid door interiors score 1.0
        "bridge_ratio": 0.5,
        "footprints": False,  # doors wall-mount as overlays
        "exclude": [],
    },
    "windows": {
        "image": ASSETS / "lpc-windows-doors/windows.png",
        "namer": "prefix:WINDOW",
        "dilate": 0,  # units interlock — dilation fuses whole blocks
        "min_area": 40,
        "refine": True,  # bottom stone-frame section packs flush
        "footprints": False,  # windows wall-mount as overlays
        "exclude": [],
    },
    "containers": {
        "image": ASSETS / "lpc-containers/container-v4_1/container.png",
        "namer": "containers",
        "dilate": 1,
        "min_area": 60,
        "refine": True,
        # already cataloged as LPCT_CONTAINER_PREFABS
        "exclude": [
            trect(0, 0, 1, 2),  # BARREL
            trect(1, 0, 1, 2),  # BARREL_PALE
            trect(5, 0, 1, 2),  # BARREL_OPEN
            trect(9, 0, 1, 3),  # KEG_TALL
        ],
    },
    # Desert scatter : shells, cacti, palms, dead trees,
    # animal skeletons/bones/skulls, dune formations — discrete objects on a
    # transparent field (well-spaced, so no refine/lattice split needed).
    "beach-desert": {
        "image": ASSETS / "lpc-beach-desert/lpc-beach-desert/beach-desert.png",
        "namer": "prefix:DESERT",  # positional; rename survivors via names.json
        "dilate": 2,  # merge multi-blob objects (palm fronds, bone segments)
        "min_area": 150,  # catch shells/bones, skip stray fragments
        "refine": False,  # naturally separated, not a packed grid
        "footprints": True,  # scatter sits on the ground (collision footprint)
        "exclude": [],
    },
    # Rocks: boulders, rock piles, standing stones, dolmens, pebble
    # scatter in gray/dark/brown bands. Grid-authored with only THIN gaps, so
    # dilate=0 respects them (dilation fused neighbours — the owner's merge
    # complaint); high min_area keeps the hero rocks and drops the shatter.
    "rocks": {
        "image": ASSETS / "lpc-rocks/rocks/rocks.png",
        "namer": "prefix:ROCK",
        "dilate": 0,
        "min_area": 1400,  # ~2x2+ tiles: piles/dolmens/boulders, skip pebbles
        "refine": False,
        # rocks register solid (parse `solid: True`): they collide the whole
        # silhouette, so the tree-style trunk footprint doesn't apply — skip it.
        "footprints": False,
        "exclude": [],
    },
    # Signposts / scarecrow / rail / clothesline — small settlement
    # markers on a tiny 4x4-tile sheet; dilate=1 fused the stacked signs, so
    # dilate=0 (respect the thin gaps) gives a clean split.
    "signposts": {
        "image": ASSETS / "lpc-signposts-graves/signpost-outsidestuff.png",
        "namer": "prefix:SIGN",
        "dilate": 0,
        "min_area": 80,  # small objects
        "refine": False,
        "footprints": True,
        "exclude": [],
    },
    # NB: lpc-house-interior-and-decorations was tried here and DEFERRED
    # (2026-07-06) — its furniture butts with zero transparent
    # dividers, so no alpha method can auto-split it; it needs hand-drawn
    # boxes or a gap-authored furniture sheet, not this pipeline.
}


def overlap_frac(a, b):
    """Fraction of rect a covered by rect b (rects: x0,y0,x1,y1)."""
    ix = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    area = (a[2] - a[0]) * (a[3] - a[1])
    return (ix * iy) / area if area else 0.0


def content_rect(mask, rect):
    """Trim rect (x0,y0,x1,y1) to the opaque content inside it."""
    x0, y0, x1, y1 = (int(v) for v in rect)
    sub = mask[y0:y1, x0:x1]
    ys, xs = np.nonzero(sub)
    if ys.size == 0:
        return None
    return (
        x0 + int(xs.min()),
        y0 + int(ys.min()),
        x0 + int(xs.max()) + 1,
        y0 + int(ys.max()) + 1,
    )


def find_components(mask, dilate, min_area):
    """Label sprites: dilated-mask components, stats on the true mask."""
    grown = ndimage.binary_dilation(mask, iterations=dilate) if dilate else mask
    labels, _ = ndimage.label(grown)
    comps = []
    for i, sl in enumerate(ndimage.find_objects(labels), start=1):
        if sl is None:
            continue
        region = mask[sl] & (labels[sl] == i)
        area = int(region.sum())
        if area < min_area:
            continue
        ys, xs = np.nonzero(region)
        y0, x0 = sl[0].start, sl[1].start
        rect = (
            x0 + int(xs.min()),
            y0 + int(ys.min()),
            x0 + int(xs.max()) + 1,
            y0 + int(ys.max()) + 1,
        )
        if rect[2] - rect[0] < 6 or rect[3] - rect[1] < 6:
            continue
        comps.append(rect)
    return comps


def y_run_units(mask, rect, bin_w=16, hole=3, min_iou=0.5):
    """Split a merged component into units by clustering per-bin y-runs.

    Interlocked lattices (doors) and stacked shelf rows put neighboring
    units at different y — their vertical runs don't align, so greedy
    IoU-matching across 16px column bins separates them even though the
    art touches.
    """
    x0, y0, x1, y1 = rect
    units, active = [], []
    for b in range(x0, x1, bin_w):
        col = mask[y0:y1, b : min(b + bin_w, x1)].any(axis=1)
        # vertical runs with small-hole tolerance
        runs, start, gap = [], None, 0
        for i, v in enumerate(col):
            if v:
                if start is None:
                    start = i
                gap = 0
            elif start is not None:
                gap += 1
                if gap > hole:
                    runs.append((start, i - gap + 1))
                    start, gap = None, 0
        if start is not None:
            runs.append((start, len(col)))
        matched_ids = set()
        for r0, r1 in runs:
            best, best_o = None, 0.0
            for a in active:
                if a["b1"] < b - bin_w or id(a) in matched_ids:
                    continue
                o = min(a["y1"], r1) - max(a["y0"], r0)
                u = max(a["y1"], r1) - min(a["y0"], r0)
                if u > 0 and o / u > best_o and o / u >= min_iou:
                    best, best_o = a, o / u
            if best is None:
                active.append({"x0": b, "b1": b, "y0": r0, "y1": r1})
            else:
                best["b1"] = b
                best["y0"] = min(best["y0"], r0)
                best["y1"] = max(best["y1"], r1)
                matched_ids.add(id(best))
    units = [(a["x0"], y0 + a["y0"], a["b1"] + bin_w, y0 + a["y1"]) for a in active]
    return [content_rect(mask, (max(x0, u[0]), u[1], min(x1, u[2]), u[3])) for u in units]


def pitch_split(mask, rect, axis):
    """Split a flush same-row run into equal-pitch slices (chest bands).

    Pitch is guessed from the cross dimension rounded to the tile grid —
    flush-packed sections use square-ish items on whole-tile pitches.
    """
    x0, y0, x1, y1 = rect
    w, h = x1 - x0, y1 - y0
    cross = h if axis == 0 else w
    pitch = min(2 * TILE, TILE * max(1, round(cross / TILE)))
    length = w if axis == 0 else h
    n = max(1, round(length / pitch))
    if n < 2 or length < pitch * 1.6:
        return [rect]
    out = []
    for i in range(n):
        lo = (length * i) // n
        hi = (length * (i + 1)) // n
        cell = (x0 + lo, y0, x0 + hi, y1) if axis == 0 else (x0, y0 + lo, x1, y0 + hi)
        r = content_rect(mask, cell)
        if r:
            out.append(r)
    return out


def sub_components(mask, rect):
    """Exact-connectivity components inside rect (post-cut re-label)."""
    x0, y0, x1, y1 = rect
    labels, n = ndimage.label(mask[y0:y1, x0:x1])
    if n <= 1:
        return [rect]
    return [
        (x0 + sl[1].start, y0 + sl[0].start, x0 + sl[1].stop, y0 + sl[0].stop)
        for sl in ndimage.find_objects(labels)
        if sl is not None
    ]


def bridge_cut(mask, rect, max_ratio=0.3, min_piece=12):
    """Best seam cut: a line few columns/rows of art actually cross.

    Sheets place units on offset lattices that overlap only a sliver at
    the boundary (measured: stacked doors share 8 of 56 columns at their
    seam). Bridging = pixels opaque on BOTH sides of a candidate line,
    relative to the thinner side's occupancy; contiguous sprites score
    ~1.0 there, packing seams score low. Returns two pieces or None.
    """
    x0, y0, x1, y1 = rect
    sub = mask[y0:y1, x0:x1]
    best = None  # (ratio, axis, offset)
    for axis in (0, 1):  # 0: horizontal cut (row seam), 1: vertical cut
        occ = sub.sum(axis=1 - axis)
        prof = sub if axis == 0 else sub.T
        for i in range(min_piece, len(occ) - min_piece):
            if not (occ[i - 1] and occ[i]):
                continue  # a true gap — sub_components handles those
            bridge = int((prof[i - 1] & prof[i]).sum())
            ratio = bridge / min(occ[i - 1], occ[i])
            if ratio < max_ratio and (best is None or ratio < best[0]):
                best = (ratio, axis, i)
    if best is None:
        return None
    _, axis, i = best
    if axis == 0:
        return [(x0, y0, x1, y0 + i), (x0, y0 + i, x1, y1)]
    return [(x0, y0, x0 + i, y1), (x0 + i, y0, x1, y1)]


def grid_fit_split(mask, rect, unit):
    """Slice on a known unit lattice, self-aligned to the art.

    For sheets with a uniform authoring unit (doors: 32x48 art on offset
    lattices) try every grid offset and keep the one whose cut lines cross
    the least art (mean bridging per interior line). Lines that land on
    packing seams cost ~a sliver; lines through sprite bodies cost their
    full occupancy — the true lattice wins by an order of magnitude.
    """
    uw, uh = unit
    x0, y0, x1, y1 = rect
    if x1 - x0 <= uw + 8 and y1 - y0 <= uh + 8:
        return [rect]
    sub = mask[y0:y1, x0:x1]
    H, W = sub.shape

    def line_costs(pitch, length, prof):
        # prof[i] = bridging across the seam between i-1 and i
        return [
            (
                off,
                [int((prof[i - 1] & prof[i]).sum()) for i in range(off or pitch, length, pitch)],
            )
            for off in range(pitch)
        ]

    best = None  # (mean_bridge, ox, oy)
    vcosts = line_costs(uw, W, sub.T) if W > uw + 8 else [(0, [])]
    hcosts = line_costs(uh, H, sub) if H > uh + 8 else [(0, [])]
    for ox, vc in vcosts:
        for oy, hc in hcosts:
            lines = vc + hc
            if not lines:
                continue
            score = sum(lines) / len(lines)
            if best is None or score < best[0]:
                best = (score, ox, oy)
    if best is None:
        return [rect]
    _, ox, oy = best
    xs = [x0] + [x0 + x for x in range(ox or uw, W, uw)] + [x1]
    ys = [y0] + [y0 + y for y in range(oy or uh, H, uh)] + [y1]
    out = []
    for gy0, gy1 in zip(ys, ys[1:]):
        for gx0, gx1 in zip(xs, xs[1:]):
            r = content_rect(mask, (gx0, gy0, gx1, gy1))
            if r:
                out.append(r)
    return out


def refine(mask, rect, min_area, grid=None, bridge_ratio=0.3, depth=0, min_stage=0):
    """Segmentation cascade for merged components, cheapest cut first:
    exact sub-components -> bridge cut -> y-run units -> lattice fallback
    (grid-fit when the sheet has a known unit, else pitch guess).

    sub_components returns per-label bboxes that can overlap; a piece
    whose bbox equals the parent makes no progress, so recursion re-enters
    at the NEXT stage for it (min_stage) instead of looping to depth-out.
    """
    rect = content_rect(mask, rect)
    if rect is None:
        return []
    w, h = rect[2] - rect[0], rect[3] - rect[1]
    if (w <= 72 and h <= 72 and not grid) or depth > 8:
        return [rect]
    if grid and w <= grid[0] + 8 and h <= grid[1] + 8:
        return [rect]

    def recurse(pieces, stage):
        return [
            r
            for p in pieces
            for r in refine(
                mask,
                p,
                min_area,
                grid,
                bridge_ratio,
                depth + 1,
                stage + 1 if p == rect else 0,
            )
        ]

    if min_stage <= 0:
        subs = sub_components(mask, rect)
        if len(subs) > 1:
            return recurse(subs, 0)
    if min_stage <= 1:
        cut = bridge_cut(mask, rect, max_ratio=bridge_ratio)
        if cut:
            return recurse(cut, 1)
    if min_stage <= 2:
        units = [u for u in y_run_units(mask, rect) if u is not None]
        if len(units) > 1:
            return recurse(units, 2)
    if min_stage <= 3:
        if grid:
            pieces = grid_fit_split(mask, rect, grid)
        else:
            pieces = [
                r2 for r in pitch_split(mask, rect, axis=0) for r2 in pitch_split(mask, r, axis=1)
            ]
        if len(pieces) > 1:
            return recurse(pieces, 3)
    return [rect]


def measure_footprint(mask, rect):
    """Ground-contact span from the bottom band's column coverage."""
    bx0, by0, bx1, by1 = rect
    h = by1 - by0
    if h < 48:  # short props: bottom-row-full-width default is fine
        return None
    band_h = min(24, max(8, h // 4))
    band = mask[by1 - band_h : by1, bx0:bx1]
    cover = band.sum(axis=0)
    good = np.nonzero(cover >= band_h * 0.3)[0]
    if good.size == 0:
        return None
    fx0, fx1 = bx0 + int(good.min()), bx0 + int(good.max()) + 1
    if (fx1 - fx0) >= 0.8 * (bx1 - bx0):
        return None  # footprint ~ full width, default suffices
    return (fx0, by1 - band_h, fx1, by1)


# ── naming ──


def band_prefix(bands, row, default):
    for lo, hi, prefix in bands:
        if lo <= row < hi:
            return prefix
    return default


def make_namer(cfg, rgba):
    kind = cfg["namer"]

    def pos(rect):
        return f"R{rect[1] // TILE:02d}C{rect[0] // TILE:02d}"

    if kind.startswith("prefix:"):
        prefix = kind.split(":", 1)[1]
        return lambda rect: f"{prefix}_{pos(rect)}"
    if kind == "containers":
        return lambda rect: (f"{band_prefix(CONTAINER_BANDS, rect[1] // TILE, 'CONT')}_{pos(rect)}")
    if kind == "trees":
        return lambda rect: (f"{band_prefix(TREE_BANDS, rect[1] // TILE, 'TREE')}_{pos(rect)}")
    raise ValueError(kind)


# ── tmx + overlay emission ──


def load_names():
    p = MARKUP / "names.json"
    return json.loads(p.read_text()) if p.exists() else {}


def mark_sheet(sheet, cfg, names):
    tmx_path = MARKUP / f"{sheet}.tmx"
    tree = ET.parse(tmx_path)
    root = tree.getroot()
    groups = {g.get("name"): g for g in root.findall("objectgroup")}
    extents, footprints = groups["extents"], groups["footprints"]

    # sweep previous auto objects; collect owner rects as exclusions
    owner_rects = []
    for g in (extents, footprints):
        for o in list(g.findall("object")):
            if o.get("type") == "auto":
                g.remove(o)
        if g is extents:
            for o in g.findall("object"):
                x, y = float(o.get("x")), float(o.get("y"))
                w, h = float(o.get("width")), float(o.get("height"))
                owner_rects.append((x, y, x + w, y + h))

    img = Image.open(cfg["image"]).convert("RGBA")
    rgba = np.asarray(img)
    mask = rgba[:, :, 3] > 0
    comps = find_components(mask, cfg["dilate"], cfg["min_area"])
    if cfg["refine"]:
        comps = [
            r
            for c in comps
            for r in refine(mask, c, cfg["min_area"], cfg.get("grid"), cfg.get("bridge_ratio", 0.3))
            if r[2] - r[0] >= 6
            and r[3] - r[1] >= 6
            and int(mask[r[1] : r[3], r[0] : r[2]].sum()) >= cfg["min_area"]
        ]
    exclude = list(cfg["exclude"]) + owner_rects
    namer = make_namer(cfg, rgba)

    next_id = (
        max(
            [int(o.get("id")) for g in (extents, footprints) for o in g.findall("object")],
            default=0,
        )
        + 1
    )
    rename = names.get(sheet, {})
    kept, used = [], set()
    for rect in sorted(comps, key=lambda r: (r[1], r[0])):
        if any(overlap_frac(rect, ex) > 0.4 for ex in exclude):
            continue
        name = namer(rect)
        if name in used:  # same top-left tile twice: disambiguate
            n = 2
            while f"{name}_{n}" in used:
                n += 1
            name = f"{name}_{n}"
        used.add(name)
        name = rename.get(name, name)
        ET.SubElement(
            extents,
            "object",
            {
                "id": str(next_id),
                "name": name,
                "type": "auto",
                "x": str(rect[0]),
                "y": str(rect[1]),
                "width": str(rect[2] - rect[0]),
                "height": str(rect[3] - rect[1]),
            },
        )
        next_id += 1
        fp = measure_footprint(mask, rect) if cfg.get("footprints", True) else None
        if fp:
            ET.SubElement(
                footprints,
                "object",
                {
                    "id": str(next_id),
                    "name": name,
                    "type": "auto",
                    "x": str(fp[0]),
                    "y": str(fp[1]),
                    "width": str(fp[2] - fp[0]),
                    "height": str(fp[3] - fp[1]),
                },
            )
            next_id += 1
        kept.append((name, rect, fp))

    root.set("nextobjectid", str(next_id))
    ET.indent(tree, space=" ")
    tree.write(tmx_path, encoding="UTF-8", xml_declaration=True)
    render_overlay(sheet, img, kept, owner_rects)
    return kept


def render_overlay(sheet, img, kept, owner_rects):
    """Review PNG: sheet at 2x with candidate boxes + names burned in."""
    S = 2
    base = img.resize((img.width * S, img.height * S), Image.NEAREST)
    board = Image.new("RGBA", base.size, (34, 32, 40, 255))
    board.alpha_composite(base)
    draw = ImageDraw.Draw(board)
    for name, r, fp in kept:
        draw.rectangle(
            [r[0] * S, r[1] * S, r[2] * S - 1, r[3] * S - 1],
            outline=(80, 250, 123, 255),
        )
        if fp:
            draw.rectangle(
                [fp[0] * S, fp[1] * S, fp[2] * S - 1, fp[3] * S - 1],
                outline=(255, 160, 40, 255),
            )
        tx, ty = r[0] * S + 2, max(0, r[1] * S - 11)
        draw.rectangle([tx - 1, ty - 1, tx + len(name) * 6 + 1, ty + 10], fill=(0, 0, 0, 180))
        draw.text((tx, ty), name, fill=(80, 250, 123, 255))
    for r in owner_rects:
        draw.rectangle(
            [r[0] * S, r[1] * S, r[2] * S - 1, r[3] * S - 1],
            outline=(120, 180, 255, 255),
            width=2,
        )
    PREVIEW.mkdir(parents=True, exist_ok=True)
    out = PREVIEW / f"{sheet}-marked.png"
    board.convert("RGB").save(out)
    # tall sheets: band crops so the overlay is reviewable at full detail
    if board.height > 2100:
        for i in range((board.height + 1023) // 1024):
            board.crop((0, i * 1024, board.width, min((i + 1) * 1024, board.height))).convert(
                "RGB"
            ).save(PREVIEW / f"{sheet}-band{i}.png")
    return out


def existing_extent_count(sheet):
    """How many extent objects a sheet's .tmx already holds (0 if fresh)."""
    path = MARKUP / f"{sheet}.tmx"
    if not path.exists():
        return 0
    try:
        root = ET.parse(path).getroot()
    except Exception:
        return 0
    g = {o.get("name"): o for o in root.findall("objectgroup")}
    ext = g.get("extents")
    return len(ext.findall("object")) if ext is not None else 0


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    force = "--force" in sys.argv[1:]
    # SAFETY: never bulk-mark by default. Re-marking a sheet DELETES its
    # type="auto" objects and re-emits — which WIPES owner curation (kept-but-
    # not-redrawn auto boxes). Require explicit sheet names, and refuse to
    # re-mark an already-populated sheet without --force. (Learned the hard
    # way 2026-07-06: a no-arg run clobbered every curated sheet.)
    if not args:
        print(
            "refusing to mark: name the sheet(s) explicitly "
            f"(one of: {', '.join(SHEETS)}). A bare run would re-mark ALL "
            "sheets and wipe curation. Use --force to re-mark a populated one."
        )
        return
    names = load_names()
    for sheet in args:
        if sheet not in SHEETS:
            print(f"SKIP {sheet}: not in SHEETS")
            continue
        have = existing_extent_count(sheet)
        if have > 0 and not force:
            print(
                f"SKIP {sheet}: {sheet}.tmx already has {have} extents "
                "(curated?). Re-marking WIPES type=auto boxes — pass --force "
                "if you really mean to re-seed it."
            )
            continue
        kept = mark_sheet(sheet, SHEETS[sheet], names)
        n_fp = sum(1 for _, _, fp in kept if fp)
        print(
            f"{sheet}: {len(kept)} extents ({n_fp} with measured "
            f"footprints) -> {sheet}.tmx + preview/markup/{sheet}-marked.png"
        )


if __name__ == "__main__":
    main()
