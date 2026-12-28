#!/usr/bin/env python3
"""Rust and burn MinZinn's vehicles, and pack them as the game's cars and wrecks.

    build_wrecks.py <folder with the pack's vehicle sheets> [clean]

With "clean", only the clean cars are made: assets/minzinn-vehicles/cars-clean.png and
packs/clean-cars.generated.ts. That needs just the folders of the vehicles in CARS.

The art is "Pixel Vehicles" by MinZinn (CC BY 4.0, https://minzinn.itch.io/pixelvehicles). The
folder is the unpacked zip, or just its "* TOPDOWN" folders and "Wreckage". Writes
assets/minzinn-vehicles/*.png (the cars on one sheet, each wreck on its own, so that a map loads only
what it has) and packs/wrecks.generated.ts.

The pack draws a vehicle at half our size from eight sides. Each frame is doubled with its edges
smoothed (EPX), then rusted or burnt. Paint is told from trim by comparing the red and the blue
version of the same frame. The same input always gives the same picture.
"""

import json
import sys
from math import ceil
from pathlib import Path

import numpy as np
from PIL import Image

REPO = Path(__file__).resolve().parents[3]
OUT = REPO / "assets/minzinn-vehicles"
OUT_TS = REPO / "packages/wa-maps/packs/wrecks.generated.ts"
OUT_CLEAN_TS = REPO / "packages/wa-maps/packs/clean-cars.generated.ts"
TILE = 32
# A sheet has a row of three frames per three headings, clockwise from east.
HEADINGS = ("E", "SE", "S", "SW", "W", "NW", "N", "NE")
RUST = np.array([134, 76, 46.0])
# Under and to the right, as docs/art.md has it.
SHADOW = (0x2A, 0x17, 0x22, 120)
SHADOW_BY = (2, 6)

# The pack's folder name: our name, and the paint left on it (None keeps its own livery, dulled).
VEHICLES = {
    "AMBULANCE": ("AMBULANCE", None),
    "BOX TRUCK": ("BOXTRUCK", (150, 142, 126)),
    "BUS": ("BUS", (158, 134, 78)),
    "CAMPER": ("CAMPER", (152, 144, 124)),
    "CIVIC": ("SMALL_HATCH", (92, 112, 112)),
    "COUPE": ("COUPE", (120, 58, 50)),
    "HATCHBACK": ("HATCHBACK", (98, 108, 76)),
    "JEEP": ("JEEP", (92, 96, 66)),
    "LIMO": ("LIMO", (74, 72, 78)),
    "LUXURY": ("LUXURY_SEDAN", (82, 84, 96)),
    "MEDIUM TRUCK": ("CARGO_TRUCK", (92, 108, 120)),
    "MINIVAN": ("MINIVAN", (116, 62, 54)),
    "MUSCLECAR": ("MUSCLE_CAR", (132, 66, 44)),
    "PICKUP": ("PICKUP", (88, 108, 116)),
    "POLICE": ("POLICE", None),
    "SEDAN": ("SEDAN", (136, 128, 110)),
    "SPORT": ("SPORTS_CAR", (116, 60, 52)),
    "SUV": ("SUV", (84, 94, 80)),
    "TAXI": ("TAXI", None),
    "VAN": ("VAN", (138, 130, 112)),
    "WAGON": ("WAGON", (112, 100, 76)),
}
# Burnt out, the rest can't be told apart.
BURNT = (
    "AMBULANCE", "BOX TRUCK", "BUS", "CAMPER", "HATCHBACK", "JEEP", "MEDIUM TRUCK", "MINIVAN",
    "PICKUP", "SEDAN", "SUV", "VAN", "WAGON",
)  # fmt: skip

# The props staff can place inside the game keep the names the old clean cars had, so a map that
# has one still does.
CARS = {
    "BOXTRUCK_GRAY": ("BOX TRUCK", (150, 142, 126)),
    "BOXTRUCK_RED": ("BOX TRUCK", (124, 58, 48)),
    "COUPE_BLUE": ("COUPE", (78, 96, 116)),
    "HATCH_GREEN": ("HATCHBACK", (98, 108, 76)),
    "HATCH_RED": ("HATCHBACK", (124, 58, 48)),
    "HATCH_YELLOW": ("HATCHBACK", (154, 130, 70)),
    "LIMO": ("LIMO", (74, 72, 78)),
    "POLICE": ("POLICE", None),
    "SEDAN_BLUE": ("SEDAN", (78, 96, 116)),
    "SEDAN_MAROON": ("SEDAN", (112, 50, 50)),
    "SEDAN_YELLOW": ("SEDAN", (154, 130, 70)),
    "VAN_BLACK": ("VAN", (66, 64, 68)),
    "WAGON_GRAY": ("WAGON", (112, 110, 106)),
}
# The same cars as they left the garage: calmer than the pack's own paint, which is far brighter
# than anything else on a map.
CLEAN_PAINT = {
    "BOXTRUCK_GRAY": (172, 170, 164),
    "BOXTRUCK_RED": (166, 60, 50),
    "COUPE_BLUE": (76, 106, 146),
    "HATCH_GREEN": (102, 130, 86),
    "HATCH_RED": (166, 60, 50),
    "HATCH_YELLOW": (208, 168, 76),
    "LIMO": (58, 56, 66),
    "POLICE": None,
    "SEDAN_BLUE": (76, 106, 146),
    "SEDAN_MAROON": (126, 48, 54),
    "SEDAN_YELLOW": (208, 168, 76),
    "VAN_BLACK": (58, 56, 66),
    "WAGON_GRAY": (142, 142, 140),
}
CAR_FACINGS = {"SIDE_E": "E", "SIDE_W": "W", "TOP_N": "N", "TOP_S": "S"}
# The old sheet had no such pictures.
NO_CAR = {"LIMO_TOP_N", "LIMO_TOP_S", "VAN_BLACK_SIDE_E", "VAN_BLACK_SIDE_W"}


def frame(sheet: Path, heading: int) -> np.ndarray:
    image = Image.open(sheet).convert("RGBA")
    side = image.width // 3
    x, y = heading % 3 * side, heading // 3 * side
    return np.array(image.crop((x, y, x + side, y + side))).astype(int)


def doubled(a: np.ndarray) -> np.ndarray:
    """EPX: twice the size, with the corners of diagonal edges filled."""
    p = np.pad(a, ((1, 1), (1, 1), (0, 0)))
    up, right, left, down = p[:-2, 1:-1], p[1:-1, 2:], p[1:-1, :-2], p[2:, 1:-1]

    def same(m: np.ndarray, n: np.ndarray) -> np.ndarray:
        return (m == n).all(-1)

    out = np.repeat(np.repeat(a, 2, 0), 2, 1)
    for i, j, where, use in (
        (0, 0, same(left, up) & ~same(left, down) & ~same(up, right), up),
        (0, 1, same(up, right) & ~same(up, left) & ~same(right, down), right),
        (1, 0, same(down, left) & ~same(down, right) & ~same(left, up), left),
        (1, 1, same(right, down) & ~same(right, up) & ~same(down, left), down),
    ):
        quarter = out[i::2, j::2]
        quarter[where] = use[where]
    return out


def noise(h: int, w: int, seed: int) -> np.ndarray:
    return np.random.default_rng(seed).random((h, w))


def field(h: int, w: int, seed: int) -> np.ndarray:
    """A lumpy 0..1 field, evenly spread: rust grows in ragged shapes, not round dots."""
    random = np.random.default_rng(seed)
    out = np.zeros((h, w))
    for size, share in ((22, 0.5), (10, 0.32), (5, 0.18)):
        rows, cols = h // size + 3, w // size + 3
        lumps = Image.fromarray((random.random((rows, cols)) * 255).astype("uint8"))
        lumps = lumps.resize((cols * size, rows * size), Image.BICUBIC)
        out += share * np.asarray(lumps)[:h, :w] / 255
    return np.argsort(np.argsort(out, None)).reshape(h, w) / (h * w)


def tight(a: np.ndarray) -> np.ndarray:
    ys, xs = np.nonzero(a[..., 3])
    return a[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]


def luminance(c: np.ndarray) -> np.ndarray:
    return (c @ [0.3, 0.6, 0.1])[..., None]


def picture(colors: np.ndarray, alpha: np.ndarray) -> Image.Image:
    solid = np.where(alpha > 0, 255, 0)
    return Image.fromarray(np.dstack([np.clip(colors, 0, 255), solid]).astype("uint8"), "RGBA")


class Pack:
    def __init__(self, root: Path):
        self.root = root
        self.folders = sorted(p for p in root.iterdir() if " TOP" in p.name)
        self.named = {p.name.split(" TOP")[0]: p for p in self.folders}

    def seed(self, vehicle: str, heading: int, kind: int) -> int:
        return self.folders.index(self.named[vehicle]) * 97 + heading * 7 + kind

    def rusted(self, vehicle: str, heading: int, paint: tuple[int, int, int] | None) -> Image.Image:
        folder, seed = self.named[vehicle], self.seed(vehicle, heading, 1)
        if paint:
            a = frame(next(folder.glob("Red/*8D*sheet.png")), heading)
            other = frame(next(folder.glob("Blue/*8D*sheet.png")), heading)
            painted = np.abs(a[..., :3] - other[..., :3]).sum(-1) > 24
            value = a[..., :3].max(-1) / 255
        else:
            a = frame(next(folder.glob("ALL DIRECTION/*8D*sheet.png")), heading)
            if vehicle == "AMBULANCE":  # no red crosses
                red = a[..., 0] - a[..., 1] > 45
                a[red, :3] = np.repeat(np.minimum(a[red, 0] * 0.9, 205)[:, None], 3, 1)
            r, g, b = a[..., 0], a[..., 1], a[..., 2]
            light = (r * 3 + g * 6 + b) / 10
            spread = a[..., :3].max(-1) - a[..., :3].min(-1)
            glass = (b >= r + 4) & (light > 55) & (light < 175) & (spread < 75)
            painted = ~glass & (light > 38)
            value = np.clip(light / 215, 0, 1)
        n = np.dstack([a, painted.astype(int), (value * 255).astype(int)])
        n[a[..., 3] < 128] = 0
        n = tight(doubled(n))
        h, w = n.shape[:2]
        c = n[..., :3].astype(float)
        painted = n[..., 4] > 0
        value = (n[..., 5] / 255)[..., None]
        light = luminance(c)
        saturation = c.max(-1) - c.min(-1)
        shade = 0.34 + 0.78 * value**1.1
        if paint:
            base = np.array(paint, float) * shade
        else:
            dull = c * 0.44 + np.minimum(light, 200) * 0.24 + np.array([12, 5, -4])
            base = np.minimum(dull, [158, 150, 134])
        rough, grain, flecks = field(h, w, seed), noise(h, w, seed + 1), noise(h, w, seed + 2)
        chance = np.clip((rough - 0.52) / 0.10 + 0.5, 0.03, 0.97)

        def rust(under: np.ndarray, shade: np.ndarray) -> np.ndarray:
            metal = RUST * shade
            bare = (grain < chance)[..., None]
            out = np.where(bare, metal, under * 0.66 + metal * 0.34)
            deep = bare & (rough > 0.78)[..., None] & (flecks < 0.8)[..., None]
            return np.where(deep, metal * [0.70, 0.64, 0.64], out)

        trim = np.where(
            saturation[..., None] < 40,
            light * 0.5 + np.array([14, 8, 2]),
            c * 0.55 + [12, 8, 4],
        )
        glass = (c[..., 2] >= c[..., 0] + 4) & (light[..., 0] > 55) & (light[..., 0] < 215)
        dead = np.where((flecks < 0.05)[..., None], [52, 58, 62], [33, 37, 42])
        trim = np.where(glass[..., None], dead, trim)
        white = (~painted & ~glass & (light[..., 0] > 120) & (saturation < 60))[..., None]
        trim = np.where(
            white, rust(np.array([128, 120, 104]) * (light / 235), light / 235 * 1.05), trim
        )
        out = np.where(painted[..., None], rust(base, shade), trim)
        dark = (light[..., 0] < 30) & ~painted
        return picture(np.where(dark[..., None], c * 0.5 + [16, 13, 15], out), n[..., 3])

    def clean(self, vehicle: str, heading: int, paint: tuple[int, int, int] | None) -> Image.Image:
        folder = self.named[vehicle]
        if paint is None:
            n = frame(next(folder.glob("ALL DIRECTION/*8D*sheet.png")), heading)
            painted = np.zeros(n.shape[:2], int)
        else:
            n = frame(next(folder.glob("Red/*8D*sheet.png")), heading)
            other = frame(next(folder.glob("Blue/*8D*sheet.png")), heading)
            painted = (np.abs(n[..., :3] - other[..., :3]).sum(-1) > 24).astype(int)
        n = np.dstack([n, painted])
        n[n[..., 3] < 128] = 0
        n = tight(doubled(n))
        c = n[..., :3].astype(float)
        light = luminance(c)
        # Chrome and glass a little softer, as the rest of a town is drawn.
        out = c * 0.72 + light * 0.14 + 6
        if paint is not None:
            value = (c.max(-1) / 255)[..., None]
            out = np.where(n[..., 4:5] > 0, np.array(paint, float) * (0.36 + 0.76 * value), out)
        return picture(out, n[..., 3])

    def burnt(self, vehicle: str, heading: int) -> Image.Image:
        def plain(name: str) -> str:
            return name.lower().replace(" ", "")

        seed = self.seed(vehicle, heading, 2)
        folder = next(
            p for p in (self.root / "Wreckage/Burnt").iterdir() if plain(p.name) == plain(vehicle)
        )
        n = frame(next(folder.glob("*sheet.png")), heading)
        n[n[..., 3] < 128] = 0
        n = tight(doubled(n))
        h, w = n.shape[:2]
        light = luminance(n[..., :3].astype(float))
        x = np.clip(light / np.percentile(light[n[..., 3] > 0], 92), 0, 1.25)
        ash = np.array([26, 23, 23]) + x * np.array([72, 63, 55])
        rust = np.array([26, 20, 20]) + x * np.array([88, 48, 28])
        chance = np.clip((field(h, w, seed) - 0.62) / 0.12 + 0.5, 0.02, 0.95)
        return picture(np.where((noise(h, w, seed) < chance)[..., None], rust, ash), n[..., 3])


def shadowed(wreck: Image.Image) -> Image.Image:
    dx, dy = SHADOW_BY
    out = Image.new("RGBA", (wreck.width + dx, wreck.height + dy))
    out.paste(SHADOW, (dx, dy), wreck.getchannel("A"))
    out.alpha_composite(wreck)
    return out


def seated(wreck: Image.Image, heading: str, stands: int) -> tuple[Image.Image, dict]:
    """The wreck on whole tiles, bottom centre, and which of them it stands on.

    `stands` is how many pixels tall it is: that much of the picture's top leans over the ground
    behind it, and a figure there is hidden, not stopped. A wreck lying at a slant leaves the
    corners of its box free to walk.
    """
    drawn = shadowed(wreck)
    w, h = ceil(drawn.width / TILE), ceil(drawn.height / TILE)
    cell = Image.new("RGBA", (w * TILE, h * TILE))
    cell.paste(drawn, ((cell.width - drawn.width) // 2, cell.height - drawn.height))
    rows = min(h - 1, max(2, round((drawn.height - stands) / TILE)))
    body = np.array(cell)[..., 3] == 255
    solid = [
        "".join(
            "#" if body[y * TILE : (y + 1) * TILE, x * TILE : (x + 1) * TILE].mean() >= 0.2 else "."
            for x in range(w)
        )
        for y in range(h - rows, h)
    ]
    place: dict = {"w": w, "h": h, "footprintRows": rows}
    if len(heading) == 2:
        place["solid"] = solid
    return cell, place


def sheet(name: str, columns: int, cells: dict[str, tuple[Image.Image, dict]]) -> dict:
    """Pack onto shelves, tallest first."""
    x = y = shelf = 0
    prefabs = {}
    for prefab, (_, place) in sorted(cells.items(), key=lambda c: (-c[1][1]["h"], c[0])):
        if x + place["w"] > columns:
            x, y, shelf = 0, y + shelf, 0
        prefabs[prefab] = {"x": x, "y": y, **place}
        x += place["w"]
        shelf = max(shelf, place["h"])
    atlas = Image.new("RGBA", (columns * TILE, (y + shelf) * TILE))
    for prefab, place in prefabs.items():
        atlas.paste(cells[prefab][0], (place["x"] * TILE, place["y"] * TILE))
    atlas.save(OUT / f"{name}.png", optimize=True)
    # In the order they were given: the map editor's shelf shows them so.
    return {
        "image": f"minzinn-vehicles/{name}.png",
        "columns": columns,
        "rows": y + shelf,
        "prefabs": {prefab: prefabs[prefab] for prefab in cells},
    }


def written(made: dict, indent: str) -> list[str]:
    lines = [f"{indent}{key}: {json.dumps(made[key])}," for key in ("image", "columns", "rows")]
    lines.append(f"{indent}prefabs: {{")
    for prefab, place in made["prefabs"].items():
        inside = ", ".join(f"{key}: {json.dumps(value)}" for key, value in place.items())
        lines.append(f"{indent}  {prefab}: {{ {inside} }},")
    return [*lines, f"{indent}}},"]


def clean_cars(pack: Pack) -> None:
    cells = {}
    for car, (vehicle, _) in CARS.items():
        paint = CLEAN_PAINT[car]
        stands = pack.clean(vehicle, 0, paint).height - 48
        for facing, heading in CAR_FACINGS.items():
            drawn = pack.clean(vehicle, HEADINGS.index(heading), paint)
            cells[f"CAR_{car}_CLEAN_{facing}"] = seated(drawn, heading, stands)
    text = [
        "/* eslint-disable */",
        "// GENERATED by tools/build_wrecks.py from MinZinn's vehicles: DO NOT EDIT.",
        "// Geometry is tile units on assets/minzinn-vehicles/cars-clean.png.",
        'import type { WreckSheet } from "./wrecks.generated.ts";',
        "",
        "export const CLEAN_CAR_SHEET: WreckSheet = {",
        *written(sheet("cars-clean", 16, cells), "  "),
        "};",
    ]
    OUT_CLEAN_TS.write_text("\n".join(text) + "\n")


def main() -> None:
    pack = Pack(Path(sys.argv[1]))
    OUT.mkdir(parents=True, exist_ok=True)
    clean_cars(pack)
    if sys.argv[2:] == ["clean"]:
        return
    side = {v: pack.rusted(v, 0, VEHICLES[v][1]).height for v in VEHICLES}

    def seat(wreck: Image.Image, vehicle: str, heading: str) -> tuple[Image.Image, dict]:
        # From the side a picture is its height and its width's 48 px or so of ground.
        return seated(wreck, heading, side[vehicle] - 48)

    cars = {
        f"CAR_{car}_{facing}": seat(
            pack.rusted(vehicle, HEADINGS.index(heading), paint), vehicle, heading
        )
        for car, (vehicle, paint) in CARS.items()
        for facing, heading in CAR_FACINGS.items()
        if f"{car}_{facing}" not in NO_CAR
    }
    wrecks = {}
    for vehicle, (name, paint) in VEHICLES.items():
        drawn = [("RUSTED", [pack.rusted(vehicle, i, paint) for i in range(8)])]
        if vehicle in BURNT:
            drawn.append(("BURNT", [pack.burnt(vehicle, i) for i in range(8)]))
        for finish, sides in drawn:
            wreck = f"{name}_{finish}"
            wrecks[wreck.lower().replace("_", "-")] = {
                f"WRECK_{wreck}_{heading}": seat(side_drawn, vehicle, heading)
                for heading, side_drawn in zip(HEADINGS, sides, strict=True)
            }
    text = [
        "/* eslint-disable */",
        "// GENERATED by tools/build_wrecks.py from MinZinn's vehicles: DO NOT EDIT.",
        "// Geometry is tile units on assets/minzinn-vehicles/*.png.",
        "",
        "export interface WreckPlace {",
        "  x: number;",
        "  y: number;",
        "  w: number;",
        "  h: number;",
        "  footprintRows: number;",
        "  solid?: readonly string[];",
        "}",
        "",
        "export interface WreckSheet {",
        "  image: string;",
        "  columns: number;",
        "  rows: number;",
        "  prefabs: Record<string, WreckPlace>;",
        "}",
    ]

    text += [
        "",
        "export const CAR_SHEET: WreckSheet = {",
        *written(sheet("cars", 16, cars), "  "),
        "};",
    ]
    text += ["", "/** One sheet for each wreck, by its name. */"]
    text += ["export const WRECK_SHEETS: Record<string, WreckSheet> = {"]
    for name, cells in wrecks.items():
        text += [f'  "{name}": {{', *written(sheet(name, 18, cells), "    "), "  },"]
    text += ["};"]
    OUT_TS.write_text("\n".join(text) + "\n")


if __name__ == "__main__":
    main()
