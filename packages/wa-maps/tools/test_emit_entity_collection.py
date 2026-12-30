#!/usr/bin/env python3
"""Contract tests for the manifest-driven prop entity collection materializer."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import stat
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

SCRIPT = Path(__file__).with_name("emit-entity-collection.py")
SPEC = importlib.util.spec_from_file_location("emit_entity_collection", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError(f"cannot load exporter: {SCRIPT}")
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)

# Exact compact projection of the pre-registry 1,339-prop PropCollection. This is
# the one-time migration parity oracle: identity, ordering, names, categories,
# image paths, and collision grids must not drift while authority moves to TS.
# The 48 cars were redrawn under their own names on 2026-12-27, so their grids are new.
BASELINE_COLLECTION_PROJECTION_SHA256 = (
    "f418f1fc0ad2a581459632ab9b9ea52a7cf061b75bd42deaab6c4704db1f86e3"
)
BASELINE_ITEM_COUNT = 1_339
HOME_FURNISHING_ITEM_COUNT = 68
# The second cut of LPC Revised (2026-12-23) is one source of its own. Most of
# it furnishes a home; the rest stands in a yard, a workshop or a street, and
# is no part of the original projection either.
SECOND_CUT_NAMESPACE = "authored-revised-seats-lights"
SECOND_CUT_ITEM_COUNT = 66
SECOND_CUT_OUTDOOR_ITEM_COUNT = 14
# The third cut (the work yards: a wall lantern, troughs, coal, ore, the
# smith's bench and racks) stands outdoors, every piece of it.
THIRD_CUT_NAMESPACE = "authored-revised-work-yards"
THIRD_CUT_ITEM_COUNT = 25
# The props drawn for the project are sources of their own as well. A game can leave some
# of them out, so only the sets everybody has are counted: none of the others furnishes a home.
DRAWN = "authored-drawn-"
# A home in three states (2026-12-27) is two more: the bathroom and kitchen, and
# the worn states of furniture the game had. All of it furnishes a home.
HOME_STATES_NAMESPACES = ("authored-drawn-home", "authored-drawn-home-worn")
HOME_STATES_ITEM_COUNT = 133
# The bunker and the workshop, in three states as well (2026-12-27).
SHELTER_NAMESPACE = "authored-drawn-shelter"
SHELTER_ITEM_COUNT = 84
# Food, beds and everyday things out of LPC Revised (2026-12-28), on three sheets, and
# what grows, pecks and floats in the starter town (2026-12-30), on a fourth.
EVERYDAY = "authored-everyday-"
EVERYDAY_ITEM_COUNT = 167
# Market stalls with cloth roofs (2026-12-28).
MARKET_STALLS = "authored-market-stalls"
MARKET_STALL_COUNT = 6
COUNTED_ITEM_COUNT = (
    BASELINE_ITEM_COUNT
    + HOME_FURNISHING_ITEM_COUNT
    + SECOND_CUT_OUTDOOR_ITEM_COUNT
    + THIRD_CUT_ITEM_COUNT
    + HOME_STATES_ITEM_COUNT
    + SHELTER_ITEM_COUNT
    + EVERYDAY_ITEM_COUNT
    + MARKET_STALL_COUNT
)
HOME_FURNISHING_TAG = "mt-home-furnishing"
EXPECTED_HOME_FURNISHING_PREFABS = {
    "BED_SINGLE_BROWN_HORIZONTAL",
    "BED_SINGLE_BROWN_VERTICAL",
    "CANDLESTICK_LIT",
    "CHAIR_N",
    "CHAIR_S",
    "END_TABLE_DARK_BROWN",
    "FLOOR_LAMP_WARM",
    "PAINTING_STILL_LIFE_YELLOW",
    "RUG_DIAMOND_DARK_PURPLE",
    "RUG_VINE_RUST",
    "SOFA_TAN",
    "STOOL_DARK_BROWN",
    "STOOL_RED_BROWN",
    "TABLE_ROUND",
    "WALL_MIRROR_OVAL",
    "WALL_SCONCE_LIT",
    # The second cut of LPC Revised: seats from every side, card tables, lamps
    # with their unlit twins, the cast-iron stove.
    "ARMCHAIR_BROWN_E",
    "ARMCHAIR_BROWN_N",
    "ARMCHAIR_BROWN_S",
    "ARMCHAIR_BROWN_W",
    "ARMCHAIR_CREAM_E",
    "ARMCHAIR_CREAM_N",
    "ARMCHAIR_CREAM_S",
    "ARMCHAIR_CREAM_W",
    "ARMCHAIR_GREEN_E",
    "ARMCHAIR_GREEN_N",
    "ARMCHAIR_GREEN_S",
    "ARMCHAIR_GREEN_W",
    "BRASS_SCONCE_LIT",
    "BRASS_SCONCE_UNLIT",
    "CANDLE_STAND_LIT_A",
    "CANDLE_STAND_LIT_B",
    "CANDLE_STAND_UNLIT",
    "CARD_TABLE_CREAM",
    "CARD_TABLE_CREAM_END",
    "CARD_TABLE_CREAM_SMALL",
    "CARD_TABLE_DARK",
    "CARD_TABLE_DARK_END",
    "CARD_TABLE_DARK_SMALL",
    "CAST_IRON_STOVE",
    "CAST_IRON_STOVE_FIRE_A",
    "CAST_IRON_STOVE_FIRE_B",
    "CAST_IRON_STOVE_FIRE_C",
    "CAST_IRON_STOVE_FIRE_OUT",
    "CAST_IRON_STOVE_PIPE",
    "FLOOR_LAMP_WOOD_LIT",
    "FLOOR_LAMP_WOOD_UNLIT",
    "PAPER_LOOSE",
    "PAPER_STACK",
    "PLANK_CHAIR_E",
    "PLANK_CHAIR_N",
    "PLANK_CHAIR_S",
    "PLANK_CHAIR_W",
    "PLANK_STOOL",
    "SOFA_BROWN_E",
    "SOFA_BROWN_N",
    "SOFA_BROWN_S",
    "SOFA_BROWN_W",
    "SOFA_TAN_E",
    "SOFA_TAN_N",
    "SOFA_TAN_W",
    "TABLE_CANDLE_LIT_A",
    "TABLE_CANDLE_LIT_B",
    "TABLE_CANDLE_UNLIT",
    "TABLE_LAMP_GLASS_LIT",
    "TABLE_LAMP_GLASS_UNLIT",
    "WALL_LAMP_GLASS_LIT",
    "WALL_LAMP_GLASS_UNLIT",
}
EXPECTED_HOME_FURNISHING_COLLISION_ROWS = {
    "BED_SINGLE_BROWN_HORIZONTAL": [1, 1, 1],
    "BED_SINGLE_BROWN_VERTICAL": [1, 1],
    "CANDLESTICK_LIT": None,
    "CHAIR_N": [1],
    "CHAIR_S": [1],
    "END_TABLE_DARK_BROWN": [1],
    "FLOOR_LAMP_WARM": [1],
    "PAINTING_STILL_LIFE_YELLOW": None,
    "RUG_DIAMOND_DARK_PURPLE": None,
    "RUG_VINE_RUST": None,
    "SOFA_TAN": [1, 1, 1],
    "STOOL_DARK_BROWN": [1],
    "STOOL_RED_BROWN": [1],
    "TABLE_ROUND": [1],
    "WALL_MIRROR_OVAL": None,
    "WALL_SCONCE_LIT": None,
    # A sofa seen end on runs two tiles back from its foot.
    "ARMCHAIR_BROWN_E": [1],
    "ARMCHAIR_BROWN_N": [1],
    "ARMCHAIR_BROWN_S": [1],
    "ARMCHAIR_BROWN_W": [1],
    "ARMCHAIR_CREAM_E": [1],
    "ARMCHAIR_CREAM_N": [1],
    "ARMCHAIR_CREAM_S": [1],
    "ARMCHAIR_CREAM_W": [1],
    "ARMCHAIR_GREEN_E": [1],
    "ARMCHAIR_GREEN_N": [1],
    "ARMCHAIR_GREEN_S": [1],
    "ARMCHAIR_GREEN_W": [1],
    "BRASS_SCONCE_LIT": None,
    "BRASS_SCONCE_UNLIT": None,
    "CANDLE_STAND_LIT_A": [1],
    "CANDLE_STAND_LIT_B": [1],
    "CANDLE_STAND_UNLIT": [1],
    "CARD_TABLE_CREAM": [1, 1],
    "CARD_TABLE_CREAM_END": [1],
    "CARD_TABLE_CREAM_SMALL": [1],
    "CARD_TABLE_DARK": [1, 1],
    "CARD_TABLE_DARK_END": [1],
    "CARD_TABLE_DARK_SMALL": [1],
    "CAST_IRON_STOVE": [1],
    "CAST_IRON_STOVE_FIRE_A": None,
    "CAST_IRON_STOVE_FIRE_B": None,
    "CAST_IRON_STOVE_FIRE_C": None,
    "CAST_IRON_STOVE_FIRE_OUT": None,
    "CAST_IRON_STOVE_PIPE": None,
    "FLOOR_LAMP_WOOD_LIT": [1],
    "FLOOR_LAMP_WOOD_UNLIT": [1],
    "PAPER_LOOSE": None,
    "PAPER_STACK": None,
    "PLANK_CHAIR_E": [1],
    "PLANK_CHAIR_N": [1],
    "PLANK_CHAIR_S": [1],
    "PLANK_CHAIR_W": [1],
    "PLANK_STOOL": [1],
    "SOFA_BROWN_E": [[1], [1]],
    "SOFA_BROWN_N": [1, 1, 1],
    "SOFA_BROWN_S": [1, 1, 1],
    "SOFA_BROWN_W": [[1], [1]],
    "SOFA_TAN_E": [[1], [1]],
    "SOFA_TAN_N": [1, 1, 1],
    "SOFA_TAN_W": [[1], [1]],
    "TABLE_CANDLE_LIT_A": None,
    "TABLE_CANDLE_LIT_B": None,
    "TABLE_CANDLE_UNLIT": None,
    "TABLE_LAMP_GLASS_LIT": None,
    "TABLE_LAMP_GLASS_UNLIT": None,
    "WALL_LAMP_GLASS_LIT": None,
    "WALL_LAMP_GLASS_UNLIT": None,
}


def is_home_state(value: dict) -> bool:
    key = value.get("manifestKey") or value.get("id") or ""
    return any(key.startswith(f"mt:{name}:") for name in HOME_STATES_NAMESPACES)


def is_home_furnishing(value: dict) -> bool:
    """One of the home pieces the game had before they came in three states."""
    key = value.get("manifestKey") or value.get("id") or ""
    return (
        not is_home_state(value)
        and not key.startswith(f"mt:{EVERYDAY}")
        and value.get("tags") == [HOME_FURNISHING_TAG]
    )


def is_original(value: dict) -> bool:
    """One of the props the collection held before any set was added."""
    key = value.get("manifestKey") or value.get("id") or ""
    if is_home_furnishing(value) or is_home_state(value):
        return False
    namespace = key.split(":")[1]
    return namespace not in (
        SECOND_CUT_NAMESPACE,
        THIRD_CUT_NAMESPACE,
    ) and not namespace.startswith((DRAWN, EVERYDAY, MARKET_STALLS))


def synthetic_manifest(atlas_path: str) -> dict:
    return {
        "schemaVersion": "asset-manifest@1",
        "assetType": "world_prop",
        "collectionName": "World Props",
        "itemCount": 2,
        "sourceDigest": "0" * 64,
        "items": [
            {
                "manifestKey": "mt:containers:BOTTLE_BLUE",
                "sourceDigest": "1" * 64,
                "prefabName": "BOTTLE_BLUE",
                "namespace": "containers",
                "displayName": "Bottle Blue",
                "presentationCategory": "mt-containers",
                "tags": ["mt-containers"],
                "imagePath": "props/containers/BOTTLE_BLUE.png",
                "class": "prop",
                "sourceAtlas": {
                    "path": atlas_path,
                    "packName": "props-containers",
                    "tileSize": 32,
                    "columns": 1,
                    "rows": 1,
                },
                "geometry": {
                    "x": 0,
                    "y": 0,
                    "width": 1,
                    "height": 1,
                    "footprintRows": 1,
                    "overheadRows": 0,
                    "footprint": {"x": 0, "width": 1},
                },
                "collisionGrid": [[1]],
                "electedLicense": "CC-BY-SA-4.0",
                "licenseShareAlike": True,
            },
            {
                "manifestKey": "mt:reviewed-camp:FIRE_PIT",
                "sourceDigest": "2" * 64,
                "prefabName": "FIRE_PIT",
                "namespace": "reviewed-camp",
                "displayName": "Fire Pit",
                "presentationCategory": "mt-campfire",
                "tags": ["mt-campfire"],
                "imagePath": "props/reviewed-camp/FIRE_PIT.png",
                "class": "prop",
                "sourceAtlas": {
                    "path": atlas_path,
                    "packName": "props-reviewed-camp",
                    "tileSize": 32,
                    "columns": 1,
                    "rows": 1,
                },
                "geometry": {
                    "x": 0,
                    "y": 0,
                    "width": 1,
                    "height": 1,
                    "footprintRows": 0,
                    "overheadRows": 1,
                    "footprint": {"x": 0, "width": 1},
                },
                "collisionGrid": None,
                "electedLicense": "CC-BY-SA-4.0",
                "licenseShareAlike": True,
            },
        ],
    }


def tree_bytes(root: Path) -> dict[str, bytes]:
    return {
        path.relative_to(root).as_posix(): path.read_bytes()
        for path in root.rglob("*")
        if path.is_file()
    }


def materialization_siblings(root: Path, output_name: str) -> list[Path]:
    return [
        path
        for path in (
            root / f".{output_name}.materialize.staging",
            root / f".{output_name}.materialize.previous",
        )
        if path.exists() or path.is_symlink()
    ]


class EntityCollectionExporterTests(unittest.TestCase):
    def test_tracked_manifest_adds_the_home_set_without_drifting_the_original_collection(
        self,
    ) -> None:
        manifest = exporter.load_manifest()
        document = exporter.build_collection(manifest)
        home_items = [item for item in manifest["items"] if is_home_furnishing(item)]
        original_items = [item for item in manifest["items"] if is_original(item)]
        second_cut = [
            item for item in manifest["items"] if item["namespace"] == SECOND_CUT_NAMESPACE
        ]
        third_cut = [
            item for item in manifest["items"] if item["namespace"] == THIRD_CUT_NAMESPACE
        ]
        drawn = [
            item
            for item in manifest["items"]
            if item["namespace"].startswith(DRAWN)
            and item["namespace"] != SHELTER_NAMESPACE
            and not is_home_state(item)
        ]
        sets_before = {
            item["presentationCategory"]
            for item in manifest["items"]
            if not item["namespace"].startswith(DRAWN)
        }
        baseline_document = {
            **document,
            "collection": [
                entry for entry in document["collection"] if is_original(entry)
            ],
        }
        encoded_baseline = json.dumps(
            baseline_document,
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode()

        self.assertEqual(manifest["itemCount"], COUNTED_ITEM_COUNT + len(drawn))
        self.assertEqual(len(home_items), HOME_FURNISHING_ITEM_COUNT)
        self.assertEqual(len(original_items), BASELINE_ITEM_COUNT)
        self.assertEqual(len(second_cut), SECOND_CUT_ITEM_COUNT)
        self.assertEqual(
            len([item for item in second_cut if not is_home_furnishing(item)]),
            SECOND_CUT_OUTDOOR_ITEM_COUNT,
        )
        self.assertEqual(len(third_cut), THIRD_CUT_ITEM_COUNT)
        self.assertFalse(any(is_home_furnishing(item) for item in third_cut))
        self.assertEqual(
            {item["presentationCategory"] for item in third_cut},
            {"mt-blacksmithing", "mt-civic-fixture", "mt-farm-furnishing"},
        )
        # The drawn props add no set of their own either.
        self.assertFalse(any(is_home_furnishing(item) for item in drawn))
        self.assertEqual(
            [item for item in drawn if item["presentationCategory"] not in sets_before],
            [],
        )
        self.assertEqual(
            {item["prefabName"] for item in home_items},
            EXPECTED_HOME_FURNISHING_PREFABS,
        )
        self.assertEqual(len(baseline_document["collection"]), BASELINE_ITEM_COUNT)
        self.assertEqual(
            len(
                {
                    item["sourceAtlas"]["packName"]
                    for item in manifest["items"]
                    if not item["namespace"].startswith(DRAWN)
                }
            ),
            33,
        )
        everyday = [item for item in manifest["items"] if item["namespace"].startswith(EVERYDAY)]
        self.assertEqual(len(everyday), EVERYDAY_ITEM_COUNT)
        home_states = [item for item in manifest["items"] if is_home_state(item)]
        self.assertEqual(len(home_states), HOME_STATES_ITEM_COUNT)
        self.assertLessEqual({item["presentationCategory"] for item in home_states}, sets_before)
        shelter = [item for item in manifest["items"] if item["namespace"] == SHELTER_NAMESPACE]
        self.assertEqual(len(shelter), SHELTER_ITEM_COUNT)
        self.assertFalse(any(is_home_furnishing(item) for item in shelter))
        self.assertLessEqual({item["presentationCategory"] for item in shelter}, sets_before)
        self.assertEqual(
            len({item["presentationCategory"] for item in manifest["items"]}),
            59,
        )
        self.assertTrue(
            all(item["presentationCategory"] == HOME_FURNISHING_TAG for item in home_items)
        )
        self.assertEqual(
            hashlib.sha256(encoded_baseline).hexdigest(),
            BASELINE_COLLECTION_PROJECTION_SHA256,
        )

        by_id = {entry["id"]: entry for entry in document["collection"]}
        self.assertEqual(
            by_id["mt:reviewed-city-inside:BRAZIER_BOWL_UNLIT"]["tags"],
            ["mt-furnishing"],
        )
        self.assertEqual(by_id["mt:trees-dead:TREE_DEAD_LARGE"]["tags"], ["mt-flora"])
        # All but the cars, which are MinZinn's.
        for item in manifest["items"]:
            cars = item["namespace"] == "cars"
            self.assertEqual(item["licenseShareAlike"], not cars, item["manifestKey"])
            self.assertEqual(
                item["electedLicense"],
                "CC-BY-4.0" if cars else "CC-BY-SA-4.0",
                item["manifestKey"],
            )

        for item in home_items:
            self.assertEqual(item["tags"], [HOME_FURNISHING_TAG], item["manifestKey"])
            self.assertEqual(
                item["imagePath"],
                f"props/{item['namespace']}/{item['prefabName']}.png",
                item["manifestKey"],
            )
            self.assertNotIn("\\", item["imagePath"], item["manifestKey"])
            self.assertNotIn("..", Path(item["imagePath"]).parts, item["manifestKey"])
            geometry = item["geometry"]
            expected_collision_row = EXPECTED_HOME_FURNISHING_COLLISION_ROWS[item["prefabName"]]
            if expected_collision_row is None:
                self.assertEqual(geometry["footprintRows"], 0, item["manifestKey"])
                self.assertIsNone(item["collisionGrid"], item["manifestKey"])
            else:
                # The claimable tenement floor is 7x5 inside its 9x7 shell.
                # Domestic collisions stay a small contact band within it.
                # Only a sofa seen end on stands on two rows.
                expected_rows = (
                    expected_collision_row
                    if isinstance(expected_collision_row[0], list)
                    else [expected_collision_row]
                )
                self.assertLessEqual(geometry["footprint"]["width"], 3, item["manifestKey"])
                self.assertEqual(geometry["footprintRows"], len(expected_rows), item["manifestKey"])
                self.assertLessEqual(geometry["footprintRows"], 2, item["manifestKey"])
                self.assertEqual(geometry["footprint"]["x"], 0, item["manifestKey"])
                self.assertEqual(
                    geometry["footprint"]["width"],
                    len(expected_rows[0]),
                    item["manifestKey"],
                )
                self.assertEqual(
                    item["collisionGrid"],
                    [[0] * geometry["width"] for _ in range(geometry["overheadRows"])]
                    + expected_rows,
                    item["manifestKey"],
                )
                self.assertLess(
                    geometry["footprint"]["width"] * geometry["footprintRows"],
                    7,
                    item["manifestKey"],
                )

        for name in ("CHAIR_N", "CHAIR_S", "TABLE_ROUND"):
            promoted = next(item for item in home_items if item["prefabName"] == name)
            self.assertEqual(promoted["geometry"]["width"], 1, name)
            self.assertEqual(promoted["geometry"]["height"], 1, name)
            self.assertEqual(promoted["geometry"]["footprintRows"], 1, name)
            self.assertEqual(promoted["geometry"]["footprint"], {"x": 0, "width": 1}, name)
            self.assertEqual(promoted["collisionGrid"], [[1]], name)

    def test_materializes_without_deriving_metadata_and_reruns_byte_identically(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            atlas = root / "assets" / "test" / "atlas.png"
            atlas.parent.mkdir(parents=True)
            Image.new("RGBA", (32, 32), (140, 90, 40, 255)).save(atlas)
            manifest_path = root / "manifest.json"
            manifest_path.write_text(
                json.dumps(synthetic_manifest("assets/test/atlas.png")), encoding="utf-8"
            )

            manifest = exporter.load_manifest(manifest_path)
            document = exporter.build_collection(manifest)
            output = root / "output"
            exporter.materialize_entity_collection(manifest, document, output, source_root=root)
            by_id = {entry["id"]: entry for entry in document["collection"]}

            self.assertEqual(set(by_id), {"mt:containers:BOTTLE_BLUE", "mt:reviewed-camp:FIRE_PIT"})
            self.assertEqual(by_id["mt:containers:BOTTLE_BLUE"]["tags"], ["mt-containers"])
            self.assertEqual(by_id["mt:containers:BOTTLE_BLUE"]["collisionGrid"], [[1]])
            self.assertNotIn("collisionGrid", by_id["mt:reviewed-camp:FIRE_PIT"])
            self.assertEqual(
                json.loads((output / "PropCollection.json").read_text(encoding="utf-8")),
                document,
            )
            with Image.open(output / "props" / "reviewed-camp" / "FIRE_PIT.png") as image:
                self.assertEqual(image.size, (32, 32))
            self.assertEqual(stat.S_IMODE(output.stat().st_mode), 0o755)
            self.assertEqual(materialization_siblings(root, output.name), [])

            first_materialization = tree_bytes(output)
            exporter.materialize_entity_collection(manifest, document, output, source_root=root)
            self.assertEqual(tree_bytes(output), first_materialization)
            self.assertEqual(materialization_siblings(root, output.name), [])

    def test_replaces_existing_tree_and_removes_retired_files(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            atlas = root / "assets" / "test" / "atlas.png"
            atlas.parent.mkdir(parents=True)
            Image.new("RGBA", (32, 32), (140, 90, 40, 255)).save(atlas)
            manifest_path = root / "manifest.json"
            manifest_path.write_text(
                json.dumps(synthetic_manifest("assets/test/atlas.png")), encoding="utf-8"
            )
            manifest = exporter.load_manifest(manifest_path)
            document = exporter.build_collection(manifest)
            output = root / "output"
            exporter.materialize_entity_collection(manifest, document, output, source_root=root)
            stale = output / "props" / "retired" / "OLD_PROP.png"
            stale.parent.mkdir(parents=True)
            stale.write_bytes(b"retired")
            output.chmod(0o750)

            exporter.materialize_entity_collection(manifest, document, output, source_root=root)

            self.assertFalse(stale.exists())
            self.assertEqual(stat.S_IMODE(output.stat().st_mode), 0o750)
            self.assertEqual(
                set(tree_bytes(output)),
                {
                    "PropCollection.json",
                    "props/containers/BOTTLE_BLUE.png",
                    "props/reviewed-camp/FIRE_PIT.png",
                },
            )
            self.assertEqual(materialization_siblings(root, output.name), [])

    def test_staging_failure_preserves_existing_tree_and_cleans_partial_output(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            atlas = root / "assets" / "test" / "atlas.png"
            atlas.parent.mkdir(parents=True)
            Image.new("RGBA", (32, 32), (140, 90, 40, 255)).save(atlas)
            raw_manifest = synthetic_manifest("assets/test/atlas.png")
            manifest_path = root / "manifest.json"
            manifest_path.write_text(json.dumps(raw_manifest), encoding="utf-8")
            good_manifest = exporter.load_manifest(manifest_path)
            good_document = exporter.build_collection(good_manifest)
            output = root / "output"
            exporter.materialize_entity_collection(
                good_manifest, good_document, output, source_root=root
            )

            raw_manifest["items"][1]["sourceAtlas"]["path"] = "assets/test/missing.png"
            manifest_path.write_text(json.dumps(raw_manifest), encoding="utf-8")
            manifest = exporter.load_manifest(manifest_path)
            document = exporter.build_collection(manifest)
            before = tree_bytes(output)

            with self.assertRaises(FileNotFoundError):
                exporter.materialize_entity_collection(manifest, document, output, source_root=root)

            self.assertEqual(tree_bytes(output), before)
            self.assertEqual(materialization_siblings(root, output.name), [])

    def test_verification_failure_preserves_existing_tree_and_cleans_staging(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            atlas = root / "assets" / "test" / "atlas.png"
            atlas.parent.mkdir(parents=True)
            Image.new("RGBA", (32, 32), (140, 90, 40, 255)).save(atlas)
            manifest_path = root / "manifest.json"
            manifest_path.write_text(
                json.dumps(synthetic_manifest("assets/test/atlas.png")), encoding="utf-8"
            )
            manifest = exporter.load_manifest(manifest_path)
            document = exporter.build_collection(manifest)
            output = root / "output"
            exporter.materialize_entity_collection(manifest, document, output, source_root=root)
            before = tree_bytes(output)
            real_emit = exporter.emit_prop_images

            def emit_with_unexpected_file(
                staged_manifest: dict,
                staged_output: Path,
                source_root: Path,
            ) -> None:
                real_emit(staged_manifest, staged_output, source_root=source_root)
                (Path(staged_output) / "UNEXPECTED.txt").write_text("unexpected", encoding="utf-8")

            with mock.patch.object(
                exporter, "emit_prop_images", side_effect=emit_with_unexpected_file
            ):
                with self.assertRaisesRegex(ValueError, "file set differs"):
                    exporter.materialize_entity_collection(
                        manifest, document, output, source_root=root
                    )

            self.assertEqual(tree_bytes(output), before)
            self.assertEqual(materialization_siblings(root, output.name), [])

    def test_install_failure_rolls_back_existing_tree_and_cleans_staging(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            atlas = root / "assets" / "test" / "atlas.png"
            atlas.parent.mkdir(parents=True)
            Image.new("RGBA", (32, 32), (140, 90, 40, 255)).save(atlas)
            manifest_path = root / "manifest.json"
            manifest_path.write_text(
                json.dumps(synthetic_manifest("assets/test/atlas.png")), encoding="utf-8"
            )
            manifest = exporter.load_manifest(manifest_path)
            document = exporter.build_collection(manifest)
            output = root / "output"
            exporter.materialize_entity_collection(manifest, document, output, source_root=root)
            before = tree_bytes(output)
            real_replace = exporter.os.replace
            replace_calls = 0

            def fail_install(source: str, destination: str, **kwargs: int) -> None:
                nonlocal replace_calls
                replace_calls += 1
                if replace_calls == 2:
                    raise OSError("injected install failure")
                real_replace(source, destination, **kwargs)

            with mock.patch.object(exporter.os, "replace", side_effect=fail_install):
                with self.assertRaisesRegex(OSError, "injected install failure"):
                    exporter.materialize_entity_collection(
                        manifest, document, output, source_root=root
                    )

            self.assertEqual(replace_calls, 3)
            self.assertEqual(tree_bytes(output), before)
            self.assertEqual(materialization_siblings(root, output.name), [])

    def test_next_run_restores_backup_after_interruption_between_renames(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            atlas = root / "assets" / "test" / "atlas.png"
            atlas.parent.mkdir(parents=True)
            Image.new("RGBA", (32, 32), (140, 90, 40, 255)).save(atlas)
            raw_manifest = synthetic_manifest("assets/test/atlas.png")
            manifest_path = root / "manifest.json"
            manifest_path.write_text(json.dumps(raw_manifest), encoding="utf-8")
            good_manifest = exporter.load_manifest(manifest_path)
            good_document = exporter.build_collection(good_manifest)
            prior_output = root / "prior-output"
            exporter.materialize_entity_collection(
                good_manifest, good_document, prior_output, source_root=root
            )

            output = root / "output"
            backup = root / ".output.materialize.previous"
            staging = root / ".output.materialize.staging"
            prior_output.rename(backup)
            backup.chmod(0o750)
            staging.mkdir()
            (staging / "partial.png").write_bytes(b"uncommitted")
            before = tree_bytes(backup)

            with mock.patch.object(
                exporter,
                "emit_prop_images",
                side_effect=FileNotFoundError("injected staging failure"),
            ):
                with self.assertRaises(FileNotFoundError):
                    exporter.materialize_entity_collection(
                        good_manifest, good_document, output, source_root=root
                    )

            self.assertEqual(tree_bytes(output), before)
            self.assertEqual(stat.S_IMODE(output.stat().st_mode), 0o750)
            self.assertEqual(materialization_siblings(root, output.name), [])

    def test_next_run_retires_backup_after_verified_tree_was_installed(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            atlas = root / "assets" / "test" / "atlas.png"
            atlas.parent.mkdir(parents=True)
            Image.new("RGBA", (32, 32), (140, 90, 40, 255)).save(atlas)
            raw_manifest = synthetic_manifest("assets/test/atlas.png")
            manifest_path = root / "manifest.json"
            manifest_path.write_text(json.dumps(raw_manifest), encoding="utf-8")
            good_manifest = exporter.load_manifest(manifest_path)
            good_document = exporter.build_collection(good_manifest)
            output = root / "output"
            exporter.materialize_entity_collection(
                good_manifest, good_document, output, source_root=root
            )
            prior_output = root / "prior-output"
            exporter.materialize_entity_collection(
                good_manifest, good_document, prior_output, source_root=root
            )
            backup = root / ".output.materialize.previous"
            prior_output.rename(backup)
            before = tree_bytes(output)

            with mock.patch.object(
                exporter,
                "emit_prop_images",
                side_effect=FileNotFoundError("injected staging failure"),
            ):
                with self.assertRaises(FileNotFoundError):
                    exporter.materialize_entity_collection(
                        good_manifest, good_document, output, source_root=root
                    )

            self.assertEqual(tree_bytes(output), before)
            self.assertEqual(materialization_siblings(root, output.name), [])

    def test_ambiguous_recovery_preserves_output_backup_and_staging(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            atlas = root / "assets" / "test" / "atlas.png"
            atlas.parent.mkdir(parents=True)
            Image.new("RGBA", (32, 32), (140, 90, 40, 255)).save(atlas)
            manifest_path = root / "manifest.json"
            manifest_path.write_text(
                json.dumps(synthetic_manifest("assets/test/atlas.png")), encoding="utf-8"
            )
            manifest = exporter.load_manifest(manifest_path)
            document = exporter.build_collection(manifest)
            output = root / "output"
            prior_output = root / "prior-output"
            exporter.materialize_entity_collection(manifest, document, output, source_root=root)
            exporter.materialize_entity_collection(
                manifest, document, prior_output, source_root=root
            )
            backup = root / ".output.materialize.previous"
            prior_output.rename(backup)
            stale = output / "props" / "retired" / "OLD_PROP.png"
            stale.parent.mkdir(parents=True)
            stale.write_bytes(b"stale")
            staging = root / ".output.materialize.staging"
            staging.mkdir()
            (staging / "partial.png").write_bytes(b"partial")
            before_output = tree_bytes(output)
            before_backup = tree_bytes(backup)
            before_staging = tree_bytes(staging)

            with self.assertRaisesRegex(ValueError, "ambiguous interrupted swap output"):
                exporter.materialize_entity_collection(manifest, document, output, source_root=root)

            self.assertEqual(tree_bytes(output), before_output)
            self.assertEqual(tree_bytes(backup), before_backup)
            self.assertEqual(tree_bytes(staging), before_staging)

    def test_cli_rejects_current_directory_without_modifying_it(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            manifest_path = root / "manifest.json"
            manifest_path.write_text(
                json.dumps(synthetic_manifest("assets/test/atlas.png")), encoding="utf-8"
            )
            manifest = exporter.load_manifest(manifest_path)
            output = root / "output"
            output.mkdir()
            before = tree_bytes(output)
            original_cwd = Path.cwd()

            try:
                exporter.os.chdir(output)
                with (
                    mock.patch.object(exporter, "load_manifest", return_value=manifest),
                    mock.patch.object(exporter.sys, "argv", [str(SCRIPT), "."]),
                ):
                    with self.assertRaisesRegex(ValueError, "protected broad path"):
                        exporter.main()
            finally:
                exporter.os.chdir(original_cwd)

            self.assertEqual(tree_bytes(output), before)
            self.assertEqual(materialization_siblings(root, output.name), [])

    def test_rejects_nonempty_foreign_target_without_modifying_it(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            manifest_path = root / "manifest.json"
            manifest_path.write_text(
                json.dumps(synthetic_manifest("assets/test/atlas.png")), encoding="utf-8"
            )
            manifest = exporter.load_manifest(manifest_path)
            document = exporter.build_collection(manifest)
            foreign = root / "foreign"
            (foreign / ".git").mkdir(parents=True)
            (foreign / ".git" / "config").write_text("[core]\n", encoding="utf-8")
            (foreign / "package.json").write_text('{"private":true}\n', encoding="utf-8")
            before = tree_bytes(foreign)

            with self.assertRaisesRegex(ValueError, "not emitter-owned"):
                exporter.materialize_entity_collection(
                    manifest,
                    document,
                    foreign,
                    source_root=root,
                )

            self.assertEqual(tree_bytes(foreign), before)
            self.assertEqual(materialization_siblings(root, foreign.name), [])

    def test_existing_empty_custom_output_is_allowed(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            atlas = root / "assets" / "test" / "atlas.png"
            atlas.parent.mkdir(parents=True)
            Image.new("RGBA", (32, 32), (140, 90, 40, 255)).save(atlas)
            manifest_path = root / "manifest.json"
            manifest_path.write_text(
                json.dumps(synthetic_manifest("assets/test/atlas.png")), encoding="utf-8"
            )
            manifest = exporter.load_manifest(manifest_path)
            document = exporter.build_collection(manifest)
            output = root / "custom-output"
            output.mkdir()

            exporter.materialize_entity_collection(manifest, document, output, source_root=root)

            self.assertEqual(
                set(tree_bytes(output)),
                {
                    "PropCollection.json",
                    "props/containers/BOTTLE_BLUE.png",
                    "props/reviewed-camp/FIRE_PIT.png",
                },
            )

    def test_noncooperating_target_swap_is_detected_before_retirement(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            atlas = root / "assets" / "test" / "atlas.png"
            atlas.parent.mkdir(parents=True)
            Image.new("RGBA", (32, 32), (140, 90, 40, 255)).save(atlas)
            manifest_path = root / "manifest.json"
            manifest_path.write_text(
                json.dumps(synthetic_manifest("assets/test/atlas.png")), encoding="utf-8"
            )
            manifest = exporter.load_manifest(manifest_path)
            document = exporter.build_collection(manifest)
            output = root / "output"
            alternate = root / "alternate"
            original_saved = root / "original-saved"
            exporter.materialize_entity_collection(manifest, document, output, source_root=root)
            exporter.materialize_entity_collection(manifest, document, alternate, source_root=root)
            original_bytes = tree_bytes(output)
            alternate_bytes = tree_bytes(alternate)
            real_emit = exporter.emit_prop_images

            def emit_then_swap_target(
                staged_manifest: dict,
                staged_output: Path,
                source_root: Path,
            ) -> None:
                real_emit(staged_manifest, staged_output, source_root=source_root)
                output.rename(original_saved)
                alternate.rename(output)

            with mock.patch.object(exporter, "emit_prop_images", side_effect=emit_then_swap_target):
                with self.assertRaisesRegex(RuntimeError, "output changed"):
                    exporter.materialize_entity_collection(
                        manifest, document, output, source_root=root
                    )

            self.assertEqual(tree_bytes(original_saved), original_bytes)
            self.assertEqual(tree_bytes(output), alternate_bytes)
            self.assertEqual(materialization_siblings(root, output.name), [])

    def test_rejects_file_and_symlink_targets_without_modifying_them(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            manifest_path = root / "manifest.json"
            manifest_path.write_text(
                json.dumps(synthetic_manifest("assets/test/atlas.png")), encoding="utf-8"
            )
            manifest = exporter.load_manifest(manifest_path)
            document = exporter.build_collection(manifest)
            output = root / "output"
            output.write_bytes(b"not-a-directory")

            with self.assertRaisesRegex(ValueError, "not a directory"):
                exporter.materialize_entity_collection(manifest, document, output, source_root=root)
            self.assertEqual(output.read_bytes(), b"not-a-directory")

            output.unlink()
            real_target = root / "real-output"
            real_target.mkdir()
            output.symlink_to(real_target, target_is_directory=True)
            with (
                mock.patch.object(exporter, "load_manifest", return_value=manifest),
                mock.patch.object(exporter.sys, "argv", [str(SCRIPT), str(output)]),
            ):
                with self.assertRaisesRegex(ValueError, "symlinked output"):
                    exporter.main()
            self.assertTrue(output.is_symlink())
            self.assertEqual(list(real_target.iterdir()), [])

    def test_rejects_manifest_collision_or_path_drift(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            manifest = synthetic_manifest("assets/test/atlas.png")
            manifest["items"][0]["collisionGrid"] = [[7]]
            path = root / "manifest.json"
            path.write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "binary height-by-width grid"):
                exporter.load_manifest(path)

            manifest = synthetic_manifest("../outside.png")
            path.write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "confined POSIX relative path"):
                exporter.load_manifest(path)


class GamePropsTest(unittest.TestCase):
    """A game's props, beside the engine's."""

    def setUp(self) -> None:
        self.manifest = exporter.load_manifest()
        item = {
            key: value for key, value in self.manifest["items"][0].items() if not key.startswith("_")
        }
        self.item = {
            **item,
            "namespace": "authored-mill",
            "prefabName": "MILL_WHEEL",
            "manifestKey": "mt:authored-mill:MILL_WHEEL",
            "imagePath": "props/authored-mill/MILL_WHEEL.png",
            "sourceAtlas": {
                **item["sourceAtlas"],
                "path": "games/mill/assets/mill-art/prefabs-authored-mill.png",
            },
        }

    def joined(self, item: dict[str, object]) -> dict[str, object]:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "games/mill/props/manifest.json"
            path.parent.mkdir(parents=True)
            head = {key: value for key, value in self.manifest.items() if key != "items"}
            path.write_text(json.dumps({**head, "itemCount": 1, "items": [item]}))
            with mock.patch.object(exporter, "REPO", Path(folder)):
                return exporter.with_game(self.manifest, "mill")

    def test_adds_them_to_the_collection(self) -> None:
        before = exporter.build_collection(self.manifest)["collection"]
        after = exporter.build_collection(self.joined(self.item))["collection"]
        added = [entry for entry in after if entry not in before]
        self.assertEqual([entry["id"] for entry in added], ["mt:authored-mill:MILL_WHEEL"])
        self.assertEqual(len(after), len(before) + 1)

    def test_a_game_with_only_ground_brings_no_props_and_stops_nothing(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            props = Path(folder) / "games" / "mill" / "props"
            props.mkdir(parents=True)
            (props / "grounds.json").write_text("[]")
            built: list[int] = []
            with (
                mock.patch.object(exporter, "REPO", Path(folder)),
                mock.patch.object(exporter, "load_manifest", return_value=self.manifest),
                mock.patch.object(
                    exporter,
                    "materialize_entity_collection",
                    side_effect=lambda manifest, *_: built.append(len(manifest["items"])),
                ),
                mock.patch.object(exporter.sys, "argv", ["emit", folder, "--game", "mill"]),
                mock.patch("builtins.print"),
            ):
                exporter.main()
            self.assertEqual(built, [len(self.manifest["items"])])

    def test_cuts_from_the_finished_pictures_a_game_has(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            props = Path(folder) / "games" / "mill" / "props"
            props.mkdir(parents=True)
            with mock.patch.object(exporter, "REPO", Path(folder)):
                self.assertIs(exporter.with_finished(self.manifest, props), self.manifest)
                (props / "finished.json").write_text(
                    json.dumps({"sheets": {"props-doors": "mill-art/doors.png"}})
                )
                finished = exporter.with_finished(self.manifest, props)
        for before, after in zip(self.manifest["items"], finished["items"], strict=True):
            is_door = before["sourceAtlas"]["packName"] == "props-doors"
            path = "games/mill/assets/mill-art/doors.png" if is_door else before["_crop"]["atlasPath"]
            self.assertEqual(after["_crop"], {**before["_crop"], "atlasPath": path})
        # What the collection says of them stays the same.
        self.assertEqual(
            exporter.build_collection(finished), exporter.build_collection(self.manifest)
        )
        self.assertNotEqual(finished["items"], self.manifest["items"])

    def test_refuses_a_name_the_engine_has_and_art_from_elsewhere(self) -> None:
        name = self.manifest["items"][0]["prefabName"]
        twin = {
            **self.item,
            "prefabName": name,
            "manifestKey": f"mt:authored-mill:{name}",
            "imagePath": f"props/authored-mill/{name}.png",
        }
        with self.assertRaisesRegex(ValueError, "there are already props called"):
            self.joined(twin)
        astray = {**self.item, "sourceAtlas": {**self.item["sourceAtlas"], "path": "home/x.png"}}
        with self.assertRaisesRegex(ValueError, "must remain below assets/ or a game's"):
            self.joined(astray)
        with self.assertRaisesRegex(ValueError, "cannot be the folder of a game"):
            exporter.with_game(self.manifest, "../mill")


if __name__ == "__main__":
    unittest.main()
