#!/usr/bin/env python3
"""Focused compliance tests for the LPC -> WOKA compositor.

Run from the repository root:
    python3 packages/avatar-media/tools/test_lpc2woka.py
"""

import importlib.util
import hashlib
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image


MODULE_PATH = Path(__file__).with_name("lpc2woka.py")
SPEC = importlib.util.spec_from_file_location("lpc2woka_under_test", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
lpc2woka = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(lpc2woka)
PROCESSOR_PATH = MODULE_PATH.with_name("process-undead-pack.py")
PROCESSOR_SPEC = importlib.util.spec_from_file_location("process_undead_under_test", PROCESSOR_PATH)
assert PROCESSOR_SPEC is not None and PROCESSOR_SPEC.loader is not None
process_undead = importlib.util.module_from_spec(PROCESSOR_SPEC)
PROCESSOR_SPEC.loader.exec_module(process_undead)
REPO_ROOT = MODULE_PATH.parents[3]
LIVE_CATALOG = REPO_ROOT / "packages" / "avatar-media" / "generated" / "lpc-catalog.json"


class AvatarMediaBoundaryTest(unittest.TestCase):
    def test_canonical_paths_preserve_provenance_and_roster_contracts(self) -> None:
        self.assertEqual(
            lpc2woka.DEFAULT_ROSTER_OUT,
            REPO_ROOT / "packages" / "wa-maps" / ".lpc-wokas",
        )
        self.assertEqual(lpc2woka.MARKER_PROCESSOR, PROCESSOR_PATH)
        processor_bytes = PROCESSOR_PATH.read_bytes()
        self.assertEqual(len(processor_bytes), 4253)
        self.assertEqual(
            hashlib.sha256(processor_bytes).hexdigest(),
            "5fe97e3befbab2ae05053d9ca66c923ffc1690779c255e634f8521669269c17f",
        )
        self.assertEqual(
            LIVE_CATALOG,
            REPO_ROOT / "packages" / "avatar-media" / "generated" / "lpc-catalog.json",
        )

    def test_wa_maps_compatibility_import_resolves_canonical_module(self) -> None:
        adapter_path = REPO_ROOT / "packages" / "wa-maps" / "tools" / "lpc2woka.py"
        module_name = "lpc2woka_compatibility_test"
        adapter_spec = importlib.util.spec_from_file_location(module_name, adapter_path)
        assert adapter_spec is not None and adapter_spec.loader is not None
        adapter = importlib.util.module_from_spec(adapter_spec)
        try:
            adapter_spec.loader.exec_module(adapter)
            self.assertEqual(Path(adapter.__file__).resolve(), MODULE_PATH.resolve())
            self.assertEqual(adapter.DEFAULT_ROSTER_OUT, lpc2woka.DEFAULT_ROSTER_OUT)
        finally:
            sys.modules.pop(module_name, None)


@unittest.skipUnless(
    LIVE_CATALOG.is_file() and lpc2woka.SHEETS.is_dir(),
    "hydrated LPC assets and checked-in character catalog are required",
)
class LiveCatalogProvenanceTest(unittest.TestCase):
    def test_every_advertised_body_variant_has_exact_provenance(self) -> None:
        catalog = json.loads(LIVE_CATALOG.read_text())
        failures = []
        resolved_layers = 0
        validated_layers = set()
        for stem, item in catalog["items"].items():
            variants = item.get("variants") or [""]
            for body in item.get("supportedBodyTypes") or []:
                for color in variants:
                    resolved = lpc2woka.resolve_item(stem, body, color)
                    if resolved is None:
                        failures.append(f"{stem}/{body}/{color}: cataloged but not renderable")
                        continue
                    for z_position, path in resolved:
                        key = (stem, z_position, path)
                        if key in validated_layers:
                            resolved_layers += 1
                            continue
                        try:
                            lpc2woka.resolve_layer_provenance(stem, path, z_position)
                            validated_layers.add(key)
                            resolved_layers += 1
                        except lpc2woka.ProvenanceError as error:
                            failures.append(f"{stem}/{body}/{color}: {error}")
        self.assertEqual(failures, [])
        self.assertGreater(resolved_layers, 0)

    def test_child_wavy_hair_space_variants_select_exact_underscored_files(self) -> None:
        for color in ("light brown", "dark brown", "dark gray"):
            resolved = lpc2woka.resolve_item("hair_wavy_child", "child", color)
            self.assertIsNotNone(resolved)
            self.assertEqual([path.stem for _, path in resolved], [color.replace(" ", "_")])


@unittest.skipUnless(
    (lpc2woka.SHEETS / "body/wheelchair").is_dir(), "hydrated LPC assets are required"
)
class LiveMovesTest(unittest.TestCase):
    """What the game takes for granted about the art (rp-moves.ts, headAt)."""

    @staticmethod
    def moved(frame: Image.Image, right: int, down: int) -> bytes:
        return lpc2woka._moved(frame, right, down).tobytes()

    def test_heads_are_where_the_game_lays_a_face(self) -> None:
        folder = lpc2woka.SHEETS / "head/heads/human"
        shifts = {
            ("sit", 0): ((0, 2), (0, 8), (0, 9)),
            ("sit", 2): ((0, -2), (-3, 0), (3, 0)),
            ("emote", 0): ((0, 0),) * 3,
            ("emote", 1): ((0, 0),) * 3,
            ("emote", 2): ((0, -2), (6, -2), (-6, -2)),
        }
        for head in ("male", "female"):
            walk = Image.open(folder / head / "walk/light.png").convert("RGBA")
            for (animation, column), ways in shifts.items():
                sheet = Image.open(folder / head / animation / "light.png").convert("RGBA")
                for row, shift in zip((2, 1, 3), ways, strict=True):
                    self.assertEqual(
                        self.moved(lpc2woka._frame(walk, 0, row), *shift),
                        lpc2woka._frame(sheet, column, row).tobytes(),
                        f"{head} {animation} {column} {row}",
                    )

    def test_every_face_is_drawn_for_everybody_and_every_wheelchair_rolls(self) -> None:
        for body in ("male", "female", "muscular", "teen", "pregnant"):
            app = {"body_type": body, "skin": "bronze", "layers": {}}
            for definition, eyes in lpc2woka.FACES:
                self.assertIsNotNone(lpc2woka._face_layers(app, definition, eyes), definition)
            app["layers"] = {"wheelchair": {"stem": "wheelchair", "color": "pink"}}
            sheet, _, problems = lpc2woka.build_sheet_with_provenance(app)
            self.assertEqual(problems, [])
            self.assertIsNotNone(sheet)

    @staticmethod
    def moves_of(body: str, **layers: str) -> tuple[Image.Image, set[str]]:
        app = {"body_type": body, "skin": "light", "layers": {}}
        app["layers"] = {kind: {"stem": stem, "color": "black"} for kind, stem in layers.items()}
        sheet, provenance, problems = lpc2woka.build_moves_with_provenance(app)
        assert sheet is not None and provenance is not None, problems
        return sheet, {one["creditSelector"] for one in provenance["sources"]}

    def test_a_muscular_body_has_arms_in_the_sleeves_of_another_cut(self) -> None:
        shirt = {"clothes": "torso_clothes_longsleeve2"}
        muscular, credited = self.moves_of("muscular", **shirt)
        male, _ = self.moves_of("male", **shirt)
        row = 0
        for name, _, turns in lpc2woka.MOVES:
            height = 4 if turns else 1
            box = (0, row * 64, muscular.width, (row + height) * 64)
            is_lent = muscular.crop(box).tobytes() == male.crop(box).tobytes()
            self.assertEqual(is_lent, name in {"shoot", "emote", "run"}, name)
            row += height
        self.assertLessEqual({"body/bodies/male", "body/bodies/muscular"}, credited)

    def test_a_muscular_body_is_lent_only_the_moves_nobody_drew(self) -> None:
        # Their own pantaloons have an empty picture of somebody waving.
        muscular, credited = self.moves_of("muscular", legs="legs_pantaloons")
        male, _ = self.moves_of("male", legs="legs_pantaloons")
        row = 0
        for name, _, turns in lpc2woka.MOVES:
            height = 4 if turns else 1
            box = (0, row * 64, muscular.width, (row + height) * 64)
            is_lent = muscular.crop(box).tobytes() == male.crop(box).tobytes()
            self.assertEqual(is_lent, name in {"shoot", "emote"}, name)
            row += height
        self.assertLessEqual({"body/bodies/male", "body/bodies/muscular"}, credited)

    def test_only_the_muscular_body_borrows_clothes_and_never_a_body(self) -> None:
        shirt = "torso_clothes_tshirt"
        self.assertEqual(
            lpc2woka.resolve_item(shirt, "muscular", "black"),
            lpc2woka.resolve_item(shirt, "male", "black"),
        )
        self.assertIsNotNone(lpc2woka.resolve_item("body_skeleton", "male", "skeleton"))
        self.assertIsNone(lpc2woka.resolve_item("body_skeleton", "muscular", "skeleton"))
        own = lpc2woka.resolve_item("legs_pantaloons", "muscular", "black")
        self.assertIn("muscular", str(own))


@unittest.skipUnless(lpc2woka.SHEETS.is_dir(), "hydrated LPC assets are required")
class HeldWeaponTest(unittest.TestCase):
    def test_every_weapon_has_its_two_halves_and_credits(self) -> None:
        for name in lpc2woka.HELD:
            sheet, provenance = lpc2woka.build_held_with_provenance(name)
            frame = sheet.height // 8
            self.assertIn(frame, (64, 192))
            self.assertEqual(sheet.width % frame, 0)
            self.assertIsNotNone(sheet.getbbox())
            self.assertEqual(len(provenance["sources"]), 2)
            self.assertNotEqual(provenance["electedLicenses"], [])

    def test_the_game_knows_the_same_weapons_and_the_size_of_their_frames(self) -> None:
        source = (REPO_ROOT / "packages/api/src/chat/rp-moves.ts").read_text()
        listed = re.search(r"export const HELD = \{(.*?)\}", source, re.S)[1]
        known = {name: int(size) for name, size in re.findall(r"(\w+): (\d+)", listed)}
        built = {
            name: lpc2woka.build_held_with_provenance(name)[0].height // 8 for name in lpc2woka.HELD
        }
        self.assertEqual(known, built)


class WokaProvenanceTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.original_paths = (
            lpc2woka.ULPC,
            lpc2woka.SHEETS,
            lpc2woka.DEFS,
            lpc2woka.MARKER_BODIES,
            lpc2woka.MARKER_PROCESSOR,
        )
        lpc2woka.ULPC = self.root / "universal-lpc-generator"
        lpc2woka.SHEETS = lpc2woka.ULPC / "spritesheets"
        lpc2woka.DEFS = lpc2woka.ULPC / "sheet_definitions"
        lpc2woka.MARKER_BODIES = lpc2woka.ULPC / "undead"
        lpc2woka.MARKER_PROCESSOR = PROCESSOR_PATH
        lpc2woka.DEFS.mkdir(parents=True)
        lpc2woka._DEF_CACHE.clear()
        self.addCleanup(self.restore_paths)

    def restore_paths(self) -> None:
        (
            lpc2woka.ULPC,
            lpc2woka.SHEETS,
            lpc2woka.DEFS,
            lpc2woka.MARKER_BODIES,
            lpc2woka.MARKER_PROCESSOR,
        ) = self.original_paths
        lpc2woka._DEF_CACHE.clear()

    def test_convert_retiles_native_frames_without_resampling(self) -> None:
        source = Image.new("RGBA", (9 * lpc2woka.FRAME, 4 * lpc2woka.FRAME), (0, 0, 0, 0))
        for row in range(4):
            for column in range(9):
                source.putpixel(
                    (column * lpc2woka.FRAME + 7, row * lpc2woka.FRAME + 11),
                    (column * 20, row * 50, 127, 255),
                )

        converted = lpc2woka.convert(source)

        self.assertEqual(converted.size, (192, 256))
        for output_row, source_row in enumerate(lpc2woka.WA_ROWS):
            for output_column, source_column in enumerate(lpc2woka.FRAME_COLS):
                expected = source.crop(
                    (
                        source_column * lpc2woka.FRAME,
                        source_row * lpc2woka.FRAME,
                        (source_column + 1) * lpc2woka.FRAME,
                        (source_row + 1) * lpc2woka.FRAME,
                    )
                )
                actual = converted.crop(
                    (
                        output_column * lpc2woka.OUT_FRAME,
                        output_row * lpc2woka.OUT_FRAME,
                        (output_column + 1) * lpc2woka.OUT_FRAME,
                        (output_row + 1) * lpc2woka.OUT_FRAME,
                    )
                )
                self.assertEqual(actual.tobytes(), expected.tobytes())

    def write_definition(self, stem: str, definition: dict) -> None:
        (lpc2woka.DEFS / f"{stem}.json").write_text(json.dumps(definition))
        lpc2woka._DEF_CACHE.pop(stem, None)

    def write_sheet(self, relative: str) -> Path:
        path = lpc2woka.SHEETS / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        image = Image.new("RGBA", (576, 256), (0, 0, 0, 0))
        image.putpixel((0, 0), (255, 255, 255, 255))
        image.save(path)
        return path

    @staticmethod
    def digest(content: bytes) -> dict:
        return {"sha256": hashlib.sha256(content).hexdigest(), "byteLength": len(content)}

    def install_marker_manifest(self) -> dict[str, Path]:
        lpc2woka.MARKER_BODIES.mkdir(parents=True, exist_ok=True)
        for notice_name in lpc2woka.MARKER_NOTICE_PATHS:
            (lpc2woka.ULPC / notice_name).write_bytes(f"notice:{notice_name}".encode())
        raw_root = lpc2woka.ULPC.parent / "undead lpc pack"
        raw_root.mkdir()
        entries = []
        outputs = {}
        for index, (slug, raw_name) in enumerate(lpc2woka.MARKER_RAW_IDENTITIES.items()):
            raw_bytes = f"raw:{slug}".encode()
            (raw_root / raw_name).write_bytes(raw_bytes)
            output_path = lpc2woka.MARKER_BODIES / f"{slug}.png"
            image = Image.new("RGBA", (576, 256), (index, 0, 0, 255))
            image.save(output_path)
            output_bytes = output_path.read_bytes()
            outputs[slug] = output_path
            entries.append(
                {
                    "slug": slug,
                    "raw": {"file": raw_name, **self.digest(raw_bytes)},
                    "crop": list(lpc2woka.MARKER_CROP),
                    "output": {"file": f"{slug}.png", **self.digest(output_bytes)},
                }
            )
        processor_bytes = lpc2woka.MARKER_PROCESSOR.read_bytes()
        manifest = {
            "schemaVersion": 1,
            "originUrl": lpc2woka.MARKER_BODY_URL,
            "tool": {
                "file": lpc2woka.MARKER_PROCESSOR.name,
                "version": lpc2woka.MARKER_PROCESSOR_VERSION,
                **self.digest(processor_bytes),
            },
            "noticeClosure": [
                {
                    "path": notice_name,
                    **self.digest((lpc2woka.ULPC / notice_name).read_bytes()),
                }
                for notice_name in lpc2woka.MARKER_NOTICE_PATHS
            ],
            "entries": entries,
        }
        (lpc2woka.MARKER_BODIES / "manifest.json").write_text(json.dumps(manifest, sort_keys=True))
        return outputs

    @staticmethod
    def credit(file: str, licenses: list[str]) -> dict:
        return {
            "file": file,
            "notes": "test credit",
            "authors": ["Test Artist"],
            "licenses": licenses,
            "urls": ["https://example.test/source"],
        }

    def install_body_fixture(self) -> None:
        self.write_sheet("body/bodies/male/walk/light.png")
        self.write_sheet("body/bodies/muscular/walk/light.png")
        self.write_sheet("head/heads/human/male/walk/light.png")
        self.write_definition(
            "body",
            {
                "match_body_color": True,
                "layer_1": {
                    "zPos": 10,
                    "male": "body/bodies/male/",
                    "muscular": "body/bodies/muscular/",
                },
                "credits": [
                    self.credit("body/bodies/male", ["OGA-BY 3.0", "CC-BY-SA 3.0"]),
                    self.credit("body/bodies/muscular", ["CC-BY-SA 3.0", "GPL 3.0"]),
                ],
            },
        )
        self.write_definition(
            "heads_human_male",
            {
                "match_body_color": True,
                "layer_1": {
                    "zPos": 100,
                    "male": "head/heads/human/male/",
                    "muscular": "head/heads/human/male/",
                },
                "credits": [self.credit("head/heads/human/male", ["OGA-BY 3.0"])],
            },
        )

    def test_exact_muscular_credit_forces_share_alike(self) -> None:
        """The male clean grant must not mask the selected muscular SA grant."""
        self.install_body_fixture()

        _, male, male_problems = lpc2woka.build_sheet_with_provenance(
            {"body_type": "male", "body_base": "human", "skin": "light", "layers": {}}
        )
        _, muscular, muscular_problems = lpc2woka.build_sheet_with_provenance(
            {
                "body_type": "muscular",
                "body_base": "human",
                "skin": "light",
                "layers": {},
            }
        )

        self.assertEqual(male_problems, [])
        self.assertIsNotNone(male)
        self.assertFalse(male["shareAlike"])
        self.assertEqual(muscular_problems, [])
        self.assertIsNotNone(muscular)
        self.assertTrue(muscular["shareAlike"])
        body_source = next(
            source for source in muscular["sources"] if source["definition"].endswith("/body.json")
        )
        self.assertEqual(body_source["creditSelector"], "body/bodies/muscular")
        self.assertEqual(body_source["credits"][0]["electedLicense"], "CC-BY-SA 3.0")

    def moves_fixture(self) -> dict:
        """A body and head drawn for every move, each frame in a color that says which."""
        self.install_body_fixture()
        for folder in ("body/bodies/male", "head/heads/human/male"):
            for number, (animation, frames, turns) in enumerate(lpc2woka.MOVES):
                rows = 4 if turns else 1
                size = (frames * lpc2woka.FRAME, rows * lpc2woka.FRAME)
                image = Image.new("RGBA", size, (0, 0, 0, 0))
                if folder.startswith("body"):
                    for row in range(rows):
                        for column in range(frames):
                            at = (column * lpc2woka.FRAME + 9, row * lpc2woka.FRAME + 9)
                            image.putpixel(at, (number + 1, row + 1, column + 1, 255))
                path = lpc2woka.SHEETS / folder / animation / "light.png"
                path.parent.mkdir(parents=True, exist_ok=True)
                image.save(path)
        return {"body_type": "male", "body_base": "human", "skin": "light", "layers": {}}

    def test_moves_are_stacked_in_order_and_turned_like_the_walk(self) -> None:
        sheet, provenance, problems = lpc2woka.build_moves_with_provenance(self.moves_fixture())

        self.assertEqual(problems, [])
        assert sheet is not None and provenance is not None
        self.assertEqual(sheet.size, (13 * lpc2woka.FRAME, lpc2woka.MOVES_ROWS * lpc2woka.FRAME))
        top = 0
        for number, (_, frames, turns) in enumerate(lpc2woka.MOVES):
            for row, drawn_row in enumerate(lpc2woka.WA_ROWS if turns else (0,)):
                at = ((frames - 1) * lpc2woka.FRAME + 9, (top + row) * lpc2woka.FRAME + 9)
                self.assertEqual(sheet.getpixel(at), (number + 1, drawn_row + 1, frames, 255))
            top += 4 if turns else 1
        # The game counts on it (packages/api/src/chat/rp-moves.ts).
        self.assertEqual(top, 29)
        self.assertEqual(lpc2woka.MOVES_ROWS, top + 5)
        self.assertEqual(provenance["changeStatement"], lpc2woka.MOVES_CHANGE_STATEMENT)
        self.assertIn("body/bodies/male/hurt/light.png", provenance["usedLayerPaths"])
        # Everything it was drawn from is still credited.
        self.assertEqual(len(provenance["sources"]), len(provenance["usedLayerPaths"]))

    def test_clothes_without_art_for_a_move_are_shown_as_they_stand(self) -> None:
        appearance = self.moves_fixture()
        for animation in ("sit", "hurt"):
            (lpc2woka.SHEETS / f"head/heads/human/male/{animation}/light.png").unlink()
        # The walk's head has one pixel, top left of the row facing away.
        sheet, _, problems = lpc2woka.build_moves_with_provenance(appearance)

        self.assertEqual(problems, [])
        assert sheet is not None
        away = 17 + lpc2woka.WA_ROWS.index(0)
        for column, drop in enumerate(lpc2woka.SIT_DROP):
            self.assertEqual(
                sheet.getpixel((column * lpc2woka.FRAME, away * lpc2woka.FRAME + drop)),
                (255, 255, 255, 255),
            )
        # Nobody falls half in one piece: the drawn fall isn't used at all then.
        fall = sheet.crop((0, 16 * lpc2woka.FRAME, 6 * lpc2woka.FRAME, 17 * lpc2woka.FRAME))
        self.assertIsNone(fall.getbbox())

    def test_clothes_that_go_along_leave_no_scraps_in_the_air(self) -> None:
        figure = Image.new("L", (128, 64), 0)
        figure.paste(255, (20, 10, 40, 60))
        clothes = Image.new("RGBA", figure.size, (0, 0, 0, 0))
        red = (200, 0, 0, 255)
        clothes.paste(red, (18, 30, 40, 40))  # A sash, a little wider than the body.
        clothes.paste(red, (40, 40, 45, 50))  # Its end, joined by a corner only.
        clothes.paste(red, (44, 10, 60, 30))  # Too big for a scrap, so it was meant to be there.
        clothes.paste(red, (64, 0, 70, 6))  # The next frame shows nobody there.
        kept = lpc2woka._without_scraps(clothes, figure)
        self.assertEqual(
            [kept.getpixel(at)[3] for at in ((18, 30), (39, 39), (42, 45), (50, 20), (66, 3))],
            [255, 255, 0, 255, 0],
        )
        self.assertEqual(clothes.getpixel((42, 45)), red)

    def test_what_stands_out_from_the_body_is_never_a_scrap(self) -> None:
        def may(kind: str) -> bool:
            return lpc2woka._may_leave_scraps(lpc2woka.Worn(kind, "stem", "red"))

        self.assertTrue(all(map(may, ("sash", "armour", "bandages", "wrists"))))
        self.assertFalse(any(map(may, ("shoulders", "wings_edge", "cape_trim", "earrings", "hat"))))

    def test_shoes_without_art_for_sitting_are_left_out_of_it(self) -> None:
        appearance = self.moves_fixture()
        self.write_sheet("feet/hoofs/male/walk/light.png")
        self.write_definition(
            "hoofs",
            {
                "layer_1": {"zPos": 20, "male": "feet/hoofs/male/"},
                "credits": [self.credit("feet/hoofs/male", ["OGA-BY 3.0"])],
            },
        )
        bare, _, _ = lpc2woka.build_moves_with_provenance(appearance)
        appearance["layers"] = {"shoes": {"stem": "hoofs", "color": "light"}}
        shod, _, problems = lpc2woka.build_moves_with_provenance(appearance)

        self.assertEqual(problems, [])
        assert bare is not None and shod is not None
        seated = (0, 17 * lpc2woka.FRAME, shod.width, 21 * lpc2woka.FRAME)
        self.assertEqual(shod.crop(seated).tobytes(), bare.crop(seated).tobytes())
        self.assertNotEqual(shod.tobytes(), bare.tobytes())

    def chair_fixture(self) -> dict:
        """Somebody in a wheelchair: a red half behind them, a blue one in front."""
        appearance = self.moves_fixture()
        halves = {}
        for half, z, colors in (
            ("background", -2, ((200, 0, 0, 255), (100, 0, 0, 255))),
            ("foreground", 140, ((0, 0, 200, 255), (0, 0, 100, 255))),
        ):
            image = Image.new("RGBA", (2 * lpc2woka.FRAME, 4 * lpc2woka.FRAME), (0, 0, 0, 0))
            for row in range(4):
                for column, color in enumerate(colors):
                    at = (column * lpc2woka.FRAME + (20 if z < 0 else 40), row * lpc2woka.FRAME + 50)
                    image.putpixel(at, color)
            path = lpc2woka.SHEETS / f"body/wheelchair/adult/{half}/blue.png"
            path.parent.mkdir(parents=True, exist_ok=True)
            image.save(path)
            halves[f"layer_{len(halves) + 1}"] = {
                "custom_animation": "wheelchair",
                "zPos": z,
                "male": f"body/wheelchair/adult/{half}/",
            }
        self.write_definition(
            "wheelchair",
            {
                **halves,
                "variants": ["blue"],
                "credits": [self.credit("body/wheelchair", ["CC-BY 3.0"])],
            },
        )
        appearance["layers"] = {"wheelchair": {"stem": "wheelchair", "color": "blue"}}
        return appearance

    def test_somebody_in_a_wheelchair_sits_in_it_and_its_wheels_turn(self) -> None:
        sheet, provenance, problems = lpc2woka.build_sheet_with_provenance(self.chair_fixture())

        self.assertEqual(problems, [])
        assert sheet is not None and provenance is not None
        self.assertEqual(sheet.size, (192, 256))
        sit = 1 + [name for name, _, _ in lpc2woka.MOVES].index("sit")
        for row, drawn_row in enumerate(lpc2woka.WA_ROWS):
            for column, shade in enumerate((100, 200, 100)):
                x, y = column * lpc2woka.FRAME, row * lpc2woka.FRAME
                self.assertEqual(sheet.getpixel((x + 9, y + 9)), (sit, drawn_row + 1, 3, 255))
                self.assertEqual(sheet.getpixel((x + 20, y + 50)), (shade, 0, 0, 255))
                self.assertEqual(sheet.getpixel((x + 40, y + 50)), (0, 0, shade, 255))
        self.assertIn("body/wheelchair/adult/background/blue.png", provenance["usedLayerPaths"])

    def test_they_stay_in_it_whatever_they_do_but_leave_it_for_a_bench(self) -> None:
        sheet, _, problems = lpc2woka.build_moves_with_provenance(self.chair_fixture())

        self.assertEqual(problems, [])
        assert sheet is not None
        top = 0
        for animation, frames, turns in lpc2woka.MOVES:
            for row in range(4 if turns else 1):
                for column in range(frames):
                    at = (column * lpc2woka.FRAME + 40, (top + row) * lpc2woka.FRAME + 50)
                    is_bench = animation == "sit" and column == lpc2woka.ON_CHAIR
                    self.assertEqual(sheet.getpixel(at)[3], 0 if is_bench else 255, animation)
            top += 4 if turns else 1

    def test_clothes_that_cannot_run_walk_faster_and_a_necklace_runs_along(self) -> None:
        appearance = self.moves_fixture()
        for kind in ("necklace", "legs"):
            self.write_sheet(f"{kind}/plain/walk/light.png")
            self.write_definition(
                kind,
                {
                    "layer_1": {"zPos": 20, "male": f"{kind}/plain/"},
                    "credits": [self.credit(f"{kind}/plain", ["OGA-BY 3.0"])],
                },
            )
        run = 1 + [name for name, _, _ in lpc2woka.MOVES].index("run")
        at = (9, 25 * lpc2woka.FRAME + 9)
        for kind, is_running in (("necklace", True), ("legs", False)):
            appearance["layers"] = {kind: {"stem": kind, "color": "light"}}
            sheet, _, problems = lpc2woka.build_moves_with_provenance(appearance)
            self.assertEqual(problems, [])
            assert sheet is not None
            self.assertEqual(sheet.getpixel(at)[0] == run, is_running, kind)

    def test_a_face_is_only_what_changes_and_only_for_heads_it_was_drawn_for(self) -> None:
        appearance = self.moves_fixture()
        definition, _ = lpc2woka.FACES[0]
        face = Image.new("RGBA", (576, 256), (0, 0, 0, 0))
        for row in range(4):
            for column in range(9):
                face.putpixel((column * 64 + 30, row * 64 + 30), (250, column, row, 255))
        path = lpc2woka.SHEETS / "head/faces/male/blush/walk/light.png"
        path.parent.mkdir(parents=True)
        face.save(path)
        self.write_definition(
            definition,
            {
                "layer_1": {"zPos": 101, "male": "head/faces/${head}/blush/"},
                "credits": [self.credit("head/faces", ["OGA-BY 3.0"])],
            },
        )
        top = 29 * lpc2woka.FRAME
        sheet, provenance, problems = lpc2woka.build_moves_with_provenance(appearance)
        self.assertEqual(problems, [])
        assert sheet is not None and provenance is not None
        for row, (drawn_row, column) in enumerate(lpc2woka.FACE_ROWS):
            cell = sheet.crop((0, top + row * 64, 64, top + (row + 1) * 64))
            self.assertEqual(cell.getbbox(), (30, 30, 31, 31))
            self.assertEqual(cell.getpixel((30, 30)), (250, column, drawn_row, 255))
        self.assertIn("head/faces/male/blush/walk/light.png", provenance["usedLayerPaths"])

        # A green skin nobody drew this face in: none, and not a pale patch.
        for folder in ("body/bodies/male", "head/heads/human/male"):
            self.write_sheet(f"{folder}/walk/green.png")
        sheet, _, problems = lpc2woka.build_moves_with_provenance({**appearance, "skin": "green"})
        self.assertEqual(problems, [])
        assert sheet is not None
        self.assertIsNone(sheet.crop((0, top, sheet.width, sheet.height)).getbbox())

    def test_a_figure_drawn_whole_has_no_other_moves(self) -> None:
        sheet, provenance, problems = lpc2woka.build_moves_with_provenance(
            {"marker_body": "drawn_figure_haze"}
        )
        self.assertIsNone(sheet)
        self.assertIsNone(provenance)
        self.assertEqual(problems, ["marker_body (walks only)"])

    def test_missing_selected_credit_fails_the_sheet_closed(self) -> None:
        self.install_body_fixture()
        body = lpc2woka.load_def("body")
        body["credits"] = [self.credit("body/bodies/male", ["OGA-BY 3.0"])]
        self.write_definition("body", body)

        sheet, provenance, problems = lpc2woka.build_sheet_with_provenance(
            {
                "body_type": "muscular",
                "body_base": "human",
                "skin": "light",
                "layers": {},
            }
        )

        self.assertIsNone(sheet)
        self.assertIsNone(provenance)
        self.assertTrue(any("no credit for selected layer" in problem for problem in problems))

    def test_stem_and_variant_path_traversal_fail_before_filesystem_resolution(self) -> None:
        with self.assertRaises(lpc2woka.ProvenanceError):
            lpc2woka.load_def("../../secret")
        with self.assertRaises(lpc2woka.ProvenanceError):
            lpc2woka.resolve_item("body", "male", "../../secret")

    def test_duplicate_selected_credit_is_ambiguous_and_fails_closed(self) -> None:
        self.install_body_fixture()
        body = lpc2woka.load_def("body")
        body["credits"].append(self.credit("body/bodies/male", ["CC-BY 4.0"]))
        self.write_definition("body", body)

        sheet, provenance, problems = lpc2woka.build_sheet_with_provenance(
            {"body_type": "male", "body_base": "human", "skin": "light", "layers": {}}
        )

        self.assertIsNone(sheet)
        self.assertIsNone(provenance)
        self.assertTrue(any("duplicate ambiguous" in problem for problem in problems))

    def test_unselected_credit_license_does_not_contaminate_selected_body(self) -> None:
        self.install_body_fixture()
        body = lpc2woka.load_def("body")
        body["credits"].append(self.credit("body/bodies/unselected", ["UNSUPPORTED-TEST-LICENSE"]))
        self.write_definition("body", body)

        sheet, provenance, problems = lpc2woka.build_sheet_with_provenance(
            {"body_type": "male", "body_base": "human", "skin": "light", "layers": {}}
        )

        self.assertIsNotNone(sheet)
        self.assertEqual(problems, [])
        self.assertFalse(provenance["shareAlike"])

    def test_colorless_single_variant_selects_declared_wound_not_neighbor(self) -> None:
        self.write_sheet("body/wound/walk/arm.png")
        ribs = self.write_sheet("body/wound/walk/ribs.png")
        self.write_definition(
            "wound_ribs",
            {
                "variants": ["ribs"],
                "layer_1": {"zPos": 15, "male": "body/wound/"},
                "credits": [self.credit("body/wound/ribs.png", ["CC-BY-SA 3.0"])],
            },
        )

        resolved = lpc2woka.resolve_item("wound_ribs", "male", "")

        self.assertEqual(resolved, [(15, ribs)])
        source = lpc2woka.resolve_layer_provenance("wound_ribs", ribs, 15)
        self.assertEqual(source["creditSelector"], "body/wound/ribs.png")
        self.assertTrue(source["forcesShareAlike"])

    def test_artifact_document_binds_digest_without_copying_appearance(self) -> None:
        self.install_body_fixture()
        _, provenance, problems = lpc2woka.build_sheet_with_provenance(
            {"body_type": "male", "body_base": "human", "skin": "light", "layers": {}}
        )
        self.assertEqual(problems, [])
        document = lpc2woka.provenance_document("char-test.png", b"png bytes", provenance)
        encoded = json.dumps(document)

        self.assertEqual(
            document["artifact"]["sha256"],
            "d013614dc14a37ee20fe92005737ab7d3427e7e93580ad56ef8a42205e7f7a4e",
        )
        self.assertNotIn("body_type", encoded)
        self.assertNotIn("appearance", encoded.lower())
        self.assertNotIn("selectedPath", encoded)
        self.assertNotIn("definition", encoded)
        self.assertIn("attributions", document)

        private_source = provenance["sources"][0]
        self.assertRegex(private_source["selectedArtifact"]["sha256"], r"^[0-9a-f]{64}$")
        self.assertGreater(private_source["selectedArtifact"]["byteLength"], 0)
        self.assertRegex(private_source["definitionArtifact"]["sha256"], r"^[0-9a-f]{64}$")
        self.assertGreater(private_source["definitionArtifact"]["byteLength"], 0)

    def test_definition_cache_reloads_exact_bytes_before_provenance_resolution(self) -> None:
        self.install_body_fixture()
        lpc2woka.resolve_item("body", "male", "light")
        changed = lpc2woka.load_def("body")
        changed["credits"] = [self.credit("body/bodies/muscular", ["CC-BY-SA 3.0"])]
        self.write_definition("body", changed)

        sheet, provenance, problems = lpc2woka.build_sheet_with_provenance(
            {"body_type": "male", "body_base": "human", "skin": "light", "layers": {}}
        )

        self.assertIsNone(sheet)
        self.assertIsNone(provenance)
        self.assertTrue(any("no credit for selected layer" in problem for problem in problems))

    def test_marker_selection_requires_exact_raw_crop_tool_notice_and_output_manifest(self) -> None:
        outputs = self.install_marker_manifest()
        source = lpc2woka.resolve_marker_provenance("undead", outputs["undead"])

        self.assertEqual(source["preprocessing"]["entry"]["raw"]["file"], "zombie.png")
        self.assertEqual(source["preprocessing"]["entry"]["crop"], [0, 512, 576, 768])
        self.assertEqual(len(source["preprocessing"]["noticeClosure"]), 2)
        public = lpc2woka.provenance_document(
            "marker.png",
            b"output",
            {
                "licenseClass": "share-alike",
                "shareAlike": True,
                "artifactLicense": "CC-BY-SA 3.0",
                "electedLicenses": ["CC-BY-SA 3.0"],
                "changeStatement": "test",
                "sources": [source],
            },
        )
        self.assertNotIn("zombie.png", json.dumps(public))

        manifest_path = lpc2woka.MARKER_BODIES / "manifest.json"
        manifest = json.loads(manifest_path.read_text())
        manifest["entries"][0]["raw"]["sha256"] = "0" * 64
        manifest_path.write_text(json.dumps(manifest))
        with self.assertRaises(lpc2woka.ProvenanceError):
            lpc2woka.resolve_marker_provenance("undead", outputs["undead"])

    def test_marker_symlink_escape_is_rejected_before_manifest_trust(self) -> None:
        outputs = self.install_marker_manifest()
        escaped = self.root / "outside.png"
        escaped.write_bytes(outputs["undead"].read_bytes())
        outputs["undead"].unlink()
        outputs["undead"].symlink_to(escaped)

        with self.assertRaises(lpc2woka.ProvenanceError):
            lpc2woka.resolve_marker_provenance("undead", outputs["undead"])

    def test_batch_emit_writes_per_artifact_provenance_and_elected_license(self) -> None:
        self.install_body_fixture()
        output = self.root / "output"
        output.mkdir()
        manifest = []
        sources = []
        lpc2woka.emit(
            {
                "slug": "test-roster",
                "name": "Test Roster",
                "body_type": "male",
                "body_base": "human",
                "skin": "light",
                "layers": {},
            },
            output,
            manifest,
            sources,
        )

        self.assertEqual(manifest[0]["license"], "attribution-only")
        self.assertEqual(manifest[0]["provenance"], "test-roster.provenance.json")
        document = json.loads((output / manifest[0]["provenance"]).read_text())
        self.assertEqual(document["schemaVersion"], 2)
        self.assertNotIn("selectedPath", json.dumps(document))
        self.assertTrue((output / manifest[0]["file"]).is_file())

    def test_batch_emit_raises_instead_of_skipping_provenance_failure(self) -> None:
        self.install_body_fixture()
        body = lpc2woka.load_def("body")
        body["credits"] = []
        self.write_definition("body", body)
        output = self.root / "output"
        output.mkdir()

        with self.assertRaises(lpc2woka.ProvenanceError):
            lpc2woka.emit(
                {
                    "slug": "bad-roster",
                    "name": "Bad Roster",
                    "body_type": "male",
                    "body_base": "human",
                    "skin": "light",
                    "layers": {},
                },
                output,
                [],
                [],
            )

    def test_roster_skips_are_exactly_the_four_known_male_runner_combinations(self) -> None:
        observed = set(lpc2woka.ALLOWED_ROSTER_SKIPS)
        lpc2woka.assert_roster_skips(observed)
        with self.assertRaises(lpc2woka.ProvenanceError):
            lpc2woka.assert_roster_skips(observed - {"survivor-male-light-runner"})

        with mock.patch.object(
            lpc2woka,
            "build_sheet_with_provenance",
            return_value=(None, None, ["torso:x (no sheet for body 'male')"]),
        ):
            with self.assertRaises(lpc2woka.ProvenanceError):
                lpc2woka.emit(
                    {"slug": "unexpected-missing", "name": "Unexpected"},
                    self.root,
                    [],
                    [],
                    allowed_skips=lpc2woka.ALLOWED_ROSTER_SKIPS,
                    observed_skips=set(),
                )


class ProcessUndeadManifestTest(unittest.TestCase):
    def test_processor_emits_atomic_exact_raw_to_output_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "undead lpc pack"
            ulpc = root / "universal-lpc-generator"
            destination = ulpc / "undead"
            source.mkdir()
            ulpc.mkdir()
            for notice in process_undead.NOTICE_PATHS:
                (ulpc / notice).write_bytes(f"notice:{notice}".encode())
            raw_path = source / "zombie.png"
            Image.new("RGBA", (576, 768), (10, 20, 30, 255)).save(raw_path)
            raw_bytes = raw_path.read_bytes()

            with (
                mock.patch.object(process_undead, "SRC", source),
                mock.patch.object(process_undead, "ULPC_ROOT", ulpc),
                mock.patch.object(process_undead, "DST", destination),
                mock.patch.object(process_undead, "MAP", {"zombie.png": "undead"}),
            ):
                manifest = process_undead.build_manifest()

            checked = json.loads((destination / "manifest.json").read_text())
            self.assertEqual(checked, manifest)
            self.assertEqual(manifest["entries"][0]["slug"], "undead")
            self.assertEqual(
                manifest["entries"][0]["raw"]["sha256"], hashlib.sha256(raw_bytes).hexdigest()
            )
            self.assertEqual(manifest["entries"][0]["crop"], [0, 512, 576, 768])
            output_bytes = (destination / "undead.png").read_bytes()
            self.assertEqual(
                manifest["entries"][0]["output"]["sha256"],
                hashlib.sha256(output_bytes).hexdigest(),
            )
            self.assertEqual(manifest["tool"]["version"], process_undead.TOOL_VERSION)
            self.assertEqual(len(manifest["noticeClosure"]), 2)


class DrawnFigureTest(unittest.TestCase):
    """Whole figures a game draws for itself, kept beside their manifest. The engine has none."""

    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name) / "characters"
        self.root.mkdir()
        self.path = self.root / "drawn_scarecrow.png"
        Image.new("RGBA", (576, 256), (10, 20, 30, 255)).save(self.path)
        content = self.path.read_bytes()
        manifest = {
            "schemaVersion": 1,
            "entries": [
                {
                    "slug": "drawn_scarecrow",
                    "output": {
                        "sha256": hashlib.sha256(content).hexdigest(),
                        "byteLength": len(content),
                    },
                    "credits": [
                        {
                            "file": "drawn_scarecrow.png",
                            "authors": ["Somebody"],
                            "licenses": ["CC-BY 4.0"],
                            "urls": ["https://example.org/scarecrow"],
                        }
                    ],
                }
            ],
        }
        (self.root / "manifest.json").write_text(json.dumps(manifest))
        figures = mock.patch.object(lpc2woka, "DRAWN_FIGURES", self.root)
        figures.start()
        self.addCleanup(figures.stop)

    def test_a_figure_that_matches_its_manifest_is_ready(self) -> None:
        self.assertEqual(lpc2woka._drawn_readiness_failures(), [])
        source = lpc2woka.resolve_drawn_provenance("drawn_scarecrow", self.path)
        self.assertFalse(source["forcesShareAlike"])
        self.assertEqual(source["credits"][0]["authors"], ["Somebody"])

    def test_a_drawn_figure_stands_in_for_body_head_and_wardrobe(self) -> None:
        sheet, provenance, problems = lpc2woka.build_sheet_with_provenance(
            {"body_type": "male", "marker_body": "drawn_scarecrow", "layers": {}}
        )
        self.assertEqual(problems, [])
        assert sheet is not None and provenance is not None
        self.assertEqual(sheet.size, (192, 256))
        self.assertEqual(provenance["licenseClass"], "attribution-only")
        self.assertEqual(
            provenance["usedLayerPaths"], ["generated/characters/drawn_scarecrow.png"]
        )

    def test_changed_bytes_unknown_names_and_escapes_are_refused(self) -> None:
        Image.new("RGBA", (576, 256), (1, 2, 3, 255)).save(self.path)
        with self.assertRaisesRegex(lpc2woka.ProvenanceError, "bytes do not match"):
            lpc2woka.resolve_drawn_provenance("drawn_scarecrow", self.path)
        self.assertEqual(
            lpc2woka._drawn_readiness_failures(), ["invalid drawn figure drawn_scarecrow"]
        )
        for name in ("drawn_no_such_figure", "drawn_../undead"):
            _, _, problems = lpc2woka.build_sheet_with_provenance({"marker_body": name})
            self.assertEqual(len(problems), 1)


if __name__ == "__main__":
    unittest.main()
