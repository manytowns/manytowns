#!/usr/bin/env python3
"""Build the deterministic runtime presentation taxonomy for every compiled prop.

The static collection remains untouched. This tool reads the tracked
compiler manifest and promoted decision ledger, classifies each stable manifest key
into the controlled picker taxonomy, and writes a separate API-consumable artifact.
No source images, model calls, database access, or deployed service are required.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any


PKG = Path(__file__).resolve().parents[1]
DEFAULT_MANIFEST = PKG / "generated/prop-asset-manifest.json"
DEFAULT_DECISIONS = PKG / "markup/prop-candidate-decisions.json"
DEFAULT_AUTHORED_DECISIONS = PKG / "markup/authored-prop-decisions.json"
DEFAULT_DEFINITION = PKG / "markup/prop-presentation-taxonomy.json"
DEFAULT_OVERRIDES = PKG / "markup/prop-presentation-overrides.json"
DEFAULT_OUTPUT = PKG / "generated/prop-presentation-taxonomy.json"

MANIFEST_SCHEMA = "asset-manifest@1"
DECISIONS_SCHEMA = "prop-candidate-decisions@1"
DEFINITION_SCHEMA = "prop-presentation-taxonomy-definition@1"
OVERRIDES_SCHEMA = "prop-presentation-taxonomy-overrides@1"
OUTPUT_SCHEMA = "prop-presentation-taxonomy@1"
INPUT_DIGEST_DOMAIN = "dystopia/world-prop-presentation-input/v1"
SEMANTIC_INPUT_DIGEST_DOMAIN = "dystopia/world-prop-presentation-semantic-input/v1"
ASSIGNMENT_DIGEST_DOMAIN = "dystopia/world-prop-presentation-assignment/v1"

CATEGORY_RE = re.compile(r"^mt-[a-z0-9]+(?:-[a-z0-9]+)*$")
MANIFEST_KEY_RE = re.compile(r"^mt:[a-z0-9]+(?:-[a-z0-9]+)*:[A-Z0-9]+(?:_[A-Z0-9]+)*$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
TAG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
PREFAB_NAME_RE = re.compile(r"^[A-Z0-9]+(?:_[A-Z0-9]+)*$")


class TaxonomyError(ValueError):
    """A deterministic taxonomy input or classification failure."""


@dataclass(frozen=True)
class NameRule:
    rule_id: str
    category: str
    score: int
    phrases: tuple[tuple[str, ...], ...]
    tags: tuple[str, ...] = ()


@dataclass(frozen=True)
class CategoryCandidate:
    category: str
    score: int
    rule_id: str
    tags: tuple[str, ...] = ()


@dataclass(frozen=True)
class Classification:
    category: str
    rule_id: str
    tags: tuple[str, ...]
    semantic_input_digest: str


CATEGORY_BASE_TAGS: dict[str, tuple[str, ...]] = {
    "mt-building": ("architecture", "building"),
    "mt-structures": ("shelter", "structure"),
    "mt-furniture": ("decor", "furniture"),
    "mt-storage": ("cargo", "storage"),
    "mt-containers": ("container", "vessel"),
    "mt-workshop": ("equipment", "tool", "workshop"),
    "mt-weapons": ("training", "weapon"),
    "mt-fire-light": ("fire", "light", "lighting"),
    "mt-signs": ("marker", "sign"),
    "mt-town-fixtures": ("civic", "street", "town"),
    "mt-vehicles": ("transport", "vehicle"),
    "mt-trees": ("bush", "shrub", "tree"),
    "mt-plants": ("ground cover", "plant"),
    "mt-terrain": ("ground detail", "terrain"),
    "mt-ruins": ("debris", "ruin", "scrap"),
    "mt-food": ("food",),
}


def phrases(*values: str) -> tuple[tuple[str, ...], ...]:
    return tuple(tuple(value.split("_")) for value in values)


NAME_RULES: tuple[NameRule, ...] = (
    NameRule(
        "name:ruins",
        "mt-ruins",
        310,
        phrases("RUIN", "RUINS", "RUBBLE", "DEBRIS", "SCRAP", "SALVAGE"),
    ),
    NameRule(
        "name:structural-ruin",
        "mt-ruins",
        306,
        phrases(
            "BORKEN_FLOORBOARDS",
            "BROKEN_FLOORBOARDS",
            "CRACKED_FLOORBOARDS",
            "DAMAGED_FLOOR",
            "FLOOR_CRACK",
            "BROKEN_FLOOR",
            "RUINED_FLOOR",
        ),
    ),
    NameRule(
        "name:fire-light",
        "mt-fire-light",
        300,
        phrases(
            "CAMPFIRE",
            "BRAZIER",
            "TORCH",
            "LANTERN",
            "LAMP",
            "HEARTH",
            "FIREPLACE",
            "FLAME",
            "STOVE",
            "STOVETOP",
            "OVEN",
            "HEATER",
            "CANDLE",
            "COOKING_FIRE",
            "BURN_BARREL",
            "STRING_LIGHTS",
        ),
    ),
    NameRule(
        "name:fuel-vessel",
        "mt-containers",
        300,
        phrases("LAMP_OIL"),
        ("fuel", "oil"),
    ),
    NameRule(
        "name:town-fixture",
        "mt-town-fixtures",
        295,
        phrases(
            "TRASH_BIN",
            "WASTE_CONTAINER",
            "TRAFFIC_CONE",
            "TRAFFIC_CONTROL",
            "FOUNTAIN",
            "WELL",
            "CLOTHESLINE",
            "LAUNDRY",
            "GIBBET",
            "GUILLOTINE",
            "STOCKS",
            "SCARECROW",
        ),
    ),
    NameRule(
        "name:artwork",
        "mt-furniture",
        282,
        phrases("PAINTING", "PAINTINGS", "PORTRAIT", "PAPERS"),
    ),
    NameRule(
        "name:displayed-weapon",
        "mt-weapons",
        298,
        phrases(
            "WALL_AXE",
            "WALL_BOW",
            "WALL_BOW2",
            "WALL_SHIELD",
            "WALL_SWORD",
            "WALLSWORD",
            "SPEARBOX",
            "SWORDBOX",
        ),
        ("display",),
    ),
    NameRule(
        "name:structure",
        "mt-structures",
        296,
        phrases(
            "TENT",
            "MARKET_STALL",
            "STALL_FRAME",
            "STORAGE_SHED",
            "SHED",
            "ROOF",
            "OUTHOUSE",
        ),
    ),
    NameRule(
        "name:building-piece",
        "mt-building",
        290,
        phrases(
            "DOOR",
            "WINDOW",
            "COLUMN",
            "PILLAR",
            "WALL",
            "FLOOR",
            "CANOPY",
            "OVERHANG",
            "WOODEN_FRAME",
            "BRIDGE",
            "FRAMED_HOLE",
        ),
    ),
    NameRule(
        "name:sign-marker",
        "mt-signs",
        285,
        phrases(
            "SIGN",
            "SIGNPOST",
            "BANNER",
            "FLAG",
            "MARKER",
            "GRAVE",
            "MEMORIAL",
            "MONUMENT",
            "SARCOPHAGUS",
            "SHOP_SIGN",
        ),
    ),
    NameRule(
        "name:vehicle",
        "mt-vehicles",
        280,
        phrases(
            "CAR",
            "CART",
            "WAGON",
            "WHEEL",
            "TIRE",
            "TIRES",
            "TYRE",
            "VEHICLE",
            "HANDCART",
            "HUB_CAP",
        ),
    ),
    NameRule(
        "name:weapon-training",
        "mt-weapons",
        278,
        phrases(
            "BOW",
            "CROSSBOW",
            "ARROW",
            "SPEAR",
            "SWORD",
            "WEAPON",
            "ARCHERY",
            "TARGET",
            "ARMOR",
            "ARMOUR",
            "SHIELD",
            "THROWING_AXE",
            "ARROWS",
            "GUN_RACK",
            "AMMO_CRATES",
            "AMMO_BOX",
        ),
    ),
    NameRule(
        "name:workshop-tool",
        "mt-workshop",
        276,
        phrases(
            "BLACKSMITH",
            "ANVIL",
            "TOOLS",
            "TOOL",
            "WORKBENCH",
            "HANDSAW",
            "WOODSAW",
            "SAW",
            "SLEDGEHAMMER",
            "HAMMER",
            "HOE",
            "RAKE",
            "SHOVEL",
            "PITCHFORK",
            "PITCKFORK",
            "SPLITTING_AXE",
            "ALCHEMY",
            "KNIVES",
            "TOOLBOX",
            "UNFINISHED_BLADES",
            "BLADES",
            "CHURN",
            "CRANK",
        ),
    ),
    NameRule(
        "name:storage",
        "mt-storage",
        274,
        phrases(
            "BARREL",
            "CRATE",
            "CHEST",
            "SACK",
            "BASKET",
            "HAY_BALE",
            "HAY_PILE",
            "FIREWOOD",
            "STORAGE_PILE",
            "CARGO",
            "BARRELSTACK",
            "SACKSTACK",
        ),
    ),
    NameRule(
        "name:alchemy-vessel",
        "mt-containers",
        284,
        phrases("FLASK", "ALEMBIC", "RETORT"),
        ("alchemy", "glass"),
    ),
    NameRule(
        "name:container-vessel",
        "mt-containers",
        272,
        phrases(
            "BOTTLE",
            "BOTTLES",
            "POT",
            "BUCKET",
            "CAULDRON",
            "BOWL",
            "PLATE",
            "VESSEL",
            "CUP",
            "MUG",
            "GOBLET",
            "JAR",
            "JUG",
            "PITCHER",
            "KETTLE",
            "TUMBLER",
            "STILL",
            "PAN",
            "TUB",
            "MILKCAN",
            "GRAVYBOAT",
            "TEAPOT",
            "LADLE",
            "CAN",
            "FANCYBOWL",
            "PLATESTACK",
            "PLATTER",
            "WATERBOX",
            "POTION",
        ),
    ),
    NameRule(
        "name:furniture-decor",
        "mt-furniture",
        270,
        phrases(
            "BED",
            "CHAIR",
            "BENCH",
            "TABLE",
            "DESK",
            "COUNTER",
            "SHELF",
            "SHELVES",
            "BOOKCASE",
            "CABINET",
            "WARDROBE",
            "DRESSER",
            "CURTAIN",
            "DRAPE",
            "RUG",
            "CARPET",
            "STATUE",
            "FURNISHING",
            "DECOR",
            "CLOTH_DISPLAY",
            "HOUSEHOLD",
            "PIANO",
            "BOOKSHELF",
            "COUNTERTOP",
            "BOOKCASE1",
            "BOOKCASE2",
            "HALFBOOKCASE",
            "ENDTABLE",
            "WRITINGDESK",
        ),
    ),
    NameRule(
        "name:tree-bush",
        "mt-trees",
        268,
        phrases(
            "TREE",
            "DEADTREE",
            "CONIFER",
            "SHRUB",
            "BUSH",
            "STUMP",
            "DEADWOOD",
            "FALLEN_TREE",
            "FALLEN_LOG",
            "OAK",
            "ELM",
            "PALM_TREE",
        ),
    ),
    NameRule(
        "name:plant-ground-cover",
        "mt-plants",
        266,
        phrases(
            "PLANT",
            "PLANTS",
            "FLOWER",
            "FLOWERS",
            "FLOWERING",
            "FLOWERBOX",
            "GRASS",
            "REED",
            "VINE",
            "VINES",
            "FUNGUS",
            "MUSHROOM",
            "MUSHROOMS",
            "CACTUS",
            "SUCCULENT",
            "GROUND_COVER",
            "POTTED_PLANT",
        ),
    ),
    NameRule(
        "name:terrain-detail",
        "mt-terrain",
        250,
        phrases(
            "ROCK",
            "SAND",
            "DUNE",
            "PUDDLE",
            "BONE",
            "SKULL",
            "FEATHER",
            "CRATER",
            "FLAGSTONE",
            "GROUND_DETAIL",
            "NATURAL_PROP",
        ),
    ),
)


EXACT_NAME_CATEGORIES: dict[str, tuple[str, tuple[str, ...]]] = {
    "BASKET_LAUNDRY": ("mt-storage", ("basket", "laundry")),
    "BOX_CARDBOARD_OPEN": ("mt-storage", ("box", "cardboard", "open")),
    "HANGING_PANS": ("mt-containers", ("hanging", "kitchen", "pan")),
    "JARS_COLORED": ("mt-containers", ("jar", "kitchen")),
    "GREEN_APPLE_TREE": ("mt-trees", ("apple", "fruit", "orchard")),
    "RED_APPLE_TREE": ("mt-trees", ("apple", "fruit", "orchard")),
    "YOUNG_APPLE_TREE": ("mt-trees", ("apple", "fruit", "orchard")),
    "YELLOW_PEAR_TREE": ("mt-trees", ("pear", "fruit", "orchard")),
    "CARROT_CROP": ("mt-plants", ("carrot", "crop", "garden", "vegetable")),
    "GREEN_BEAN_CROP": ("mt-plants", ("bean", "crop", "garden", "vegetable")),
    "GREEN_CABBAGE_CROP": ("mt-plants", ("cabbage", "crop", "garden", "vegetable")),
    "PUMPKIN_CROP": ("mt-plants", ("pumpkin", "crop", "garden", "vegetable")),
    "TOMATO_CROP": ("mt-plants", ("tomato", "crop", "garden", "vegetable")),
    "CHICKEN_BACK": ("mt-town-fixtures", ("animal", "bird", "chicken", "farm")),
    "CHICKEN_FRONT": ("mt-town-fixtures", ("animal", "bird", "chicken", "farm")),
    "CHICKEN_LEFT": ("mt-town-fixtures", ("animal", "bird", "chicken", "farm")),
    "CHICKEN_PECKING_LEFT_A": ("mt-town-fixtures", ("animal", "bird", "chicken", "farm")),
    "CHICKEN_PECKING_LEFT_B": ("mt-town-fixtures", ("animal", "bird", "chicken", "farm")),
    "CHICKEN_PECKING_RIGHT_A": ("mt-town-fixtures", ("animal", "bird", "chicken", "farm")),
    "CHICKEN_PECKING_RIGHT_B": ("mt-town-fixtures", ("animal", "bird", "chicken", "farm")),
    "CHICKEN_RIGHT": ("mt-town-fixtures", ("animal", "bird", "chicken", "farm")),
    "SKEP_BEEHIVE": ("mt-town-fixtures", ("bees", "beehive", "farm", "garden")),
    "ROWING_BOAT_ON_WATER_LEFT": ("mt-vehicles", ("boat", "water")),
    "ROWING_BOAT_ON_WATER_RIGHT": ("mt-vehicles", ("boat", "water")),
    "PLANTER_TREE": ("mt-plants", ("planter", "potted", "tree")),
    "PLANTER_FERN": ("mt-plants", ("fern", "planter", "potted")),
    "PLANT_POT_BLUE": ("mt-plants", ("potted",)),
    "POT_FERN_BLUE_WHITE": ("mt-plants", ("fern", "potted")),
    "POT_TREE_BLUE_WHITE": ("mt-plants", ("potted", "tree")),
    "BOUQUET_BLUE": ("mt-plants", ("bouquet", "flower")),
    "BOUQUET_ORANGE": ("mt-plants", ("bouquet", "flower")),
    "BOUQUET_PINK": ("mt-plants", ("bouquet", "flower")),
    "BOUQUET_RED": ("mt-plants", ("bouquet", "flower")),
    "SOUP_TUREEN": ("mt-containers", ("dish", "tureen")),
    "WALL_MIRROR_WIDE": ("mt-furniture", ("mirror", "wall")),
    "WINE_BOTTLE": ("mt-food", ("bottle", "drink", "wine")),
    "WINE_GLASS": ("mt-food", ("drink", "glass", "wine")),
    "BRASS_SCONCE_LIT": ("mt-fire-light", ("brass", "lit", "sconce", "wall")),
    "BRASS_SCONCE_UNLIT": ("mt-fire-light", ("brass", "sconce", "unlit", "wall")),
    "CANDLESTICK_LIT": ("mt-fire-light", ("candlestick", "lit")),
    "CARPENTER_BENCH": ("mt-workshop", ("bench", "carpenter", "workbench")),
    "FALLEN_BEAMS": ("mt-ruins", ("beam", "roof", "rubble", "timber")),
    "FALLEN_BEAMS_SMALL": ("mt-ruins", ("beam", "rubble", "small", "timber")),
    "FALLEN_STONE": ("mt-ruins", ("rubble", "stone")),
    "FALLEN_STONE_BLOCKS": ("mt-ruins", ("block", "rubble", "stone")),
    "FALLEN_STONE_LARGE": ("mt-ruins", ("large", "rubble", "stone")),
    "FALLEN_STONE_SMALL": ("mt-ruins", ("rubble", "small", "stone")),
    "FLOOR_LAMP_WARM": ("mt-fire-light", ("floor", "lamp", "warm")),
    "HAY_PILE_PITCHFORK": ("mt-storage", ("hay", "pitchfork")),
    "FLOOR_PUDDLE": ("mt-terrain", ("floor", "puddle", "water")),
    "FLOOR_PUDDLE_SMALL": ("mt-terrain", ("floor", "puddle", "small", "water")),
    "FLOOR_WEEDS": ("mt-plants", ("floor", "moss", "weeds")),
    "IVY_WALL": ("mt-plants", ("ivy", "vine", "wall")),
    "IVY_WALL_LOW": ("mt-plants", ("ivy", "vine", "wall")),
    "IVY_WALL_TALL": ("mt-plants", ("ivy", "vine", "wall")),
    "MARKET_HANGING_SHEILD_TOWER": ("mt-signs", ("market", "shop", "shield")),
    "MARKET_POST_GREEN": ("mt-town-fixtures", ("market", "post", "vendor")),
    "ROUND_CLOCK_FACE": ("mt-town-fixtures", ("civic", "clock")),
    "SMITH_BENCH": ("mt-workshop", ("bench", "smith", "workbench")),
    "STONE_OBELISK_PILLAR": ("mt-signs", ("monument", "obelisk", "stone")),
    "FLOOR_JACK": ("mt-workshop", ("garage", "jack", "tool")),
    "WELDING_BOTTLES": ("mt-workshop", ("bottles", "garage", "welding")),
    **{
        f"STEEL_SHELF{stock}{state}": ("mt-storage", ("shelf", "steel", "storage"))
        for stock in ("", "_STOCKED")
        for state in ("", "_PATCHED", "_RUINED")
    },
    "WALL_CUPBOARD": ("mt-furniture", ("cupboard", "kitchen", "wall")),
    "WALL_CUPBOARD_OPEN": ("mt-furniture", ("cupboard", "kitchen", "wall")),
    "WALL_CUPBOARD_PATCHED": ("mt-furniture", ("cupboard", "kitchen", "wall")),
    "WALL_CUPBOARD_RUINED": ("mt-furniture", ("cupboard", "kitchen", "wall")),
    "WALL_MIRROR": ("mt-furniture", ("bathroom", "mirror", "wall")),
    "WALL_MIRROR_PATCHED": ("mt-furniture", ("bathroom", "mirror", "wall")),
    "WALL_MIRROR_RUINED": ("mt-furniture", ("bathroom", "mirror", "wall")),
    "WALL_MIRROR_OVAL": ("mt-furniture", ("mirror", "oval", "wall")),
    "WALL_SCONCE_LIT": ("mt-fire-light", ("lit", "sconce", "wall")),
    "WOOD_STOOL_A": ("mt-furniture", ("market", "seating", "stool")),
}


NAMESPACE_CATEGORIES: dict[str, tuple[str, int, str]] = {
    "trees-dead": ("mt-trees", 330, "namespace:legacy-trees"),
    "rocks": ("mt-terrain", 330, "namespace:legacy-rocks"),
    "cars": ("mt-vehicles", 330, "namespace:legacy-cars"),
    "doors": ("mt-building", 330, "namespace:legacy-doors"),
    "windows": ("mt-building", 80, "namespace:legacy-windows-fallback"),
    "reviewed-ruins": ("mt-ruins", 330, "namespace:reviewed-ruins"),
    "reviewed-conifers": ("mt-trees", 330, "namespace:reviewed-conifers"),
    "reviewed-modern-sign-poles": ("mt-signs", 330, "namespace:modern-sign-poles"),
    "reviewed-modern-tires": ("mt-vehicles", 330, "namespace:modern-tires"),
    "reviewed-modern-traffic-cones": (
        "mt-town-fixtures",
        330,
        "namespace:modern-traffic-cones",
    ),
    "reviewed-modern-trash-bins": (
        "mt-town-fixtures",
        330,
        "namespace:modern-trash-bins",
    ),
    "signposts": ("mt-signs", 90, "namespace:legacy-signposts-fallback"),
    "beach-desert": ("mt-terrain", 80, "namespace:legacy-beach-desert-fallback"),
    "containers": ("mt-containers", 70, "namespace:legacy-containers-fallback"),
    "reviewed-interior": ("mt-furniture", 70, "namespace:interior-fallback"),
    "reviewed-home-objects": ("mt-furniture", 70, "namespace:home-objects-fallback"),
    "reviewed-city-inside": ("mt-furniture", 70, "namespace:city-inside-fallback"),
    "reviewed-city-outside": (
        "mt-town-fixtures",
        70,
        "namespace:city-outside-fallback",
    ),
    "reviewed-plants-wood": ("mt-plants", 70, "namespace:plants-wood-fallback"),
}


ROLE_CATEGORIES: dict[str, tuple[str, int]] = {
    "architecture": ("mt-building", 245),
    "architectural-ornament": ("mt-building", 220),
    "column": ("mt-building", 245),
    "door": ("mt-building", 245),
    "roof-section": ("mt-structures", 245),
    "stall": ("mt-structures", 235),
    "market-stall": ("mt-structures", 235),
    "storage-shed": ("mt-structures", 250),
    "wooden-frame": ("mt-building", 210),
    "curtain": ("mt-furniture", 245),
    "decor": ("mt-furniture", 210),
    "furnishing": ("mt-furniture", 110),
    "home-furnishing": ("mt-furniture", 180),
    "interior-furnishing": ("mt-furniture", 180),
    "interior-fixture": ("mt-furniture", 120),
    "seating": ("mt-furniture", 180),
    "surface": ("mt-furniture", 180),
    "cloth-display": ("mt-furniture", 220),
    "storage": ("mt-storage", 235),
    "barrel": ("mt-storage", 245),
    "farm-storage": ("mt-storage", 230),
    "hay-bale": ("mt-storage", 245),
    "firewood": ("mt-storage", 245),
    "cauldron": ("mt-containers", 245),
    "blacksmithing": ("mt-workshop", 250),
    "hand-tool": ("mt-workshop", 240),
    "archery": ("mt-weapons", 250),
    "campfire": ("mt-fire-light", 255),
    "hearth": ("mt-fire-light", 250),
    "lantern": ("mt-fire-light", 250),
    "banner": ("mt-signs", 245),
    "banner-or-sign": ("mt-signs", 230),
    "grave-marker": ("mt-signs", 250),
    "marker": ("mt-signs", 230),
    "memorial": ("mt-signs", 230),
    "monument": ("mt-signs", 230),
    "sarcophagus": ("mt-signs", 230),
    "shop-sign": ("mt-signs", 250),
    "sign-support": ("mt-signs", 240),
    "wayfinding": ("mt-signs", 245),
    "civic-fixture": ("mt-town-fixtures", 230),
    "fountain": ("mt-town-fixtures", 245),
    "road-safety": ("mt-town-fixtures", 245),
    "street-furnishing": ("mt-town-fixtures", 220),
    "traffic-control": ("mt-town-fixtures", 245),
    "waste-container": ("mt-town-fixtures", 250),
    "well": ("mt-town-fixtures", 245),
    "cart": ("mt-vehicles", 250),
    "vehicle-part": ("mt-vehicles", 250),
    "conifer": ("mt-trees", 250),
    "deadwood": ("mt-trees", 240),
    "shrub": ("mt-trees", 245),
    "tree": ("mt-trees", 250),
    "tree-or-shrub": ("mt-trees", 230),
    "flower": ("mt-plants", 250),
    "fungus-or-vine": ("mt-plants", 240),
    "ground-cover": ("mt-plants", 250),
    "vegetation": ("mt-plants", 180),
    "natural-prop": ("mt-terrain", 190),
    "debris": ("mt-ruins", 260),
    "ruin": ("mt-ruins", 260),
    "salvage": ("mt-ruins", 250),
    # A bowl of soup is food first, whatever its name has in it.
    "food": ("mt-food", 320),
}


ROLE_TAGS: dict[str, tuple[str, ...]] = {
    "agricultural": ("agriculture", "farm"),
    "archery": ("archery", "range"),
    "architectural-ornament": ("architectural", "ornament"),
    "architecture": ("architecture",),
    "banner": ("banner",),
    "banner-or-sign": ("banner", "sign"),
    "barrel": ("barrel",),
    "blacksmithing": ("blacksmith", "smithing", "workshop"),
    "camp": ("camp",),
    "camp-fixture": ("camp",),
    "campfire": ("camp", "campfire"),
    "cart": ("cart",),
    "cauldron": ("cauldron",),
    "civic-fixture": ("civic",),
    "cloth-display": ("cloth", "display"),
    "column": ("column",),
    "conifer": ("conifer",),
    "curtain": ("curtain",),
    "deadwood": ("deadwood",),
    "debris": ("debris",),
    "decor": ("decor",),
    "door": ("door",),
    "farm-furnishing": ("farm",),
    "farm-storage": ("farm", "storage"),
    "firewood": ("firewood",),
    "flower": ("flower",),
    "food": ("food",),
    "fountain": ("fountain",),
    "fungus-or-vine": ("fungus", "vine"),
    "furnishing": ("furniture",),
    "grave-marker": ("cemetery", "grave", "marker"),
    "ground-cover": ("ground cover",),
    "hand-tool": ("hand tool",),
    "hanging-fixture": ("hanging",),
    "hay-bale": ("hay",),
    "hearth": ("hearth",),
    "home-furnishing": ("furniture", "home"),
    "household": ("household",),
    "interior-fixture": ("interior",),
    "interior-furnishing": ("furniture", "interior"),
    "lantern": ("lantern",),
    "marker": ("marker",),
    "market": ("market",),
    "market-counter": ("counter", "market"),
    "market-fixture": ("market",),
    "market-stall": ("market", "stall"),
    "memorial": ("memorial",),
    "monument": ("monument",),
    "natural-prop": ("natural",),
    "post": ("post",),
    "produce": ("food", "produce"),
    "road-safety": ("road", "safety"),
    "roof-section": ("roof",),
    "ruin": ("ruins",),
    "salvage": ("salvage", "scrap"),
    "sarcophagus": ("sarcophagus",),
    "seating": ("seating",),
    "settlement-decor": ("decor", "settlement"),
    "settlement-prop": ("settlement",),
    "shelter-or-activity": ("activity", "shelter"),
    "shop-sign": ("shop", "sign"),
    "shrub": ("shrub",),
    "sign-support": ("sign", "support"),
    "stall": ("stall",),
    "storage": ("storage",),
    "storage-or-cart": ("cart", "storage"),
    "storage-shed": ("shed", "storage"),
    "street-furnishing": ("street",),
    "surface": ("surface",),
    "traffic-control": ("traffic",),
    "tree": ("tree",),
    "tree-or-shrub": ("shrub", "tree"),
    "urban-exterior": ("exterior", "urban"),
    "urban-interior": ("interior", "urban"),
    "vegetation": ("vegetation",),
    "vehicle-part": ("vehicle part",),
    "vendor-fixture": ("market", "vendor"),
    "waste-container": ("trash", "waste"),
    "wayfinding": ("wayfinding",),
    "well": ("well",),
    "wooden-frame": ("frame", "wooden"),
}

ZONE_TAGS = frozenset(
    {
        "camp",
        "cemetery",
        "desert",
        "exterior",
        "farm",
        "garden",
        "industrial",
        "interior",
        "market",
        "roadside",
        "residential",
        "ruins",
        "settlement",
        "urban",
        "wilderness",
        "winter",
        "woodland",
    }
)
TERRAIN_TAGS = frozenset({"floor", "pavement", "sand", "snow", "soil", "stone", "wall"})
ANCHOR_TAGS: dict[str, tuple[str, ...]] = {
    "decal": ("decal",),
    "feature-end": (),
    "freestanding": ("freestanding",),
    "patch": ("ground",),
    "structure": ("mounted",),
}

COLOR_TAGS: dict[str, str] = {
    "BLACK": "black",
    "BLUE": "blue",
    "BROWN": "brown",
    "DARK": "dark",
    "GOLD": "gold",
    "GRAY": "grey",
    "GREEN": "green",
    "GREY": "grey",
    "ORANGE": "orange",
    "PURPLE": "purple",
    "RED": "red",
    "SILVER": "silver",
    "TAN": "tan",
    "WHITE": "white",
    "YELLOW": "yellow",
}
CONTEXT_TAGS: dict[str, str] = {
    "CAMP": "camp",
    "DESERT": "desert",
    "MARKET": "market",
    "STREET": "street",
    "WOODLAND": "woodland",
}
MATERIAL_TAGS: dict[str, str] = {
    "BRASS": "brass",
    "BRICK": "brick",
    "CANVAS": "canvas",
    "IRON": "iron",
    "MARBLE": "marble",
    "METAL": "metal",
    "RUBBER": "rubber",
    "STEEL": "steel",
    "STONE": "stone",
    "WOOD": "wooden",
    "WOODEN": "wooden",
}
STATE_TAGS: dict[str, str] = {
    "BORKEN": "broken",
    "BROKEN": "broken",
    "BURNING": "burning",
    "BURNT": "burnt",
    "CRACKED": "cracked",
    "DAMAGED": "damaged",
    "EMPTY": "empty",
    "FALLEN": "fallen",
    "HANGING": "hanging",
    "LIT": "lit",
    "POTTED": "potted",
    "RUSTY": "rusty",
    "STACKED": "stacked",
    "UNLIT": "unlit",
    "WINTER": "winter",
}

CLASS_CATEGORIES: dict[str, tuple[str, int]] = {
    "vehicle": ("mt-vehicles", 160),
    "structure": ("mt-building", 60),
    "canopy": ("mt-building", 60),
    "drape": ("mt-furniture", 60),
    "ground-decal": ("mt-terrain", 50),
}


def load_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as error:
        raise TaxonomyError(f"required taxonomy input is missing: {path}") from error
    except json.JSONDecodeError as error:
        raise TaxonomyError(f"{path}: invalid JSON: {error}") from error


def require_record(value: Any, path: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise TaxonomyError(f"{path} must be an object")
    return value


def require_string(value: Any, path: str) -> str:
    if not isinstance(value, str) or not value:
        raise TaxonomyError(f"{path} must be a nonempty string")
    return value


def require_string_list(value: Any, path: str) -> list[str]:
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise TaxonomyError(f"{path} must be an array of strings")
    if value != sorted(set(value)):
        raise TaxonomyError(f"{path} must be sorted and unique")
    return value


def canonical_value(value: Any, path: str = "$") -> Any:
    if value is None or isinstance(value, (bool, str)):
        if isinstance(value, str):
            if unicodedata.normalize("NFC", value) != value:
                raise TaxonomyError(f"{path} must be NFC-normalized")
            for character in value:
                if 0xD800 <= ord(character) <= 0xDFFF:
                    raise TaxonomyError(f"{path} contains an unpaired surrogate")
        return value
    if isinstance(value, int) and not isinstance(value, bool):
        if not -(2**53 - 1) <= value <= 2**53 - 1:
            raise TaxonomyError(f"{path} exceeds the canonical safe-integer range")
        return value
    if isinstance(value, list):
        return [canonical_value(item, f"{path}[{index}]") for index, item in enumerate(value)]
    if isinstance(value, dict):
        normalized: dict[str, Any] = {}
        for raw_key, item in value.items():
            if not isinstance(raw_key, str):
                raise TaxonomyError(f"{path} contains a non-string object key")
            key = unicodedata.normalize("NFC", raw_key)
            if key != raw_key:
                raise TaxonomyError(f"{path} contains a non-NFC object key")
            if key in normalized:
                raise TaxonomyError(f"{path} contains a duplicate normalized object key")
            normalized[key] = canonical_value(item, f"{path}[{json.dumps(key)}]")
        return normalized
    raise TaxonomyError(f"{path} contains unsupported canonical value {type(value).__name__}")


def canonical_json_bytes(value: Any) -> bytes:
    checked = canonical_value(value)
    return json.dumps(
        checked,
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")


def canonical_digest(domain: str, value: Any) -> str:
    payload = canonical_json_bytes(value)
    framed = domain.encode("utf-8") + b"\0" + len(payload).to_bytes(8, "big") + payload
    return hashlib.sha256(framed).hexdigest()


def serialized(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def validate_categories(document: Any, path: Path) -> tuple[int, list[dict[str, Any]]]:
    root = require_record(document, str(path))
    if root.get("schemaVersion") != DEFINITION_SCHEMA:
        raise TaxonomyError(f"{path}: expected schemaVersion {DEFINITION_SCHEMA}")
    if set(root) != {"schemaVersion", "taxonomyRevision", "categories"}:
        raise TaxonomyError(f"{path}: definition has unexpected keys")
    revision = root.get("taxonomyRevision")
    if not isinstance(revision, int) or isinstance(revision, bool) or revision < 1:
        raise TaxonomyError(f"{path}: taxonomyRevision must be a positive integer")
    raw_categories = root.get("categories")
    if not isinstance(raw_categories, list) or len(raw_categories) != 16:
        raise TaxonomyError(f"{path}: exactly 16 categories are required")
    categories: list[dict[str, Any]] = []
    seen: set[str] = set()
    for index, raw in enumerate(raw_categories):
        category = require_record(raw, f"{path}.categories[{index}]")
        if set(category) != {"id", "label", "order", "description"}:
            raise TaxonomyError(f"{path}.categories[{index}] has unexpected keys")
        category_id = require_string(category.get("id"), f"categories[{index}].id")
        if not CATEGORY_RE.fullmatch(category_id) or category_id in seen:
            raise TaxonomyError(f"categories[{index}].id is invalid or duplicated")
        label = require_string(category.get("label"), f"categories[{index}].label")
        description = require_string(
            category.get("description"), f"categories[{index}].description"
        )
        order = category.get("order")
        if order != index + 1:
            raise TaxonomyError("category order must be consecutive and match array order")
        seen.add(category_id)
        categories.append(
            {"id": category_id, "label": label, "order": order, "description": description}
        )
    if seen != set(CATEGORY_BASE_TAGS):
        missing = sorted(set(CATEGORY_BASE_TAGS) - seen)
        extra = sorted(seen - set(CATEGORY_BASE_TAGS))
        raise TaxonomyError(
            f"category definitions disagree with classifier: missing={missing} extra={extra}"
        )
    return revision, categories


def validate_manifest(document: Any, path: Path) -> tuple[str, list[dict[str, Any]]]:
    root = require_record(document, str(path))
    if root.get("schemaVersion") != MANIFEST_SCHEMA:
        raise TaxonomyError(f"{path}: expected schemaVersion {MANIFEST_SCHEMA}")
    source_digest = require_string(root.get("sourceDigest"), f"{path}.sourceDigest")
    if not SHA256_RE.fullmatch(source_digest):
        raise TaxonomyError(f"{path}.sourceDigest is invalid")
    raw_items = root.get("items")
    if not isinstance(raw_items, list) or root.get("itemCount") != len(raw_items):
        raise TaxonomyError(f"{path}: itemCount does not match items")
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for index, raw in enumerate(raw_items):
        item = require_record(raw, f"{path}.items[{index}]")
        manifest_key = require_string(item.get("manifestKey"), f"items[{index}].manifestKey")
        prefab_name = require_string(item.get("prefabName"), f"items[{index}].prefabName")
        namespace = require_string(item.get("namespace"), f"items[{index}].namespace")
        item_digest = require_string(item.get("sourceDigest"), f"items[{index}].sourceDigest")
        atlas = require_record(item.get("sourceAtlas"), f"items[{index}].sourceAtlas")
        class_name = require_string(item.get("class"), f"items[{index}].class")
        if not MANIFEST_KEY_RE.fullmatch(manifest_key) or manifest_key in seen:
            raise TaxonomyError(f"items[{index}].manifestKey is invalid or duplicated")
        if manifest_key != f"mt:{namespace}:{prefab_name}":
            raise TaxonomyError(f"items[{index}] has inconsistent identity fields")
        if not PREFAB_NAME_RE.fullmatch(prefab_name) or not SHA256_RE.fullmatch(item_digest):
            raise TaxonomyError(f"items[{index}] has an invalid name or source digest")
        pack_name = require_string(atlas.get("packName"), f"items[{index}].sourceAtlas.packName")
        seen.add(manifest_key)
        items.append(
            {
                "manifestKey": manifest_key,
                "sourceDigest": item_digest,
                "prefabName": prefab_name,
                "namespace": namespace,
                "packName": pack_name,
                "class": class_name,
            }
        )
    if items != sorted(items, key=lambda item: item["manifestKey"].encode("utf-8")):
        raise TaxonomyError(f"{path}: manifest items must remain sorted by manifestKey")
    return source_digest, items


def promoted_semantics(document: Any, path: Path) -> dict[str, dict[str, Any]]:
    root = require_record(document, str(path))
    if root.get("schemaVersion") != DECISIONS_SCHEMA:
        raise TaxonomyError(f"{path}: expected schemaVersion {DECISIONS_SCHEMA}")
    decisions = require_record(root.get("decisions"), f"{path}.decisions")
    result: dict[str, dict[str, Any]] = {}
    for candidate_id, raw in decisions.items():
        record = require_record(raw, f"{path}.decisions[{candidate_id!r}]")
        if record.get("promotionDecision") != "promoted":
            continue
        if (
            record.get("decision") != "approved"
            or record.get("metadataDecision") != "accepted"
            or record.get("collisionDecision") not in {"correct", "none"}
        ):
            raise TaxonomyError(f"{candidate_id}: promoted decision is not fully accepted")
        name = require_string(record.get("semanticName"), f"{candidate_id}.semanticName")
        if not PREFAB_NAME_RE.fullmatch(name) or name in result:
            raise TaxonomyError(f"{candidate_id}: promoted semantic name is invalid or duplicated")
        source = require_string(record.get("source"), f"{candidate_id}.source")
        source_hash = require_string(record.get("sourceSha256"), f"{candidate_id}.sourceSha256")
        candidate_hash = require_string(
            record.get("candidateSha256"), f"{candidate_id}.candidateSha256"
        )
        if not SHA256_RE.fullmatch(source_hash) or not SHA256_RE.fullmatch(candidate_hash):
            raise TaxonomyError(f"{candidate_id}: promoted hash is invalid")
        result[name] = {
            "candidateId": candidate_id,
            "source": source,
            "sourceSha256": source_hash,
            "candidateSha256": candidate_hash,
            "class": require_string(record.get("prefabClass"), f"{candidate_id}.prefabClass"),
            "semanticRoles": require_string_list(
                record.get("semanticRoles"), f"{candidate_id}.semanticRoles"
            ),
            "zoneTags": require_string_list(record.get("zoneTags"), f"{candidate_id}.zoneTags"),
            "terrainTags": require_string_list(
                record.get("terrainTags"), f"{candidate_id}.terrainTags"
            ),
            "placementAnchors": require_string_list(
                record.get("placementAnchors"), f"{candidate_id}.placementAnchors"
            ),
        }
    return result


def semantic_projection(item: dict[str, Any], semantics: dict[str, Any] | None) -> dict[str, Any]:
    projection: dict[str, Any] = {
        "manifestKey": item["manifestKey"],
        "sourceDigest": item["sourceDigest"],
        "prefabName": item["prefabName"],
        "namespace": item["namespace"],
        "packName": item["packName"],
        "class": item["class"],
    }
    if semantics is not None:
        projection["promotedSemantics"] = semantics
    return projection


def load_overrides(document: Any, path: Path) -> dict[str, dict[str, Any]]:
    root = require_record(document, str(path))
    if root.get("schemaVersion") != OVERRIDES_SCHEMA:
        raise TaxonomyError(f"{path}: expected schemaVersion {OVERRIDES_SCHEMA}")
    if set(root) != {"schemaVersion", "entries"}:
        raise TaxonomyError(f"{path}: override document has unexpected keys")
    entries = require_record(root.get("entries"), f"{path}.entries")
    result: dict[str, dict[str, Any]] = {}
    for manifest_key, raw in entries.items():
        if not MANIFEST_KEY_RE.fullmatch(manifest_key):
            raise TaxonomyError(f"{path}: invalid override manifest key {manifest_key!r}")
        entry = require_record(raw, f"{path}.entries[{manifest_key!r}]")
        expected_keys = {
            "semanticInputDigest",
            "presentationCategory",
            "addTags",
            "removeTags",
            "reason",
        }
        if set(entry) != expected_keys:
            raise TaxonomyError(f"{manifest_key}: override has unexpected keys")
        input_digest = require_string(
            entry.get("semanticInputDigest"), f"{manifest_key}.semanticInputDigest"
        )
        category = require_string(
            entry.get("presentationCategory"), f"{manifest_key}.presentationCategory"
        )
        add_tags = require_string_list(entry.get("addTags"), f"{manifest_key}.addTags")
        remove_tags = require_string_list(entry.get("removeTags"), f"{manifest_key}.removeTags")
        reason = require_string(entry.get("reason"), f"{manifest_key}.reason")
        if not SHA256_RE.fullmatch(input_digest) or not CATEGORY_RE.fullmatch(category):
            raise TaxonomyError(f"{manifest_key}: override digest or category is invalid")
        if set(add_tags) & set(remove_tags):
            raise TaxonomyError(f"{manifest_key}: override cannot add and remove the same tag")
        result[manifest_key] = {
            "semanticInputDigest": input_digest,
            "presentationCategory": category,
            "addTags": add_tags,
            "removeTags": remove_tags,
            "reason": reason,
        }
    return result


def contains_phrase(tokens: tuple[str, ...], phrase: tuple[str, ...]) -> bool:
    if len(phrase) > len(tokens):
        return False
    return any(tokens[index : index + len(phrase)] == phrase for index in range(len(tokens)))


def category_candidates(
    item: dict[str, Any], semantics: dict[str, Any] | None
) -> tuple[list[CategoryCandidate], set[str]]:
    name = item["prefabName"]
    tokens = tuple(name.split("_"))
    candidates: list[CategoryCandidate] = []
    name_tags: set[str] = set()

    exact = EXACT_NAME_CATEGORIES.get(name)
    if exact is not None:
        category, tags = exact
        rule_name = name.lower().replace("_", "-")
        candidates.append(CategoryCandidate(category, 400, f"exact:{rule_name}", tags))

    namespace = NAMESPACE_CATEGORIES.get(item["namespace"])
    if namespace is not None:
        category, score, rule_id = namespace
        candidates.append(CategoryCandidate(category, score, rule_id))

    for rule in NAME_RULES:
        matches = [phrase for phrase in rule.phrases if contains_phrase(tokens, phrase)]
        if matches:
            name_tags.update("-".join(token.lower() for token in phrase) for phrase in matches)
            longest = max(len(phrase) for phrase in matches)
            candidates.append(
                CategoryCandidate(
                    rule.category,
                    rule.score + longest,
                    rule.rule_id,
                    rule.tags,
                )
            )

    class_category = CLASS_CATEGORIES.get(item["class"])
    if class_category is not None:
        category, score = class_category
        candidates.append(CategoryCandidate(category, score, f"class:{item['class']}"))

    if semantics is not None:
        for role in semantics["semanticRoles"]:
            role_category = ROLE_CATEGORIES.get(role)
            if role_category is not None:
                category, score = role_category
                candidates.append(CategoryCandidate(category, score, f"role:{role}"))
            if role not in ROLE_TAGS:
                raise TaxonomyError(f"{item['manifestKey']}: unhandled semantic role {role!r}")
        for zone in semantics["zoneTags"]:
            if zone not in ZONE_TAGS:
                raise TaxonomyError(f"{item['manifestKey']}: unhandled zone tag {zone!r}")
        for terrain in semantics["terrainTags"]:
            if terrain not in TERRAIN_TAGS:
                raise TaxonomyError(f"{item['manifestKey']}: unhandled terrain tag {terrain!r}")
        for anchor in semantics["placementAnchors"]:
            if anchor not in ANCHOR_TAGS:
                raise TaxonomyError(f"{item['manifestKey']}: unhandled placement anchor {anchor!r}")

    name_tags.update(COLOR_TAGS[token] for token in tokens if token in COLOR_TAGS)
    name_tags.update(CONTEXT_TAGS[token] for token in tokens if token in CONTEXT_TAGS)
    name_tags.update(MATERIAL_TAGS[token] for token in tokens if token in MATERIAL_TAGS)
    name_tags.update(STATE_TAGS[token] for token in tokens if token in STATE_TAGS)
    return candidates, name_tags


def normalize_tag(raw: str, path: str) -> str:
    tag = "-".join(raw.strip().lower().replace("_", " ").replace("-", " ").split())
    if not tag or len(tag) > 64 or tag.startswith("sys:") or not TAG_RE.fullmatch(tag):
        raise TaxonomyError(f"{path}: invalid discovery tag {raw!r}")
    return tag


def choose_category(
    item: dict[str, Any],
    semantics: dict[str, Any] | None,
    override: dict[str, Any] | None,
    semantic_input_digest: str,
    category_ids: set[str],
) -> tuple[str, str, set[str]]:
    candidates, tags = category_candidates(item, semantics)

    def add_compatible_role_tags(category: str) -> None:
        if semantics is None:
            return
        for role in semantics["semanticRoles"]:
            role_category = ROLE_CATEGORIES.get(role)
            if role_category is not None and role_category[0] == category:
                tags.update(ROLE_TAGS[role])

    if override is not None:
        if override["semanticInputDigest"] != semantic_input_digest:
            raise TaxonomyError(f"{item['manifestKey']}: taxonomy override is stale")
        category = override["presentationCategory"]
        if category not in category_ids:
            raise TaxonomyError(f"{item['manifestKey']}: override category is not controlled")
        tags.difference_update(override["removeTags"])
        tags.update(override["addTags"])
        override_rule = ":".join(
            part.lower().replace("_", "-") for part in item["manifestKey"].split(":")[1:]
        )
        return category, f"override:{override_rule}", tags

    if not candidates:
        raise TaxonomyError(
            f"{item['manifestKey']}: unresolved presentation category; add a rule or exact override"
        )
    maximum = max(candidate.score for candidate in candidates)
    winners = [candidate for candidate in candidates if candidate.score == maximum]
    categories = {candidate.category for candidate in winners}
    if len(categories) != 1:
        detail = ", ".join(
            f"{candidate.rule_id}={candidate.category}@{candidate.score}" for candidate in winners
        )
        raise TaxonomyError(
            f"{item['manifestKey']}: conflicting presentation categories at top score: {detail}"
        )
    winner = min(winners, key=lambda candidate: candidate.rule_id.encode("utf-8"))
    if not winner.rule_id.startswith("exact:"):
        add_compatible_role_tags(winner.category)
    tags.update(winner.tags)
    return winner.category, winner.rule_id, tags


def classifier_spec_projection() -> dict[str, Any]:
    def json_compatible(value: Any) -> Any:
        if isinstance(value, tuple):
            return [json_compatible(item) for item in value]
        if isinstance(value, dict):
            return {key: json_compatible(item) for key, item in value.items()}
        return value

    return {
        "categoryBaseTags": json_compatible(CATEGORY_BASE_TAGS),
        "nameRules": [
            {
                "ruleId": rule.rule_id,
                "category": rule.category,
                "score": rule.score,
                "phrases": [list(phrase) for phrase in rule.phrases],
                "tags": list(rule.tags),
            }
            for rule in NAME_RULES
        ],
        "exactNameCategories": json_compatible(EXACT_NAME_CATEGORIES),
        "namespaceCategories": json_compatible(NAMESPACE_CATEGORIES),
        "roleCategories": json_compatible(ROLE_CATEGORIES),
        "roleTags": json_compatible(ROLE_TAGS),
        "zoneTags": sorted(ZONE_TAGS),
        "terrainTags": sorted(TERRAIN_TAGS),
        "anchorTags": json_compatible(ANCHOR_TAGS),
        "colorTags": COLOR_TAGS,
        "contextTags": CONTEXT_TAGS,
        "materialTags": MATERIAL_TAGS,
        "stateTags": STATE_TAGS,
        "classCategories": json_compatible(CLASS_CATEGORIES),
    }


def build_taxonomy(
    manifest_document: Any,
    decisions_document: Any,
    definition_document: Any,
    overrides_document: Any,
    *,
    manifest_path: Path = DEFAULT_MANIFEST,
    decisions_path: Path = DEFAULT_DECISIONS,
    definition_path: Path = DEFAULT_DEFINITION,
    overrides_path: Path = DEFAULT_OVERRIDES,
) -> dict[str, Any]:
    revision, categories = validate_categories(definition_document, definition_path)
    category_ids = {category["id"] for category in categories}
    manifest_source_digest, manifest_items = validate_manifest(manifest_document, manifest_path)
    semantics_by_name = promoted_semantics(decisions_document, decisions_path)
    # Owner-authored Path-A sections carry the same promoted-semantics shape in a
    # separate ledger (see promote_prop_candidates.py); merge it so their manifest
    # items resolve like any other promoted prop.
    if DEFAULT_AUTHORED_DECISIONS.is_file():
        authored_semantics = promoted_semantics(
            json.loads(DEFAULT_AUTHORED_DECISIONS.read_text(encoding="utf-8")),
            DEFAULT_AUTHORED_DECISIONS,
        )
        collisions = sorted(set(semantics_by_name) & set(authored_semantics))
        if collisions:
            raise TaxonomyError(f"authored semantics collide with the review ledger: {collisions}")
        semantics_by_name = {**semantics_by_name, **authored_semantics}
    overrides = load_overrides(overrides_document, overrides_path)

    manifest_keys = {item["manifestKey"] for item in manifest_items}
    manifest_names = {item["prefabName"] for item in manifest_items}
    unused_exact_names = sorted(set(EXACT_NAME_CATEGORIES) - manifest_names)
    if unused_exact_names:
        raise TaxonomyError(f"exact-name rules match no current prop: {unused_exact_names}")
    unexpected_overrides = sorted(set(overrides) - manifest_keys)
    if unexpected_overrides:
        raise TaxonomyError(f"taxonomy overrides reference unknown props: {unexpected_overrides}")

    promoted_prefixes = ("reviewed-", "authored-")
    promoted_items = [
        item for item in manifest_items if item["namespace"].startswith(promoted_prefixes)
    ]
    if len(promoted_items) != len(semantics_by_name):
        raise TaxonomyError(
            "promoted decision count does not match promoted manifest count: "
            f"{len(semantics_by_name)} decisions vs {len(promoted_items)} items"
        )

    semantic_inputs: list[dict[str, Any]] = []
    assignments: list[dict[str, Any]] = []
    used_promoted_names: set[str] = set()
    for item in manifest_items:
        semantics = semantics_by_name.get(item["prefabName"])
        if item["namespace"].startswith(promoted_prefixes):
            if semantics is None:
                raise TaxonomyError(f"{item['manifestKey']}: missing promoted semantic decision")
            # Reviewed packs namespace as reviewed-<source>; authored packs are
            # props-<source key>, so their namespace is the source key itself.
            expected_namespace = (
                f"reviewed-{semantics['source']}"
                if item["namespace"].startswith("reviewed-")
                else semantics["source"]
            )
            if item["namespace"] != expected_namespace:
                raise TaxonomyError(f"{item['manifestKey']}: promoted source namespace mismatch")
            if item["class"] != semantics["class"]:
                raise TaxonomyError(f"{item['manifestKey']}: promoted class mismatch")
            used_promoted_names.add(item["prefabName"])
        elif semantics is not None:
            raise TaxonomyError(
                f"{item['manifestKey']}: legacy prop collides with promoted semantics"
            )

        semantic_input = semantic_projection(item, semantics)
        semantic_input_digest = canonical_digest(SEMANTIC_INPUT_DIGEST_DOMAIN, semantic_input)
        category, rule_id, discovered_tags = choose_category(
            item,
            semantics,
            overrides.get(item["manifestKey"]),
            semantic_input_digest,
            category_ids,
        )
        if category not in category_ids:
            raise TaxonomyError(f"{item['manifestKey']}: classifier emitted uncontrolled category")
        tags = {
            normalize_tag(raw, f"{item['manifestKey']}.tags")
            for raw in (*CATEGORY_BASE_TAGS[category], *discovered_tags)
        }
        tags.discard(category)
        if len(tags) > 32:
            raise TaxonomyError(f"{item['manifestKey']}: classifier emitted more than 32 tags")
        ordered_tags = sorted(tags, key=lambda tag: tag.encode("utf-8"))
        semantic_inputs.append(
            {"manifestKey": item["manifestKey"], "semanticInputDigest": semantic_input_digest}
        )
        assignments.append(
            {
                "manifestKey": item["manifestKey"],
                "sourceDigest": item["sourceDigest"],
                "semanticInputDigest": semantic_input_digest,
                "presentationCategory": category,
                "tags": ordered_tags,
                "ruleId": rule_id,
            }
        )

    if used_promoted_names != set(semantics_by_name):
        unused = sorted(set(semantics_by_name) - used_promoted_names)
        raise TaxonomyError(f"promoted decisions are absent from the manifest: {unused}")

    classification_input_digest = canonical_digest(
        INPUT_DIGEST_DOMAIN,
        {
            "taxonomyRevision": revision,
            "categories": categories,
            "classifierSpec": classifier_spec_projection(),
            "overrides": overrides,
            "semanticInputs": semantic_inputs,
        },
    )
    assignment_projection = {
        "schemaVersion": OUTPUT_SCHEMA,
        "taxonomyRevision": revision,
        "manifestSourceDigest": manifest_source_digest,
        "classificationInputDigest": classification_input_digest,
        "itemCount": len(assignments),
        "categories": categories,
        "items": assignments,
    }
    assignment_digest = canonical_digest(ASSIGNMENT_DIGEST_DOMAIN, assignment_projection)
    return {
        "schemaVersion": OUTPUT_SCHEMA,
        "taxonomyRevision": revision,
        "manifestSourceDigest": manifest_source_digest,
        "classificationInputDigest": classification_input_digest,
        "assignmentDigest": assignment_digest,
        "itemCount": len(assignments),
        "categories": categories,
        "items": assignments,
    }


def build_game_taxonomy(
    manifest_document: Any,
    decisions_document: Any,
    regions_document: Any,
    definition_document: Any,
    *,
    manifest_path: Path,
    decisions_path: Path,
    regions_path: Path,
) -> dict[str, Any]:
    """The categories of a game's own props.

    Each is filed under the `category` its region names, with that region's `tags`, or
    else where the engine's rules put it. The game may add categories of its own, after
    the engine's.
    """
    revision, categories = validate_categories(definition_document, DEFAULT_DEFINITION)
    regions = require_record(regions_document, str(regions_path))
    more = regions.get("categories", [])
    if not isinstance(more, list):
        raise TaxonomyError(f"{regions_path}: categories must be a list")
    known = {category["id"] for category in categories}
    for index, raw in enumerate(more):
        category = require_record(raw, f"{regions_path}.categories[{index}]")
        if set(category) != {"id", "label", "description"}:
            raise TaxonomyError(
                f"{regions_path}.categories[{index}] has an id, a label and a description"
            )
        category_id = require_string(category["id"], f"categories[{index}].id")
        if not CATEGORY_RE.fullmatch(category_id) or category_id in known:
            raise TaxonomyError(
                f"categories[{index}].id {category_id!r}: it has to start with mt- and be one "
                "nothing else has"
            )
        known.add(category_id)
        categories.append(
            {
                "id": category_id,
                "label": require_string(category["label"], f"categories[{index}].label"),
                "order": len(categories) + 1,
                "description": require_string(
                    category["description"], f"categories[{index}].description"
                ),
            }
        )
    filed = {
        name: prefab
        for source in regions["sources"]
        for name, prefab in source["prefabs"].items()
    }
    source_digest, items = validate_manifest(manifest_document, manifest_path)
    semantics_by_name = promoted_semantics(decisions_document, decisions_path)
    semantic_inputs: list[dict[str, Any]] = []
    assignments: list[dict[str, Any]] = []
    for item in items:
        key, name = item["manifestKey"], item["prefabName"]
        semantics = semantics_by_name.get(name)
        if semantics is None or name not in filed:
            raise TaxonomyError(f"{key}: nobody approved this prop")
        digest = canonical_digest(SEMANTIC_INPUT_DIGEST_DOMAIN, semantic_projection(item, semantics))
        category = filed[name].get("category")
        if category is None:
            try:
                category, rule_id, found = choose_category(item, semantics, None, digest, known)
            except TaxonomyError as error:
                raise TaxonomyError(f'{error}. Or give it a "category" in {regions_path}') from error
            found = {*CATEGORY_BASE_TAGS[category], *found}
        else:
            rule_id, found = "game", set()
            if category not in known:
                raise TaxonomyError(f"{key}: there is no category {category!r}")
        own = require_string_list(filed[name].get("tags", []), f"{key}.tags")
        tags = {normalize_tag(raw, f"{key}.tags") for raw in (*found, *own)} - {category}
        if len(tags) > 32:
            raise TaxonomyError(f"{key}: more than 32 tags")
        semantic_inputs.append({"manifestKey": key, "semanticInputDigest": digest})
        assignments.append(
            {
                "manifestKey": key,
                "sourceDigest": item["sourceDigest"],
                "semanticInputDigest": digest,
                "presentationCategory": category,
                "tags": sorted(tags, key=lambda tag: tag.encode("utf-8")),
                "ruleId": rule_id,
            }
        )
    projection = {
        "schemaVersion": OUTPUT_SCHEMA,
        "taxonomyRevision": revision,
        "manifestSourceDigest": source_digest,
        "classificationInputDigest": canonical_digest(
            INPUT_DIGEST_DOMAIN,
            {
                "taxonomyRevision": revision,
                "categories": categories,
                "classifierSpec": classifier_spec_projection(),
                "overrides": {},
                "semanticInputs": semantic_inputs,
            },
        ),
        "itemCount": len(assignments),
        "categories": categories,
        "items": assignments,
    }
    return {**projection, "assignmentDigest": canonical_digest(ASSIGNMENT_DIGEST_DOMAIN, projection)}


def build_from_paths(
    manifest: Path = DEFAULT_MANIFEST,
    decisions: Path = DEFAULT_DECISIONS,
    definition: Path = DEFAULT_DEFINITION,
    overrides: Path = DEFAULT_OVERRIDES,
) -> dict[str, Any]:
    return build_taxonomy(
        load_json(manifest),
        load_json(decisions),
        load_json(definition),
        load_json(overrides),
        manifest_path=manifest,
        decisions_path=decisions,
        definition_path=definition,
        overrides_path=overrides,
    )


def explain(document: dict[str, Any], manifest_key: str) -> str:
    for item in document["items"]:
        if item["manifestKey"] == manifest_key:
            return serialized(item)
    raise TaxonomyError(f"unknown manifest key: {manifest_key}")


def generate(output: Path, check_only: bool) -> dict[str, Any]:
    document = build_from_paths()
    expected = serialized(document)
    if check_only:
        try:
            current = output.read_text(encoding="utf-8")
        except FileNotFoundError as error:
            raise TaxonomyError(
                f"presentation taxonomy is missing at {output}; run this tool without --check"
            ) from error
        if current != expected:
            raise TaxonomyError(
                "presentation taxonomy is stale; run tools/classify_prop_presentation.py "
                "and review the generated diff"
            )
    else:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(expected, encoding="utf-8")
    return document


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify tracked output byte-for-byte")
    parser.add_argument("--explain", metavar="MANIFEST_KEY", help="print one resolved assignment")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    document = generate(args.output, args.check)
    if args.explain:
        print(explain(document, args.explain), end="")
    elif args.check:
        print(f"Prop presentation taxonomy is current: {document['itemCount']} assignments.")
    else:
        print(f"Wrote {args.output}: {document['itemCount']} assignments.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, TaxonomyError) as error:
        print(error, file=sys.stderr)
        raise SystemExit(1) from error
