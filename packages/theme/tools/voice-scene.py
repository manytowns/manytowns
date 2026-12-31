#!/usr/bin/env python3
"""Compose the voice example from the engine's licensed LPC tiles and ULPC people.

    python3 packages/theme/tools/voice-scene.py --sprites assets/universal-lpc-generator

Needs Pillow, the installed workspace tools, and an original ULPC checkout.
The hearth's stone, the letter and the light are drawn here. No image generator is used.
Voices, obstacles and marks follow SPEAKER_POINTS and OBSTACLES in about-voice-world.ts.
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
parser.add_argument("--bounds", action="store_true",
                    help="print what each thing covers, for OBSTACLES in about-voice-world.ts")
args = parser.parse_args()
parts = args.sprites / "spritesheets"
used_layers: dict[str, str] = {}


WALK, SIT = ("walk", 0), ("sit", 2)
NORTH, WEST, SOUTH, EAST = range(4)


def person(layers: list[str], direction: int = SOUTH, pose: tuple[str, int] = WALK) -> Image.Image:
    """One figure from its layers, feet on the bottom edge. SIT is the pose for a chair."""
    move, column = pose
    figure = Image.new("RGBA", (64, 64))
    for layer in layers:
        name = layer.replace("{move}", move)
        raw = (parts / name).read_bytes()
        used_layers[name] = hashlib.sha256(raw).hexdigest()
        image = Image.open(parts / name).convert("RGBA")
        figure.alpha_composite(image.crop((column * 64, direction * 64, column * 64 + 64, direction * 64 + 64)))
    bottom = figure.getbbox()[3]
    grounded = Image.new("RGBA", (64, 64))
    if move == "walk":
        ImageDraw.Draw(grounded).ellipse((22, 59, 45, 63), fill=SHADOW)
    grounded.alpha_composite(figure, (0, 64 - bottom))
    return grounded


def dressed(kind: str, skin: str, shirt: str, hair: str, *more: str, legs: str = "charcoal") -> list[str]:
    fit = "thin" if kind == "female" else kind
    return [
        f"body/bodies/{kind}/{{move}}/{skin}.png",
        f"head/heads/human/{kind}/{{move}}/{skin}.png",
        "eyes/human/adult/default/{move}/brown.png",
        f"legs/pants/{fit}/{{move}}/{legs}.png",
        f"feet/shoes/basic/{fit}/{{move}}/brown.png",
        f"torso/clothes/longsleeve/longsleeve/{kind}/{{move}}/{shirt}.png",
        *more,
        f"hair/{hair}.png",
    ]


SHADOW = (42, 23, 34, 120)
DARK = (42, 23, 34, 255)


def fireplace(brick: Image.Image, fire: Image.Image) -> Image.Image:
    """A hearth as tall as a person, 72 by 112: the chimney breast stands before the wall.

    The packs' hearths come up to a person's knee. The masonry is the engine's own wall tile and
    the fire its campfire; the mantel, the stone surround and the opening are drawn here.
    """
    stone, stone_light, stone_dark = (155, 148, 141, 255), (194, 184, 170, 255), (107, 100, 104, 255)
    wood, wood_light, wood_dark = (112, 62, 47, 255), (158, 95, 62, 255), (71, 38, 42, 255)
    out = Image.new("RGBA", (72, 112))
    d = ImageDraw.Draw(out)
    d.rectangle((68, 58, 71, 107), fill=SHADOW)
    d.rectangle((60, 0, 63, 49), fill=SHADOW)
    for x in range(12, 60, 32):
        for y in range(0, 60, 32):
            out.paste(brick.crop((0, 0, min(32, 60 - x), 32)), (x, y))
    d.line((12, 0, 12, 50), fill=DARK)
    d.line((59, 0, 59, 50), fill=DARK)
    # The surround: one block a step, light on top and dark below.
    d.rectangle((4, 56, 67, 105), fill=DARK)
    for side in (5, 53):
        for y in range(57, 105, 12):
            d.rectangle((side, y, side + 13, y + 10), fill=stone)
            d.line((side, y, side + 13, y), fill=stone_light)
            d.line((side, y + 10, side + 13, y + 10), fill=stone_dark)
    for x, w in ((19, 10), (30, 11), (42, 10)):
        d.rectangle((x, 57, x + w, 67), fill=stone)
        d.line((x, 57, x + w, 57), fill=stone_light)
        d.line((x, 67, x + w, 67), fill=stone_dark)
    # The opening, soot at the back and a warm floor.
    d.rectangle((19, 69, 52, 105), fill=(28, 19, 27, 255))
    d.rectangle((22, 72, 49, 97), fill=(50, 28, 31, 255))
    d.rectangle((19, 98, 52, 105), fill=(88, 46, 38, 255))
    flame = fire.crop(fire.getbbox())
    flame = flame.crop((0, max(0, flame.height - 34), flame.width, flame.height))
    out.alpha_composite(flame, (36 - flame.width // 2, 104 - flame.height))
    # The mantel, seen from above and in front, and what stands on it.
    d.rectangle((0, 46, 71, 56), fill=DARK)
    d.rectangle((1, 47, 70, 51), fill=wood_light)
    d.rectangle((1, 52, 70, 55), fill=wood)
    d.line((1, 55, 70, 55), fill=wood_dark)
    for x in (9, 27, 44, 61):
        d.line((x, 49, x + 6, 49), fill=wood)
    # A stone slab keeps sparks off the boards.
    d.rectangle((0, 104, 71, 111), fill=DARK)
    d.rectangle((1, 105, 70, 108), fill=stone_light)
    d.rectangle((1, 109, 70, 110), fill=stone_dark)
    for x in (18, 36, 54):
        d.line((x, 105, x, 110), fill=stone_dark)
    return out


def lit(scene: Image.Image, lights: list[tuple[int, int, int, float]]) -> Image.Image:
    """Evening: both places a little dimmer and cooler, with warm pools where a flame is."""
    width, height = scene.size
    source, out = scene.convert("RGB"), Image.new("RGB", scene.size)
    get, put = source.load(), out.load()
    for y in range(height):
        for x in range(width):
            indoors = in_hall(x, y)
            ambient = (0.80, 0.75, 0.80) if indoors else (0.76, 0.79, 0.90)
            glow = 0.0
            for lx, ly, radius, strength in lights:
                if in_hall(lx, ly) != indoors:
                    continue
                far = ((x - lx) ** 2 + ((y - ly) * 1.25) ** 2) ** 0.5 / radius
                if far < 1:
                    glow += strength * (1 - far * far) ** 2
            # Whole steps, so a pool of light stays pixel art.
            glow = round(min(glow, 1) * 12) / 12
            put[x, y] = tuple(
                min(255, round(value * (ambient[i] + glow * (1.10, 0.98, 0.80)[i] * 0.42)))
                for i, value in enumerate(get[x, y])
            )
    return out


# The hall's timber frame. Outdoors is all round it.
WALL_WEST, WALL_NORTH, WALL_EAST, WALL_SOUTH = 21, 17, 331, 367


def in_hall(x: int, y: int) -> bool:
    return WALL_WEST <= x < WALL_EAST and WALL_NORTH <= y < WALL_SOUTH


# Who is in the picture. Where each one's feet are is where the voice comes from.
SPEAKERS = {
    "hall": (176, 156),
    "volunteer-left": (112, 203),
    "volunteer-right": (240, 203),
    "reader": (512, 196),
    "friend": (554, 210),
}

with tempfile.TemporaryDirectory(prefix="voice-art-") as temporary:
    scratch = Path(temporary)
    subprocess.run([str(ROOT / "packages/api/node_modules/.bin/tsx"),
                    str(Path(__file__).with_suffix(".mts")), str(scratch)], check=True)
    for name in ("hall", "yard", "brick"):
        subprocess.run(["python3", str(ROOT / "packages/wa-maps/tools/render-preview.py"),
                        str(scratch / f"{name}.tmj"), str(scratch / f"{name}.png"), "1"], check=True)
    metadata = json.loads((scratch / "metadata.json").read_text())
    atlas_cache: dict[str, Image.Image] = {}
    used_packs: set[str] = set()

    def prop(name: str) -> Image.Image:
        prefab = metadata["props"][name]
        pack = prefab["pack"]
        used_packs.add(pack)
        if pack not in atlas_cache:
            atlas_cache[pack] = Image.open(scratch / "tilesets" / f"{pack}.png").convert("RGBA")
        sprite = Image.new("RGBA", (prefab["w"] * 32, prefab["h"] * 32))
        for y in range(prefab["h"]):
            for x in range(prefab["w"]):
                left, top = (prefab["x"] + x) * 34 + 1, (prefab["y"] + y) * 34 + 1
                sprite.alpha_composite(atlas_cache[pack].crop((left, top, left + 32, top + 32)), (x * 32, y * 32))
        return sprite

    scene = Image.open(scratch / "yard.png").convert("RGBA")
    hall = Image.open(scratch / "hall.png").convert("RGBA")
    # The room's own way out is in the south wall. The boards and the wall run on there.
    hall.paste(hall.crop((32, 288, 96, 384)), (128, 288))
    hall.paste(hall.crop((32, 288, 64, 384)), (192, 288))
    scene.alpha_composite(hall.crop((WALL_WEST, WALL_NORTH, WALL_EAST, WALL_SOUTH)), (WALL_WEST, WALL_NORTH))
    # The house stands on the ground: a shadow along its south and east sides.
    ground = Image.new("RGBA", scene.size)
    ImageDraw.Draw(ground).rectangle((25, 367, WALL_EAST + 5, 372), fill=SHADOW)
    ImageDraw.Draw(ground).rectangle((WALL_EAST, 24, WALL_EAST + 5, 366), fill=SHADOW)
    scene.alpha_composite(ground)
    # The doorway: the hall's boards run through it, to a dark edge where the path begins.
    scene.paste(hall.crop((288, 256, 300, 320)), (320, 256))
    ImageDraw.Draw(scene).line((WALL_EAST, 256, WALL_EAST, 319), fill=DARK)

    brick = Image.open(scratch / "brick.png").convert("RGBA").crop((64, 40, 96, 72))
    letter = Image.new("RGBA", (12, 9))
    ImageDraw.Draw(letter).rectangle((0, 0, 11, 8), fill=DARK)
    ImageDraw.Draw(letter).rectangle((1, 1, 10, 7), fill=(233, 222, 197, 255))
    ImageDraw.Draw(letter).line((3, 3, 8, 3), fill=(150, 136, 128, 255))
    ImageDraw.Draw(letter).point([(5, 6), (6, 6), (5, 5), (6, 5)], fill=(170, 52, 48, 255))

    speaker = dressed("female", "light", "forest", "lob/adult/{move}/ginger", "torso/aprons/apron_full/female/{move}/tan.png")
    left = dressed("male", "bronze", "white", "plain/adult/{move}/black", "torso/aprons/suspenders/male/{move}/brown.png", "beards/beard/trimmed/{move}/black.png", legs="brown")
    right = dressed("female", "brown", "rose", "bob/adult/{move}/dark_gray", "torso/aprons/overalls/female/{move}/slate.png")
    reader = dressed("female", "bronze", "blue", "long/adult/{move}/black", legs="brown")
    friend = dressed("male", "light", "red", "messy1/adult/{move}/sandy", "torso/clothes/vest_open/male/{move}/walnut.png")

    # Hung on the wall or lying flat: under everything that stands.
    for name, x, y in [
        ("BRASS_SCONCE_LIT", 112, 38),
        ("PAINTING_HARBOR", 144, 36),
        ("BRASS_SCONCE_LIT", 208, 38),
    ]:
        scene.alpha_composite(prop(name), (x, y))

    hearth = fireplace(brick, prop("CAMPFIRE_G"))
    for name, x in [("TABLE_CANDLE_LIT_A", 0), ("POT_BLUE_TALL_A", 40)]:
        keepsake = prop(name)
        box = keepsake.getbbox()
        hearth.alpha_composite(keepsake.crop(box), (x + 6, 50 - (box[3] - box[1])))

    # Everything that stands, by the row of its feet: (sprite, left, bottom, lift).
    # A lifted thing stands on a table and is drawn with it.
    standing: list[tuple[Image.Image, int, int, int]] = [
        (hearth, 36, 134, 0),
        (prop("STACKED_FIREWOOD_A"), 106, 128, 0),
        (prop("GRANDFATHER_CLOCK"), 226, 126, 0),
        (prop("HOME_FURNISHING_BOOKCASE1_FULL"), 256, 128, 0),
        (prop("PLANK_CHAIR_E"), 96, 206, 0),
        (prop("PLANK_CHAIR_W"), 224, 206, 0),
        (prop("COMMAND_TABLE_S"), 128, 224, 0),
        (prop("PLANK_STOOL"), 146, 254, 0),
        (prop("PLANK_STOOL"), 190, 256, 0),
        (prop("SAWHORSES"), 34, 338, 0),
        (prop("TOOLBOX"), 92, 344, 0),
        (prop("POT_FERN_BLUE_WHITE"), 286, 350, 0),
        # Outdoors.
        (prop("RED_APPLE_TREE"), 528, 172, 0),
        (prop("SHRUB_T"), 336, 74, 0),
        (prop("SHRUB_W"), 428, 82, 0),
        (prop("IRON_STREET_LAMP_LIT"), 352, 236, 0),
        (prop("WOOD_BENCH"), 480, 192, 0),
        (prop("WOODEN_HANDCART_D"), 540, 352, 0),
        (prop("SACK_OAK_C"), 480, 352, 0),
        (prop("SHRUB_AN"), 338, 122, 0),
        (prop("FLOWERING_PLANT_M"), 336, 150, 0),
        (prop("SHRUB_AD"), 336, 352, 0),
        (prop("FLOWERING_PLANT_R"), 362, 360, 0),
        (prop("FLOWERING_PLANT_Y"), 592, 190, 0),
        (prop("FLOWERING_PLANT_M"), 600, 132, 0),
        (person(speaker), SPEAKERS["hall"][0] - 32, SPEAKERS["hall"][1], 0),
        (person(left, EAST, SIT), SPEAKERS["volunteer-left"][0] - 32, 207, 0),
        (person(right, WEST, SIT), SPEAKERS["volunteer-right"][0] - 32, 207, 0),
        (person(reader, SOUTH, SIT), SPEAKERS["reader"][0] - 32, 197, 0),
        (letter, SPEAKERS["reader"][0] - 6, 198, 18),
        (person(friend, WEST), SPEAKERS["friend"][0] - 32, SPEAKERS["friend"][1], 0),
    ]
    for sprite, x, bottom, lift in sorted(standing, key=lambda thing: thing[2]):
        scene.alpha_composite(sprite, (x, bottom - sprite.height - lift))
        if args.bounds and not lift:
            box = sprite.getchannel("A").point(lambda a: 255 * (a > 130)).getbbox()
            print([x + box[0], bottom - sprite.height + box[1], box[2] - box[0], box[3] - box[1]])
    scene = lit(scene, [
        (72, 128, 150, 1.0),
        (128, 60, 74, 0.6),
        (224, 60, 74, 0.6),
        (176, 190, 110, 0.55),
        (368, 160, 60, 0.7),
        (368, 236, 120, 0.9),
    ])

    listener = person(dressed("male", "olive", "teal", "plain/adult/{move}/light_brown"))
    OUT.mkdir(exist_ok=True)
    scene.save(OUT / "scene.webp", lossless=True, method=6)
    listener.save(OUT / "listener.png")

records = list(csv.DictReader((args.sprites / "CREDITS.csv").open()))
selected = []
for name, digest in sorted(used_layers.items()):
    original = name.replace("/walk/", "/").replace("/sit/", "/")
    record = next((row for row in records if row["filename"].replace("${head}", "adult")
                   .replace("${expression}", "default").replace(" ", "_") == original), None)
    if record is None:
        raise ValueError(f"Missing source credit for {original}")
    # All three may go into a picture shared under CC BY-SA 4.0.
    offered = [offer.strip() for offer in record["licenses"].split(",")]
    elected = next((name for name in ("CC0", "OGA-BY 3.0", "CC-BY-SA 3.0") if name in offered), None)
    if elected is None:
        raise ValueError(f"{original} is offered only under {offered}")
    selected.append({"file": name, "sha256": digest, "elected": elected, **{k: record[k].strip() for k in
        ["authors", "licenses", "urls"]}})
(OUT / "art-sources.json").write_text(json.dumps({
    "scene": "scene.webp", "listener": "listener.png", "size": [640, 384],
    "listenerFrames": {"front": "listener.png", "north": "listener-north.png", "east": "listener-east.png", "west": "listener-west.png"},
    "path": {"from": [128, 288], "to": [544, 288], "door": [320, 288]},
    "speakers": SPEAKERS,
    "people": selected,
    "tiles": ["lpct-walls", "lpct-floors", "lpct-bricks", "lpct-fence-med", "lpcr-terrain", *sorted(used_packs)],
    "fire": {
        "at": [72, 120], "bounds": [36, 22, 72, 112],
        "changes": "The fireplace is composed here: brick from the LPC wall tiles, the flames of the medieval "
                   "campfire, and a stone surround, hearth slab and mantel drawn for this picture.",
    },
    "drawn": "The fireplace's stone and mantel, the reader's letter, the shadows and the "
             "evening light were drawn for this picture by voice-scene.py.",
}, indent=2) + "\n")
subprocess.run([str(ROOT / "node_modules/.bin/prettier"), "--write",
                str(OUT / "art-sources.json")], check=True)

notices = [
    "lpc-walls/lpc-walls/CREDITS-walls.txt",
    "lpc-floors/lpc-floors/CREDITS-floors.txt",
    "lpc-bricks/lpc-bricks-v6/CREDITS-bricks.txt",
    "lpc-terrains/lpc-terrains/CREDITS-terrain.txt",
    "lpc-containers/container-v4_1/CREDITS-container.txt",
    "lpc-everyday-garden/CREDITS.txt",
    "lpc-flowers-plants-fungi-wood/lpc-flowers-plants-fungi-wood/CREDITS-plants.txt",
    "lpc-medieval-village-decorations/decoration_medieval/CREDITS-decorations-medieval.txt",
    "lpc-revised-everyday/CREDITS.txt",
    "lpc-revised-upstream/Credits.txt",
    "lpc-revised-upstream/Objects/Furniture/Seating/Credits.txt",
    "lpc-revised-upstream/Objects/Small Items/Credits.txt",
    "lpc-revised-upstream/Objects/Wall Items/Credits.txt",
]
artists = sorted({name.strip() for row in selected for name in row["authors"].split(",")})
urls = sorted({url.strip() for row in selected for url in row["urls"].split(",")})
audio_credit = (OUT / "CREDITS.txt").read_text().split("\n\nLPC artwork", 1)[0].rstrip()
credit = [audio_credit, "", "LPC artwork", "",
    "scene.webp, listener.png, listener-north.png, listener-east.png, listener-west.png and listener-walk.png use existing LPC tile and character art.",
    "These images are shared under CC BY-SA 4.0:",
    "https://creativecommons.org/licenses/by-sa/4.0/", "",
    "Changes: original tiles and character layers were cropped and placed at native pixel size;",
    "their layers were composited with small ground shadows and an evening light. The fireplace's stone",
    "and mantel and the letter were drawn for the picture. No image generator was used.",
    "The bookcase is from Home Objects by Jannax, CC0: https://opengameart.org/content/home-objects",
    "This art license does not change the separate CC0 terms of the audio above.", "",
    "Characters: Universal LPC Spritesheet Character Generator.",
    "https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator",
    "Artists: " + ", ".join(artists) + ".", "",
    "Each selected character file, its original license offers, source links and SHA-256 are",
    "retained in art-sources.json, with the offer elected for each: CC0, OGA-BY 3.0 or CC BY-SA 3.0.",
    "Sources:", *urls, "", "Original tile-pack notices follow."]
for notice in notices:
    credit.extend(["", "---- " + notice + " ----", "",
                   (ROOT / "assets/map-sheets/credits" / notice).read_text().strip()])
(OUT / "CREDITS.txt").write_text("\n".join(line.rstrip() for line in "\n".join(credit).splitlines()) + "\n")
subprocess.run(["python3", str(Path(__file__).with_name("voice-door.py"))], check=True)
subprocess.run(["python3", str(Path(__file__).with_name("voice-listener.py")),
                "--sprites", str(args.sprites)], check=True)
print("Composed scene.webp (640x384) and listener.png (64x64) from existing LPC art.")
