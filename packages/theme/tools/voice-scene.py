#!/usr/bin/env python3
"""Compose the voice example from the engine's licensed LPC tiles and ULPC people.

    python3 packages/theme/tools/voice-scene.py --sprites assets/universal-lpc-generator

Needs Pillow, the installed workspace tools, and an original ULPC checkout.
No new drawing or generated illustration replaces the art.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "packages/theme/manytowns/voice-demo"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--sprites", type=Path, default=ROOT / "assets/universal-lpc-generator")
args = parser.parse_args()
parts = args.sprites / "spritesheets"
used_layers: dict[str, str] = {}


def person(kind: str, skin: str, shirt: str, hair: str, direction: int = 2) -> Image.Image:
    layers = [
        f"body/bodies/{kind}/walk/{skin}.png",
        f"head/heads/human/{kind}/walk/{skin}.png",
        "eyes/human/adult/default/walk/brown.png",
        f"legs/pants/{'thin' if kind == 'female' else kind}/walk/charcoal.png",
        f"feet/shoes/basic/{'thin' if kind == 'female' else kind}/walk/brown.png",
        f"torso/clothes/longsleeve/longsleeve/{kind}/walk/{shirt}.png",
        f"hair/plain/adult/walk/{hair}.png",
    ]
    figure = Image.new("RGBA", (64, 64))
    for name in layers:
        raw = (parts / name).read_bytes()
        used_layers[name] = hashlib.sha256(raw).hexdigest()
        image = Image.open(parts / name).convert("RGBA")
        figure.alpha_composite(image.crop((0, direction * 64, 64, direction * 64 + 64)))
    bottom = figure.getbbox()[3]
    grounded = Image.new("RGBA", (64, 64))
    ImageDraw.Draw(grounded).ellipse((22, 59, 45, 63), fill=(42, 23, 34, 120))
    grounded.alpha_composite(figure, (0, 64 - bottom))
    return grounded


with tempfile.TemporaryDirectory(prefix="voice-art-") as temporary:
    scratch = Path(temporary)
    subprocess.run([str(ROOT / "packages/api/node_modules/.bin/tsx"),
                    str(Path(__file__).with_suffix(".mts")), str(scratch)], check=True)
    subprocess.run(["python3", str(ROOT / "packages/wa-maps/tools/render-preview.py"),
                    str(scratch / "hall.tmj"), str(scratch / "hall.png"), "1"], check=True)
    metadata = json.loads((scratch / "metadata.json").read_text())
    atlas_cache: dict[str, Image.Image] = {}

    def tile(pack: str, index: int) -> Image.Image:
        if pack not in atlas_cache:
            atlas_cache[pack] = Image.open(scratch / "tilesets" / f"{pack}.png").convert("RGBA")
        atlas = atlas_cache[pack]
        columns = atlas.width // 34
        x, y = index % columns * 34 + 1, index // columns * 34 + 1
        return atlas.crop((x, y, x + 32, y + 32))

    def prop(name: str) -> Image.Image:
        prefab = metadata["props"][name]
        atlas = Image.open(scratch / "tilesets" / f"{prefab['pack']}.png")
        columns = atlas.width // 34
        sprite = Image.new("RGBA", (prefab["w"] * 32, prefab["h"] * 32))
        for y in range(prefab["h"]):
            for x in range(prefab["w"]):
                sprite.alpha_composite(tile(prefab["pack"],
                    (prefab["y"] + y) * columns + prefab["x"] + x), (x * 32, y * 32))
        return sprite

    scene = Image.new("RGBA", (640, 384))
    grass = tile("lpct-terrains", 321)
    paving = tile("lpct-bricks", 350)
    for y in range(12):
        for x in range(20):
            scene.alpha_composite(grass if x >= 18 or y < 2 or y > 10 else paving, (x * 32, y * 32))
    hall = Image.open(scratch / "hall.png").convert("RGBA")
    scene.alpha_composite(hall, (0, 0))
    # Replace the room's default south exit with its adjacent real wall tile.
    for x in [128, 160, 192]:
        scene.paste(hall.crop((64, 352, 96, 384)), (x, 352))
    scene.paste(hall.crop((32, 256, 128, 320)), (128, 288))
    # The east opening has a clear two-tile threshold, and no closed door.
    threshold = grass.copy()
    threshold.alpha_composite(paving)
    for y in [8, 9]:
        scene.paste(threshold, (320, y * 32))
    # Each group has an anchor, chairs, and traces of its conversation.
    scene.alpha_composite(prop("BRASS_SCONCE_LIT"), (64, 46))
    scene.alpha_composite(prop("BRASS_SCONCE_LIT"), (256, 46))
    scene.alpha_composite(prop("BRICK_HEARTH_BURNING_A"), (48, 96))
    scene.alpha_composite(prop("CARD_TABLE_CREAM"), (128, 144))
    scene.alpha_composite(prop("PAPER_LOOSE"), (144, 142))
    scene.alpha_composite(prop("PLANK_CHAIR_E"), (96, 160))
    scene.alpha_composite(prop("PLANK_CHAIR_W"), (208, 160))
    scene.alpha_composite(prop("WOOD_BENCH"), (128, 224))
    scene.alpha_composite(prop("TREE_AUT_OAK_LARGE_A"), (448, 0))
    scene.alpha_composite(prop("WOOD_BENCH"), (448, 224))
    scene.alpha_composite(prop("POTTED_TREE_PLANT"), (576, 256))
    people = [
        ("female", "light", "forest", "ginger", 2, 160, 137),
        ("male", "bronze", "brown", "black", 3, 96, 207),
        ("female", "brown", "rose", "dark_gray", 1, 224, 207),
        ("female", "bronze", "blue", "black", 3, 480, 188),
        ("male", "light", "red", "sandy", 1, 528, 222),
    ]
    for kind, skin, shirt, hair, direction, x, y in people:
        scene.alpha_composite(person(kind, skin, shirt, hair, direction), (x - 32, y - 64))
    listener = person("male", "olive", "teal", "light_brown", 2)
    OUT.mkdir(exist_ok=True)
    scene.convert("RGB").save(OUT / "scene.webp", lossless=True, method=6)
    listener.save(OUT / "listener.png")
    for facing, direction in [("north", 0), ("east", 3), ("west", 1)]:
        person("male", "olive", "teal", "light_brown", direction).save(OUT / f"listener-{facing}.png")

records = list(csv.DictReader((args.sprites / "CREDITS.csv").open()))
selected = []
for name, digest in sorted(used_layers.items()):
    original = name.replace("/walk/", "/")
    record = next((row for row in records if row["filename"].replace("${head}", "adult")
                   .replace("${expression}", "default").replace(" ", "_") == original), None)
    if record is None:
        raise ValueError(f"Missing source credit for {original}")
    selected.append({"file": name, "sha256": digest, **{k: record[k].strip() for k in
        ["authors", "licenses", "urls"]}})
(OUT / "art-sources.json").write_text(json.dumps({
    "scene": "scene.webp", "listener": "listener.png", "size": [640, 384],
    "listenerFrames": {"front": "listener.png", "north": "listener-north.png", "east": "listener-east.png", "west": "listener-west.png"},
    "path": {"from": [128, 288], "to": [544, 288], "door": [320, 288]},
    "speakers": {"hall": [160, 137], "reader": [480, 188], "friend": [528, 222]},
    "people": selected,
    "tiles": ["lpct-walls", "lpct-bricks", "lpct-terrains", "props-authored-revised-seats-lights",
              "props-reviewed-medieval", "props-reviewed-city-inside", "props-trees"],
}, indent=2) + "\n")
subprocess.run([str(ROOT / "node_modules/.bin/prettier"), "--write",
                str(OUT / "art-sources.json")], check=True)

notices = [
    "lpc-walls/lpc-walls/CREDITS-walls.txt",
    "lpc-bricks/lpc-bricks-v6/CREDITS-bricks.txt",
    "lpc-terrains/lpc-terrains/CREDITS-terrain.txt",
    "lpc-trees/lpc-trees/CREDITS-trees.txt",
    "lpc-city-inside/LPC_city_inside/credits.txt",
    "lpc-medieval-village-decorations/decoration_medieval/CREDITS-decorations-medieval.txt",
    "lpc-revised-upstream/Credits.txt",
    "lpc-house-interior-and-decorations/LPC_house_interior/credits.txt",
]
artists = sorted({name.strip() for row in selected for name in row["authors"].split(",")})
urls = sorted({url.strip() for row in selected for url in row["urls"].split(",")})
audio_credit = (OUT / "CREDITS.txt").read_text().split("\n\nLPC artwork", 1)[0].rstrip()
credit = [audio_credit, "", "LPC artwork", "",
    "scene.webp, listener.png, listener-north.png, listener-east.png, listener-west.png and listener-walk.png use existing LPC tile and character art.",
    "These images are shared under CC BY-SA 4.0:",
    "https://creativecommons.org/licenses/by-sa/4.0/", "",
    "Changes: original tiles and character layers were cropped and placed at native pixel size;",
    "their layers were composited with small ground shadows. No image generator was used.",
    "This art license does not change the separate CC0 terms of the audio above.", "",
    "Characters: Universal LPC Spritesheet Character Generator.",
    "https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator",
    "Artists: " + ", ".join(artists) + ".", "",
    "Each selected character file, its original license offers, source links and SHA-256 are",
    "retained in art-sources.json. OGA-BY 3.0 is elected for the selected character layers.",
    "Sources:", *urls, "", "Original tile-pack notices follow."]
for notice in notices:
    credit.extend(["", "---- " + notice + " ----", "",
                   (ROOT / "assets/map-sheets/credits" / notice).read_text().strip()])
(OUT / "CREDITS.txt").write_text("\n".join(line.rstrip() for line in "\n".join(credit).splitlines()) + "\n")
subprocess.run(["python3", str(Path(__file__).with_name("voice-door.py"))], check=True)
subprocess.run(["python3", str(Path(__file__).with_name("voice-listener.py")),
                "--sprites", str(args.sprites)], check=True)
subprocess.run(["python3", str(Path(__file__).with_name("voice-fireplace.py"))], check=True)
print("Composed scene.webp (640x384) and listener.png (64x64) from existing LPC art.")
