#!/usr/bin/env python3
"""Cut the finishing pieces of a brick building from [LPC] Victorian Buildings.

    build_building_fronts.py [folder with victorian-*.png]

The pack's artist stands dormers, door frames and chimneys anywhere on a wall or roof. A map can only
place whole tiles, so each piece is set here where it belongs inside its tiles: a window a little
above the floor below it, a door on its step, a chimney's foot on the ridge. Colors stay the pack's
own; the map build retones the sheet with the same range as the walls (packs/brick-fronts.ts).

Writes assets/lpc-building-fronts/building-fronts.png and packs/brick-fronts.generated.ts. The same
input always gives the same files. Boxes below are in tiles on the named sheet.
"""

import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

REPO = Path(__file__).resolve().parents[3]
SRC = REPO / "assets/lpc-victorian-buildings/lpc-victorian-buildings"
OUT = REPO / "assets/lpc-building-fronts/building-fronts.png"
OUT_TS = REPO / "packages/wa-maps/packs/brick-fronts.generated.ts"
T = 32
COLUMNS = 24
# Pixels a door stands above the ground, on its step; packs/cabin-fronts.ts lifts the others too.
STEP = 12
# Pixels between a window's sill and the floor under it.
SILL = 26

INK = (38, 34, 55, 255)
GLASS_LIT = ((246, 192, 104), (214, 150, 74))

# name: (box of the window). A lit twin is made of each.
WINDOWS = {
    "WINDOW_SASH_PALE": (18, 85.5, 19, 87.4),
    "WINDOW_SASH_DARK": (18, 89.5, 19, 91.4),
    "WINDOW_SASH_NAVY": (6, 89.5, 7, 91.4),
    "WINDOW_ARCHED_NAVY": (9, 89.5, 10, 91),
}
DOORS = {
    "DOOR_TOWN_WHITE": (4.4, 31.4, 5.6, 33),
    "DOOR_TOWN_GLAZED": (10.4, 31.4, 11.6, 33),
    "DOOR_TOWN_ORANGE": (8.4, 35, 9.6, 36.6),
    "DOOR_TOWN_BLUE": (6.4, 41, 7.6, 42.6),
    "DOOR_TOWN_TEAL": (12.4, 43.4, 13.6, 45),
}
FRAMES = {
    "FRAME_PALE": (18.6, 2.2, 20.4, 4.1),
    "FRAME_DARK": (18.6, 10.2, 20.4, 12.1),
    "FRAME_PEDIMENT": (0.5, 5.4, 2.5, 7.5),
}
# The narrow window that fits beside a door on a five-tile shop.
SHOP_PANES = {"PANE_PALE": (15, 86.6, 16, 88.2), "PANE_DARK": (15, 94.7, 16, 96.2)}
# Where a window's picture starts in its first tile, rounded down; packs/brick-fronts.ts says which.
HEADS = (0, 5, 20, 24, 28, 30)
# Dormer colorway: column of the dormer (every third tile), its window, how far it is dulled.
DORMERS = {
    "PALE": (0, (30.4, 88.6, 31.5, 90), 0.72),
    "RED": (3, (30.4, 91.6, 31.5, 93), 1),
    "TEAL": (4, (30.4, 91.6, 31.5, 93), 1),
}
# Tenement sheet column of each chimney (rows 68 to 70).
CHIMNEYS = {"RED": 14, "DARK": 6, "SOOT": 12}


class Sheets:
    def __init__(self, folder: Path):
        def sheet(name: str) -> Image.Image:
            return Image.open(folder / f"victorian-{name}.png").convert("RGBA")

        self.walls = sheet("tenement")
        self.fittings = sheet("windows-doors")
        self.extras = sheet("accessories")


def cut(sheet: Image.Image, box: tuple[float, ...]) -> Image.Image:
    piece = sheet.crop(tuple(int(v * T) for v in box))
    return piece.crop(piece.getbbox())


def cell(w: int, h: int) -> Image.Image:
    return Image.new("RGBA", (w * T, h * T))


def stand(piece: Image.Image, w: int, h: int, bottom: int = 0) -> Image.Image:
    """The piece in the middle of w by h tiles, `bottom` pixels above their foot."""
    out = cell(w, h)
    at = ((out.width - piece.width) // 2, out.height - bottom - piece.height)
    if min(at) < 0:
        raise ValueError(f"a {piece.size} piece does not fit {w}x{h} tiles")
    out.alpha_composite(piece, at)
    return out


def dull(piece: Image.Image, factor: float, rows: int | None = None) -> Image.Image:
    """Soot on the pale stone of the top `rows` (all of them by default)."""
    a = np.array(piece)
    pale = (a[..., :3].min(2) > 120) & (a[..., 3] > 0)
    if rows is not None:
        pale[rows:] = False
    a[pale, :3] = (a[pale, :3] * [factor, factor * 0.97, factor * 0.93]).astype(np.uint8)
    return Image.fromarray(a)


def lit(window: Image.Image) -> Image.Image:
    a = np.array(window)
    glass = (a[..., :3].max(2) < 26) & (a[..., 3] > 0)
    rows = np.nonzero(glass)[0]
    a[glass, :3] = np.where((rows < a.shape[0] / 2)[:, None], *GLASS_LIT)
    return Image.fromarray(a)


def step(extras: Image.Image) -> Image.Image:
    stone = cut(extras, (9.4, 6.95, 10.6, 7.8))
    return stone.crop((0, 0, stone.width, STEP))


def footing(extras: Image.Image, column: int, edge: str | None) -> Image.Image:
    out = cell(1, 1)
    strip = extras.crop((10 * T, 6 * T, 13 * T, 6 * T + 16))
    # The strip is outlined at both ends; along a wall it runs on.
    strip.paste(strip.crop((2, 0, 4, 16)), (0, 0))
    strip.paste(strip.crop((3 * T - 4, 0, 3 * T - 2, 16)), (3 * T - 2, 0))
    out.alpha_composite(strip.crop((column * T, 0, (column + 1) * T, 16)), (0, 16))
    if edge:
        x = 0 if edge == "left" else T - 1
        draw = ImageDraw.Draw(out)
        draw.line([(x, 16), (x, T - 1)], fill=INK)
    return out


def chimney(walls: Image.Image, column: int, foot: int) -> Image.Image:
    """Two tiles wide, for the short shade it throws on the roof to its right."""
    stack = dull(cut(walls, (column, 68, column + 1, 71)), 0.62, rows=14)
    out = cell(2, 3 if foot == 0 else 4)
    draw = ImageDraw.Draw(out)
    left = (T - stack.width) // 2
    ground = out.height - 1 if foot == 0 else 3 * T + foot
    right = left + stack.width - 2
    shade = [(right, ground - 34), (right + 12, ground - 24), (right + 12, ground - 4), (right, ground)]
    draw.polygon(shade, fill=(16, 12, 24, 110))
    out.alpha_composite(stack, (left, ground - stack.height))
    # Lead where the stack meets the slates.
    draw.rectangle([left + 1, ground - 4, right, ground], fill=(74, 72, 88, 255))
    draw.line([(left + 1, ground - 4), (right, ground - 4)], fill=(120, 118, 128, 255))
    draw.line([(left + 1, ground), (right, ground)], fill=(30, 26, 42, 255))
    return out


def dormer(sheets: Sheets, style: str, big: bool) -> Image.Image:
    column, window, factor = DORMERS[style]
    top, foot = (46, 49) if big else (43.2, 46)
    front = cut(sheets.extras, (column * 3, top, column * 3 + 2, foot))
    if factor < 1:
        front = dull(front, factor)
    glass = cut(sheets.fittings, window)
    # The front's own shade is on its right, so its middle is a little left of the picture's.
    front.alpha_composite(glass, ((front.width - 5 - glass.width) // 2, front.height - glass.height - 4))
    return front


def dormer_row(front: Image.Image) -> Image.Image:
    """Tiles for dormers two tiles apart: left end, middle, the tile two share, right end."""
    single = stand(front, 3, 3, bottom=3)
    out = cell(4, 3)
    left, middle, right = (single.crop((i * T, 0, (i + 1) * T, 3 * T)) for i in range(3))
    for i, piece in enumerate((left, middle, right)):
        out.alpha_composite(piece, ((0, 1, 3)[i] * T, 0))
    out.alpha_composite(right, (2 * T, 0))
    out.alpha_composite(left, (2 * T, 0))
    return out


def band() -> Image.Image:
    """The pale line between two floors, where the sheet has no tile for it."""
    out = cell(1, 1)
    draw = ImageDraw.Draw(out)
    for y, color in enumerate([INK, (226, 214, 190, 255), (178, 158, 142, 255), INK]):
        draw.line([(0, y), (T - 1, y)], fill=color)
    return out


def over_window(sheets: Sheets, w: int, top: int) -> Image.Image:
    """A stone head for a window whose picture starts `top` pixels down its first tile. It reaches
    two pixels behind the frame, so nearby heights can share one."""
    head = cut(sheets.fittings, (18, 85.5, 19, 85.82))
    out = cell(w, 1)
    y = (top or T) + 2 - head.height
    return widen(head, w, out, y)


def widen(piece: Image.Image, w: int, out: Image.Image, y: int) -> Image.Image:
    """The piece in its tile, or stretched over more by repeating its middle."""
    left, half = (T - piece.width) // 2, piece.width // 2
    middle = piece.crop((half - 4, 0, half + 4, piece.height))
    for x in range(half, out.width - half, 8):
        out.paste(middle, (x, y))
    out.paste(piece.crop((0, 0, half, piece.height)), (left, y))
    out.paste(piece.crop((half, 0, piece.width, piece.height)), (left + (w - 1) * T + half, y))
    return out


def pieces(sheets: Sheets) -> dict[str, Image.Image]:
    out: dict[str, Image.Image] = {}
    for name, box in WINDOWS.items():
        window = cut(sheets.fittings, box)
        out[name] = stand(window, 1, 3, SILL)
        out[f"{name}_LIT"] = stand(lit(window), 1, 3, SILL)
    for name, box in DOORS.items():
        out[name] = stand(cut(sheets.fittings, box), 1, 2, STEP)
    out["STEP"] = stand(step(sheets.extras), 1, 1)
    for name, box in FRAMES.items():
        out[name] = stand(cut(sheets.fittings, box), 3, 3, STEP)
    for name, box in SHOP_PANES.items():
        out[name] = stand(cut(sheets.fittings, box), 1, 3, 28)
    for i in range(3):
        out[f"FOOT_{i}"] = footing(sheets.extras, i, None)
    out["FOOT_LEFT"] = footing(sheets.extras, 0, "left")
    out["FOOT_RIGHT"] = footing(sheets.extras, 2, "right")
    sill = cut(sheets.fittings, (18, 87.1, 19, 87.4))
    for w in (1, 2):
        out[f"SILL_{w}"] = widen(sill, w, cell(w, 1), 0)
        for top in HEADS:
            out[f"HEAD_{w}_{top}"] = over_window(sheets, w, top)
    out["BAND"] = band()
    for name, column in CHIMNEYS.items():
        out[f"CHIMNEY_{name}"] = chimney(sheets.walls, column, 0)
        out[f"CHIMNEY_{name}_PEAK"] = chimney(sheets.walls, column, 12)
    for style in DORMERS:
        for size, big in (("BIG", True), ("SMALL", False)):
            front = dormer(sheets, style, big)
            out[f"DORMERS_{size}_{style}"] = dormer_row(front)
            out[f"DORMER_{size}_{style}"] = stand(front, 2, 3, bottom=3)
    return out


def pack(images: dict[str, Image.Image]) -> tuple[Image.Image, dict[str, tuple[int, int, int, int]]]:
    """Shelves of equal height, tallest first."""
    places: dict[str, tuple[int, int, int, int]] = {}
    x = y = shelf = 0
    for name, image in sorted(images.items(), key=lambda kv: (-kv[1].height, kv[0])):
        w, h = image.width // T, image.height // T
        if h != shelf or x + w > COLUMNS:
            x, y, shelf = 0, y + shelf, h
        places[name] = (x, y, w, h)
        x += w
    sheet = cell(COLUMNS, y + shelf)
    for name, (cx, cy, _, _) in places.items():
        sheet.alpha_composite(images[name], (cx * T, cy * T))
    return sheet, places


def main() -> None:
    sheets = Sheets(Path(sys.argv[1]) if len(sys.argv) > 1 else SRC)
    sheet, places = pack(pieces(sheets))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(OUT)
    rows = "\n".join(
        f"  {name}: {{ x: {x}, y: {y}, w: {w}, h: {h} }}," for name, (x, y, w, h) in sorted(places.items())
    )
    OUT_TS.write_text(
        "// Generated by tools/build_building_fronts.py. Do not edit.\n"
        f"export const FRONT_SHEET = {{ columns: {COLUMNS}, rows: {sheet.height // T} }} as const;\n"
        "export const FRONT_PIECES = {\n" + rows + "\n} as const satisfies Record<\n"
        "  string,\n  { x: number; y: number; w: number; h: number }\n>;\n"
    )
    print(f"{OUT.relative_to(REPO)}: {len(places)} pieces, {sheet.width}x{sheet.height}")


if __name__ == "__main__":
    main()
