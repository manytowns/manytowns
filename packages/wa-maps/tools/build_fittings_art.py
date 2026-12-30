#!/usr/bin/env python3
"""Draw what hangs on walls and stands on flat roofs: awnings, sign boards, pipes, vents, tanks.

    build_fittings_art.py [PREVIEW.png]

Writes assets/building-fittings/building-fittings.png and packs/fittings-art.generated.ts, which says where each
piece is. Nothing in it is taken from another picture. The same script always gives the same files.
Those that stretch (src/stretch.ts) have a middle that repeats tile by tile.
"""

import sys
from pathlib import Path

from PIL import Image

from build_city_art import METAL, STEEL, graded
from drawn_art_kit import Sprite, contact_sheet, ramp

REPO = Path(__file__).resolve().parents[3]
OUT_PNG = REPO / "assets/building-fittings/building-fittings.png"
OUT_TS = REPO / "packages/wa-maps/packs/fittings-art.generated.ts"
T = 32
COLUMNS = 16

DARK = ramp("1b192b", "29253a", "343043", "4b4b60")
CLOTHS = {
    "RED": ramp("591515", "6a1d16", "99423c", "cd543d"),
    "GREEN": ramp("19332d", "25562e", "3b7330", "5f874d"),
    "BLUE": ramp("172038", "253a5e", "3c5e8b", "4f8fba"),
    "MUSTARD": ramp("61482c", "836332", "af8a35", "d19428"),
    "WINE": ramp("2a1722", "5e2043", "792a53", "aa3a6a"),
    "SLATE": ramp("1b192b", "343043", "595e70", "818e97"),
}
CREAM = ramp("8b7949", "ad988e", "c4b59f", "d8d4c0")
BOARDS = {
    "BLACK": (DARK, ramp("836332", "af8a35")),
    "GREEN": (CLOTHS["GREEN"], ramp("836332", "af8a35")),
    "RED": (CLOTHS["RED"], ramp("c4b59f", "d8d4c0")),
    "CREAM": (CREAM, ramp("7f4c31", "965b38")),
}
RUSTY = ramp("442725", "603429", "7f4c31", "a16018")
PANEL = ramp("172038", "253a5e", "3c5e8b", "4f8fba")
WHITE = ramp("818e97", "a8b3b8", "c7cfcc", "ebede9")
WOOD = ramp("442725", "603429", "7f4c31", "965b38", "ae6b3f")
SHADE = (42, 23, 34, 120)

pieces: dict[str, Sprite] = {}


def shade(piece: Sprite, x0: int, y0: int, x1: int, y1: int) -> None:
    """What it throws on the wall under it."""
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            if piece.get(x, y)[3] == 0:
                piece.px(x, y, SHADE)


def hung(name: str, piece: Sprite, *under: int) -> None:
    piece.outline()
    if under:
        shade(piece, *under)
    pieces[name] = piece.finish()


def stood(name: str, piece: Sprite, x0: int, x1: int, foot: int) -> None:
    piece.outline()
    piece.shadow(x0, x1, foot, 3, 3)
    pieces[name] = piece.finish()


def awning(name: str, cloth: list, stripe: list | None) -> None:
    """Three tiles wide. It comes out from the wall, so its top is seen, and its front hangs down."""
    piece = Sprite(3 * T, 2 * T)
    left, right, top, lip, hem = 3, 3 * T - 4, 6, 37, 44
    for x in range(left, right + 1):
        # Four stripes to a tile, so that the middle joins up with itself.
        shades = stripe if stripe and (x // 8) % 2 else cloth
        # The ends slant outwards, two up for one across.
        start = top + max(0, (left + 6 - x) * 3, (x - right + 6) * 3)
        for y in range(start, lip + 1):
            piece.px(x, y, shades[3] if y < top + 6 else shades[2])
        scallop = 1 if x % 8 in (0, 7) else 0
        for y in range(lip + 1, hem + 1 - scallop):
            piece.px(x, y, shades[1])
        piece.px(x, lip + 1, shades[0])
    piece.hl(left + 7, right - 7, top - 1, METAL[1])
    piece.hl(left + 7, right - 7, top - 2, METAL[3])
    hung(name, piece, left + 3, hem + 1, right, hem + 8)


for color in ("RED", "GREEN", "BLUE", "MUSTARD"):
    awning(f"AWNING_STRIPED_{color}", CLOTHS[color], CREAM)
for color in ("GREEN", "WINE", "SLATE"):
    awning(f"AWNING_PLAIN_{color}", CLOTHS[color], None)


def sign_board(name: str, board: list, trim: list) -> None:
    """A long board with nothing on it, for over a shop."""
    piece = Sprite(3 * T, T)
    piece.rect(3, 5, 3 * T - 4, 25, trim[0])
    piece.hl(3, 3 * T - 4, 5, trim[1])
    piece.vl(3, 5, 25, trim[1])
    piece.rect(6, 8, 3 * T - 7, 22, board[2])
    piece.hl(6, 3 * T - 7, 8, board[0])
    piece.hl(6, 3 * T - 7, 22, board[3])
    hung(name, piece, 5, 27, 3 * T - 2, 29)


for color, (board, trim) in BOARDS.items():
    sign_board(f"SIGN_BOARD_{color}", board, trim)


def blade_sign(name: str, board: list) -> None:
    """A tall sign that stands out from the wall, with bulbs along its edge."""
    piece = Sprite(T, 3 * T)
    piece.rect(8, 6, 23, 84, METAL[1])
    piece.vl(8, 6, 84, METAL[3])
    piece.hl(8, 23, 6, METAL[4])
    piece.rect(11, 9, 20, 81, board[2])
    piece.vl(11, 9, 81, board[3])
    piece.vl(20, 9, 81, board[1])
    for y in range(10, 82, 6):
        for x in (9, 22):
            piece.px(x, y, WHITE[3])
    for y in (14, 74):
        piece.rect(4, y, 7, y + 2, STEEL[1])
    hung(name, piece, 11, 86, 26, 88)


blade_sign("SIGN_BLADE_RED", CLOTHS["RED"])
blade_sign("SIGN_BLADE_BLUE", CLOTHS["BLUE"])


def upright_pipe(name: str, metal: list) -> None:
    piece = Sprite(T, 3 * T)
    piece.rect(9, 2, 22, 9, metal[1])
    piece.hl(9, 22, 2, metal[3])
    piece.rect(13, 10, 18, 88, metal[2])
    piece.vl(14, 10, 88, metal[3])
    piece.vl(18, 10, 88, metal[0])
    # One bracket to a tile, in the same place on each.
    for y in (20, 52, 84 - 8):
        piece.rect(11, y, 20, y + 2, metal[0])
        piece.hl(12, 16, y, metal[3])
    piece.rect(13, 84, 23, 88, metal[2])
    piece.hl(13, 23, 84, metal[3])
    piece.vl(23, 84, 88, metal[0])
    hung(name, piece, 19, 12, 21, 82)


upright_pipe("WALL_DOWNPIPE_GREY", METAL[:4])
upright_pipe("WALL_DOWNPIPE_RUST", RUSTY)

pipes = Sprite(3 * T, T)
for y, metal in ((8, METAL[:4]), (18, RUSTY)):
    pipes.rect(3, y, 3 * T - 4, y + 5, metal[2])
    pipes.hl(3, 3 * T - 4, y + 1, metal[3])
    pipes.hl(3, 3 * T - 4, y + 5, metal[0])
    for x in (3, 3 * T - 6):
        pipes.rect(x, y - 1, x + 2, y + 6, metal[1])
for x in (15, 47, 79):
    pipes.rect(x, 5, x + 2, 26, STEEL[1])
    pipes.vl(x, 5, 26, STEEL[3])
hung("WALL_PIPES", pipes, 4, 24, 3 * T - 3, 27)

grille = Sprite(T, T)
grille.rect(6, 7, 25, 24, METAL[1])
grille.hl(6, 25, 7, METAL[3])
grille.vl(6, 7, 24, METAL[3])
for y in range(10, 23, 3):
    grille.rect(9, y, 22, y, METAL[3])
    grille.rect(9, y + 1, 22, y + 1, DARK[1])
hung("WALL_VENT_GRILLE", grille)

cooler = Sprite(T, T)
cooler.rect(4, 5, 27, 9, WHITE[3])
cooler.rect(4, 10, 27, 24, WHITE[2])
cooler.vl(27, 10, 24, WHITE[0])
cooler.hl(4, 27, 24, WHITE[0])
cooler.ell(7, 11, 18, 22, DARK[2])
cooler.ell(9, 13, 16, 20, DARK[3])
cooler.rect(12, 16, 13, 17, WHITE[1])
for y in (13, 16, 19):
    cooler.hl(21, 25, y, WHITE[0])
for x in (7, 22):
    cooler.rect(x, 25, x + 2, 27, STEEL[1])
hung("WALL_AIR_CONDITIONER", cooler, 6, 26, 29, 29)

meters = Sprite(T, T)
meters.rect(7, 3, 24, 26, METAL[2])
meters.hl(7, 24, 3, METAL[4])
meters.vl(7, 3, 26, METAL[3])
meters.vl(24, 4, 26, METAL[0])
meters.rect(10, 7, 21, 13, WHITE[3])
meters.hl(10, 21, 7, METAL[0])
meters.line(13, 12, 17, 9, CLOTHS["RED"][2])
meters.vl(21, 17, 20, METAL[0])
meters.rect(14, 27, 17, 31, METAL[1])
meters.vl(14, 27, 31, METAL[3])
hung("WALL_METER_BOX", meters)


def bowl(piece: Sprite, x: int, y: int, wide: int, tall: int) -> None:
    piece.ell(x, y, x + wide, y + tall, WHITE[0])
    piece.ell(x, y, x + wide - 2, y + tall - 2, WHITE[3])
    piece.ell(x + 3, y + 3, x + wide - 2, y + tall - 2, WHITE[2])
    piece.line(x + wide // 2, y + tall // 2, x + 3, y + tall - 1, STEEL[1])
    piece.rect(x + 2, y + tall - 2, x + 4, y + tall, STEEL[0])


wall_dish = Sprite(T, T)
wall_dish.rect(14, 19, 17, 28, STEEL[2])
wall_dish.rect(11, 26, 20, 28, STEEL[1])
bowl(wall_dish, 5, 3, 21, 19)
hung("WALL_DISH", wall_dish)


def ladder(name: str, metal: list) -> None:
    piece = Sprite(T, 3 * T)
    for y in range(3, 93, 8):
        piece.rect(10, y, 21, y + 1, metal[2])
        piece.hl(10, 21, y, metal[3])
    for x in (7, 22):
        piece.rect(x, 1, x + 2, 93, metal[1])
        piece.vl(x, 1, 93, metal[3])
    piece.outline()
    shade(piece, 10, 5, 21, 93)
    # Its shadow falls between the rungs, just under each.
    for y in range(T * 3):
        for x in range(10, 22):
            if piece.get(x, y) == SHADE and (y - 3) % 8 not in (3, 4):
                piece.px(x, y, (0, 0, 0, 0))
    pieces[name] = piece.finish()


ladder("WALL_LADDER_STEEL", METAL[:4])
ladder("WALL_LADDER_WOOD", WOOD[:4])

# ── On a flat roof ─────────────────────────────────────────────────────────

tank = Sprite(2 * T, 3 * T)
for x in (11, 30, 48):
    tank.rect(x, 74, x + 3, 88, STEEL[1])
    tank.vl(x, 74, 88, STEEL[3])
bands = [2, 3, 4, 4, 3, 3, 2, 2, 1, 1]
for i, tone in enumerate(bands):
    tank.rect(7 + i * 5, 24, 11 + i * 5, 74, METAL[tone])
tank.ell(7, 66, 56, 82, METAL[1])
for i, tone in enumerate(bands):
    tank.rect(7 + i * 5, 60, 11 + i * 5, 74 + min(i, 9 - i, 3), METAL[tone])
tank.ell(7, 12, 56, 34, METAL[3])
tank.ell(12, 14, 50, 28, METAL[4])
tank.ell(26, 15, 38, 22, METAL[1])
tank.ell(26, 14, 38, 20, METAL[2])
for y in (44, 62):
    tank.hl(7, 56, y, METAL[0])
stood("ROOFTOP_STEEL_TANK", tank, 9, 53, 89)

antenna = Sprite(T, 3 * T)
antenna.rect(15, 6, 16, 88, METAL[2])
antenna.vl(15, 6, 88, METAL[4])
for y, reach in ((10, 7), (17, 9), (24, 11), (31, 13)):
    antenna.rect(16 - reach, y, 15 + reach, y + 1, METAL[1])
    antenna.hl(16 - reach, 15 + reach, y, METAL[3])
antenna.rect(11, 84, 20, 89, STEEL[1])
antenna.hl(11, 20, 84, STEEL[3])
stood("ROOFTOP_ANTENNA", antenna, 11, 20, 90)

roof_dish = Sprite(2 * T, 2 * T)
roof_dish.rect(29, 38, 34, 54, STEEL[2])
roof_dish.vl(29, 38, 54, STEEL[3])
roof_dish.rect(21, 52, 43, 57, STEEL[1])
roof_dish.hl(21, 43, 52, STEEL[3])
bowl(roof_dish, 11, 5, 42, 38)
stood("ROOFTOP_DISH", roof_dish, 21, 43, 58)

solar = Sprite(3 * T, 2 * T)
for x in (8, 40, 72):
    solar.rect(x + 4, 40, x + 6, 52, STEEL[1])
    solar.rect(x + 11, 40, x + 13, 52, STEEL[1])
solar.rect(3, 13, 3 * T - 4, 46, METAL[3])
solar.hl(3, 3 * T - 4, 46, METAL[1])
for x in range(5, 3 * T - 10, 8):
    # Cells of the first and the last tile are cut to fit inside the frame.
    solar.rect(x, 15, min(x + 6, 3 * T - 6), 44, PANEL[1])
    solar.hl(x, min(x + 6, 3 * T - 6), 15, PANEL[2])
for y in (22, 29, 36):
    solar.hl(5, 3 * T - 6, y, METAL[2])
for x in (12, 44, 76):
    solar.line(x - 4, 27, x + 4, 23, PANEL[3])
    solar.line(x - 4, 28, x + 4, 24, PANEL[2])
stood("ROOFTOP_SOLAR_PANELS", solar, 5, 3 * T - 7, 53)

duct = Sprite(3 * T, 2 * T)
duct.rect(4, 22, 3 * T - 5, 35, METAL[3])
duct.hl(4, 3 * T - 5, 22, METAL[4])
duct.rect(4, 36, 3 * T - 5, 55, METAL[2])
duct.hl(4, 3 * T - 5, 55, METAL[0])
for x in (15, 47, 79):
    duct.rect(x, 21, x + 2, 35, METAL[2])
    duct.vl(x, 21, 35, METAL[4])
    duct.rect(x, 36, x + 2, 56, METAL[1])
    duct.vl(x, 36, 56, METAL[3])
for left in (4, 3 * T - 8):
    duct.rect(left, 21, left + 3, 56, METAL[1])
    duct.vl(left, 21, 56, METAL[3])
stood("ROOFTOP_DUCT", duct, 4, 3 * T - 6, 57)

fan = Sprite(T, T)
fan.rect(7, 17, 24, 26, METAL[2])
fan.hl(7, 24, 17, METAL[4])
fan.vl(24, 17, 26, METAL[0])
fan.ell(5, 4, 26, 19, METAL[1])
fan.ell(6, 4, 25, 17, METAL[3])
for x in (10, 15, 20):
    fan.line(x, 7, x + 1, 15, METAL[0])
fan.ell(13, 5, 18, 9, METAL[4])
stood("ROOFTOP_FAN", fan, 7, 24, 27)

billboard = Sprite(3 * T, 3 * T)
for x in (14, 46, 78):
    billboard.rect(x, 62, x + 3, 88, STEEL[1])
    billboard.vl(x, 62, 88, STEEL[3])
billboard.rect(3, 8, 3 * T - 4, 66, WOOD[1])
billboard.hl(3, 3 * T - 4, 8, WOOD[4])
billboard.vl(3, 8, 66, WOOD[3])
billboard.rect(7, 12, 3 * T - 8, 62, CREAM[3])
billboard.hl(7, 3 * T - 8, 12, CREAM[1])
billboard.vl(7, 12, 62, CREAM[1])
billboard.rect(3, 70, 3 * T - 4, 73, STEEL[1])
billboard.hl(3, 3 * T - 4, 70, STEEL[3])
stood("ROOFTOP_BILLBOARD", billboard, 6, 3 * T - 8, 89)


def main() -> None:
    x = y = shelf = 0
    places = {}
    images = {name: graded(piece) for name, piece in pieces.items()}
    for name, image in sorted(images.items(), key=lambda p: (-p[1].height, p[0])):
        w, h = image.width // T, image.height // T
        if x + w > COLUMNS:
            x, y, shelf = 0, y + shelf, 0
        places[name] = {"x": x, "y": y, "w": w, "h": h}
        x, shelf = x + w, max(shelf, h)
    rows = y + shelf
    sheet = Image.new("RGBA", (COLUMNS * T, rows * T))
    for name, at in places.items():
        sheet.paste(images[name], (at["x"] * T, at["y"] * T))
    sheet.save(OUT_PNG, optimize=True)
    OUT_TS.write_text(
        "\n".join(
            [
                "// Generated by tools/build_fittings_art.py. Do not edit.",
                f"export const FITTINGS_SHEET = {{ columns: {COLUMNS}, rows: {rows} }} as const;",
                "export const FITTINGS_PIECES = {",
                *(
                    f"  {name}: {{ " + ", ".join(f"{k}: {v}" for k, v in at.items()) + " },"
                    for name, at in sorted(places.items())
                ),
                "} as const;",
            ]
        )
        + "\n"
    )
    if len(sys.argv) > 1:
        contact_sheet(list(images.items()), scale=3, ground=(140, 90, 76), width=1500).save(sys.argv[1])


if __name__ == "__main__":
    main()
