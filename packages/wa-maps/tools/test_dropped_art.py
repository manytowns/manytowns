#!/usr/bin/env python3
"""What is made of the pictures in dropped-art. Every picture here is drawn by the test."""

from __future__ import annotations

import contextlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw

import cut_sheet as cut
import dropped_art as dropped

RED, BLUE, GREEN, BLACK = (
    (190, 60, 50, 255),
    (60, 80, 190, 255),
    (70, 150, 70, 255),
    (20, 20, 20, 255),
)


def things(tile: int = 48) -> Image.Image:
    """A tall one, a wide one and a coin."""
    image = Image.new("RGBA", (tile * 8, tile * 4))
    draw = ImageDraw.Draw(image)
    draw.rectangle((6, 10, tile - 6, tile * 2 - 1), RED, BLACK)
    draw.rectangle((tile * 2 + 4, tile, tile * 4 - 4, tile * 2 - 2), BLUE, BLACK)
    draw.ellipse((tile * 5 + 12, tile + 20, tile * 5 + 30, tile + 38), GREEN, BLACK)
    return image


def block(tile: int = 48) -> Image.Image:
    """A block of RPG Maker's ground, whose inner corners have whole lines, as some artists draw."""
    image = Image.new("RGBA", (tile * 2, tile * 3), GREEN)
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, tile, tile * 2 - 1, tile * 3 - 1), GREEN, BLACK, 4)
    draw.rectangle((tile, 0, tile * 2 - 1, tile - 1), GREEN, BLACK, 4)
    return image


class DroppedArt(unittest.TestCase):
    def setUp(self) -> None:
        self._temp = tempfile.TemporaryDirectory()
        self.addCleanup(self._temp.cleanup)
        self.repo = Path(self._temp.name)
        self.root = self.repo / "dropped-art"
        self.root.mkdir()

    def put(self, name: str, image: Image.Image) -> Path:
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        image.save(path)
        return path

    def run_it(self) -> list[str]:
        say: list[str] = []
        dropped.unpack(self.root, say)
        sheets = dropped.read_sheets(self.root, self.repo / "known", say)
        dropped.make(sheets, self.root, self.repo)
        return say

    def made(self, name: str) -> dict:
        return json.loads((self.repo / "games/dropped-art/props" / name).read_text())

    def test_preparation_matches_legacy_outputs_without_granting_approval(self) -> None:
        path = self.put("Mill/Yard.png", things())
        path.with_suffix(".sheet.json").write_text(json.dumps({
            "schemaVersion": "art-sheet@1", "id": "YARD", "tile": 48, "colors": "keep",
            "picture": dropped.hashlib.sha256(path.read_bytes()).hexdigest(),
            "things": [{"id": "YARD_SEAT", "name": "Seat", "at": [0, 0, 48, 96]}],
        }))
        sheets = dropped.read_sheets(self.root, self.repo / "known", [])
        self.assertTrue(dropped.prepare(sheets, self.root, self.repo))
        target = self.repo / "games/dropped-art"
        self.assertFalse(list(target.rglob("approvals.json")))
        self.assertTrue((target / "props/catalog.json").is_file())
        self.assertTrue(list((target / "assets").rglob("*.png")))
        self.assertTrue(list((target / "assets").rglob("CREDITS.txt")))
        files = dropped.game_props.Files(dropped.GAME, self.repo)
        _config, sources = dropped.game_props.load_sources(files)
        self.assertEqual(len(sources), 1)
        with self.assertRaisesRegex(dropped.author.ApprovalError, "missing: .*approvals.json"):
            dropped.game_props.make_sheets(files)
        prepared = {
            p.relative_to(target): p.read_bytes() for p in target.rglob("*") if p.is_file()
        }
        # Neutral test-drawn art exercises the unchanged legacy handoff separately.
        dropped.make(sheets, self.root, self.repo)
        legacy = {
            p.relative_to(target): p.read_bytes()
            for p in target.rglob("*") if p.is_file() and p.name != "approvals.json"
        }
        self.assertEqual(legacy, prepared)
        self.assertTrue((target / "props/approvals.json").is_file())

    def test_prepare_only_cli_does_not_write_approval(self) -> None:
        path = self.put("Yard.png", things())
        path.with_suffix(".sheet.json").write_text(json.dumps({
            "schemaVersion": "art-sheet@1", "id": "YARD", "tile": 48,
            "picture": dropped.hashlib.sha256(path.read_bytes()).hexdigest(),
            "things": [{"id": "YARD_SEAT", "name": "Seat", "at": [0, 0, 48, 96]}],
        }))
        with (
            patch.object(dropped.game_props.review, "REPO", self.repo),
            patch.object(dropped.sys, "argv", ["dropped_art.py", "--prepare-only"]),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(dropped.main(), 0)
        self.assertTrue((self.repo / "games/dropped-art/props/regions.json").is_file())
        self.assertFalse(list(self.repo.rglob("approvals.json")))

    def test_invalid_cli_arguments_have_no_side_effects(self) -> None:
        path = self.put("Yard.png", things())
        for args in (["--prepare-onl"], ["--prepare-only", "extra"], ["--suggest"], ["--unknown"]):
            with (
                self.subTest(args=args),
                patch.object(dropped.game_props.review, "REPO", self.repo),
                patch.object(dropped.sys, "argv", ["dropped_art.py", *args]),
                contextlib.redirect_stderr(io.StringIO()),
            ):
                self.assertEqual(dropped.main(), 2)
                self.assertFalse((self.repo / "games").exists())
                self.assertFalse(path.with_suffix(".sheet.json").exists())
                self.assertFalse(list(self.repo.rglob("approvals.json")))

    def test_preparation_preserves_existing_approval_and_outputs(self) -> None:
        target = self.repo / "games/dropped-art"
        approval = target / "props/approvals.json"
        approval.parent.mkdir(parents=True)
        approval.write_bytes(b"existing owner review bytes")
        picture = target / "assets/existing.png"
        picture.parent.mkdir()
        picture.write_bytes(b"existing output bytes")
        with self.assertRaisesRegex(dropped.DroppedArtError, "cannot replace an approval file"):
            dropped.prepare([], self.root, self.repo)
        self.assertEqual(approval.read_bytes(), b"existing owner review bytes")
        self.assertEqual(picture.read_bytes(), b"existing output bytes")
        approval.unlink()
        approval.mkdir()
        with self.assertRaisesRegex(dropped.DroppedArtError, "cannot replace an approval file"):
            dropped.prepare([], self.root, self.repo)
        self.assertTrue(approval.is_dir())
        approval.rmdir()
        approval.symlink_to("missing-review.json")
        with self.assertRaisesRegex(dropped.DroppedArtError, "cannot replace an approval file"):
            dropped.prepare([], self.root, self.repo)
        self.assertTrue(approval.is_symlink())
        self.assertEqual(picture.read_bytes(), b"existing output bytes")

    def test_finds_each_thing_and_files_it_under_its_folder(self) -> None:
        path = self.put("The Mill/Yard 48x48.png", things())
        self.run_it()
        sheet = json.loads(path.with_suffix(".sheet.json").read_text())
        self.assertEqual(sheet["tile"], 48)
        self.assertEqual(
            [(one["id"], one["at"], one["stands"]) for one in sheet["things"]],
            [
                ("YARD_1", [6, 10, 37, 86], "floor"),
                ("YARD_2", [100, 48, 89, 47], "floor"),
                ("YARD_3", [252, 68, 19, 19], "small"),
            ],
        )
        regions = self.made("regions.json")
        self.assertEqual([one["label"] for one in regions["categories"]], ["The Mill"])
        [source] = regions["sources"]
        self.assertEqual(list(source["prefabs"]), ["OWN_YARD_1", "OWN_YARD_2", "OWN_YARD_3"])
        tall, wide, coin = source["prefabs"].values()
        self.assertEqual(
            [one["rect"][2:] for one in (tall, wide, coin)], [[32, 64], [64, 32], [32, 32]]
        )
        self.assertEqual(wide["collision"], {"x": 0, "width": 2, "rows": 1})
        self.assertEqual(coin["collision"], "none")

    def test_keeps_what_its_owner_wrote_also_when_the_picture_moves(self) -> None:
        path = self.put("Mill/Yard.png", things())
        self.run_it()
        beside = path.with_suffix(".sheet.json")
        sheet = json.loads(beside.read_text())
        sheet["things"][0]["name"] = "Millstone"
        sheet["things"][2]["skip"] = True
        dropped.write_sheet(beside, sheet)
        (self.root / "Farm").mkdir()
        path.rename(self.root / "Farm/Old yard.png")
        self.assertIn("it was moved, and keeps its names", " ".join(self.run_it()))
        [source] = self.made("regions.json")["sources"]
        self.assertEqual(
            {name: one["label"] for name, one in source["prefabs"].items()},
            {"OWN_YARD_1": "Millstone", "OWN_YARD_2": "Yard 2"},
        )
        self.assertEqual(source["prefabs"]["OWN_YARD_1"]["category"], "mt-own-farm")

    def test_uses_a_picture_once_at_the_size_nearest_a_map(self) -> None:
        self.put("A/Yard.png", things())
        self.put("A/Yard large.png", things().resize((1536, 768), Image.Resampling.NEAREST))
        self.put("B/Copy.png", things())
        say = " ".join(self.run_it())
        self.assertIn("at another size", say)
        self.assertIn("the same picture", say)
        self.assertEqual(len(self.made("regions.json")["sources"]), 1)

    def test_says_in_words_what_is_wrong(self) -> None:
        path = self.put("Yard.png", things())
        self.run_it()
        beside = path.with_suffix(".sheet.json")
        sheet = json.loads(beside.read_text())
        for change, why in (
            ({"at": [0, 0, 9999, 10]}, "on the picture"),
            ({"stands": "ceiling"}, '"stands" is one of'),
            ({"id": "YARD_2"}, "YARD_2 is not one"),
            ({"group": 3}, '"group" has to be words'),
            ({"maybe": {"stretch": {}}}, '"maybe" is false, or'),
            ({"facing": "north"}, '"facing" is one of front'),
            ({"facing": "upright", "mirror": True}, "only a thing that faces to a side"),
        ):
            broken = {**sheet, "things": [{**sheet["things"][0], **change}, *sheet["things"][1:]]}
            dropped.write_sheet(beside, broken)
            with self.assertRaisesRegex(dropped.DroppedArtError, why):
                self.run_it()

    def test_leaves_out_what_is_no_picture_and_other_files_of_a_pack(self) -> None:
        self.put("Yard.png", things())
        (self.root / "Yard.json").write_text('{"frames": []}')
        broken = self.root / "Broken.png"
        broken.write_bytes(b"not a picture")
        self.assertIn("Broken.png could not be opened: it is no picture.", self.run_it())
        self.assertEqual(len(self.made("regions.json")["sources"]), 1)
        self.assertEqual((self.root / "Yard.json").read_text(), '{"frames": []}')
        (self.root / "Broken.sheet.json").write_text("{}")
        with self.assertRaisesRegex(dropped.DroppedArtError, "Broken.png"):
            self.run_it()

    def test_keeps_apart_what_is_named_alike(self) -> None:
        self.put("木/1.png", things())
        self.put("石/1.png", things().rotate(180))
        self.put("A B/1.png", things().rotate(90))
        self.put("A-B/1.png", things().transpose(Image.Transpose.FLIP_LEFT_RIGHT))
        self.run_it()
        titles = [entry["title"] for entry in self.made("catalog.json")["entries"]]
        self.assertEqual(sorted(titles), ["A B", "A B", "木", "石"])
        shelves = [one["label"] for one in self.made("regions.json")["categories"]]
        self.assertEqual(sorted(shelves), ["A B", "木", "石"])
        labels = {
            one["label"]
            for source in self.made("regions.json")["sources"]
            for one in source["prefabs"].values()
        }
        self.assertIn("木 1 1", labels)

    def test_unpacks_a_zip_and_takes_nothing_out_of_its_folder(self) -> None:
        self.put("yard.png", things())
        with zipfile.ZipFile(self.root / "Pack.zip", "w") as archive:
            archive.write(self.root / "yard.png", "../escaped.png")
            archive.write(self.root / "yard.png", "Pack/yard.png")
            archive.writestr("Pack/run.sh", "echo")
        (self.root / "yard.png").unlink()
        self.run_it()
        self.assertFalse((self.repo / "escaped.png").exists())
        self.assertFalse((self.root / "escaped.png").exists())
        self.assertFalse(list(self.root.rglob("*.sh")))
        self.assertTrue(list((self.root / "Pack").rglob("yard.png")))

    def test_one_thing_can_be_larger_than_the_others(self) -> None:
        self.put("Mill/Yard.png", things())
        self.run_it()
        beside = self.root / "Mill/Yard.sheet.json"
        sheet = json.loads(beside.read_text())
        sheet["things"][0] |= {"tile": 16, "solid": ["###", "###"]}
        dropped.write_sheet(beside, sheet)
        self.run_it()
        [source] = self.made("regions.json")["sources"]
        tall, wide, _coin = source["prefabs"].values()
        self.assertEqual((tall["rect"][2:], wide["rect"][2:]), ([96, 192], [64, 32]))
        fine = {**sheet["things"][0], "tile": 20, "solid": ["##"]}
        dropped.write_sheet(beside, {**sheet, "things": [fine]})
        self.run_it()
        [source] = self.made("regions.json")["sources"]
        self.assertEqual([one["rect"][2:] for one in source["prefabs"].values()], [[64, 160]])
        for wrong in (0, 7, 257, 20.5, True):
            dropped.write_sheet(beside, {**sheet, "things": [{**fine, "tile": wrong}]})
            with self.assertRaisesRegex(dropped.DroppedArtError, "a whole number from 8 to 256"):
                self.run_it()

    def test_explicit_fits_round_once_then_pad_without_squeezing(self) -> None:
        for crop, tile, draw, frame in [
            ((97, 94), 16, (194, 188), (224, 192)),
            ((56, 68), 64, (28, 34), (32, 64)),
            ((92, 68), 64, (46, 34), (64, 64)),
            ((50, 94), 48, (33, 63), (64, 64)),
            ((78, 51), 48, (52, 34), (64, 64)),
        ]:
            with self.subTest(crop=crop, tile=tile):
                thing = {"id": "YARD_TABLE", "at": [0, 0, *crop], "tile": tile,
                         "solid": ["#" * (frame[0] // 32)]}
                geometry = dropped.fit_geometry(thing, 48)
                self.assertEqual((geometry.draw, geometry.frame), (draw, frame))
                image = Image.new("RGBA", crop, RED)
                sheet = type("Sheet", (), {"said": {"tile": 48}, "image": image})()
                picture = dropped.on_tiles(sheet, thing)
                self.assertEqual(picture.size, frame)
                x, y = geometry.offset
                self.assertEqual(picture.getbbox(), (x, y, x + draw[0], y + draw[1]))
                mirror = {**thing, "mirrored": True}
                mirrored = dropped.fit_geometry(mirror, 48)
                self.assertEqual(mirrored.offset[0], frame[0] - draw[0] - x)
                self.assertEqual(dropped.on_tiles(sheet, mirror).tobytes(),
                                 picture.transpose(Image.Transpose.FLIP_LEFT_RIGHT).tobytes())
                document = {"schemaVersion": "art-sheet@1", "id": "YARD", "tile": 48,
                            "things": [thing]}
                dropped.check(document, "test", crop)
                thing["solid"] = ["#" * (frame[0] // 32 + 1)]
                with self.assertRaisesRegex(dropped.DroppedArtError, "solid"):
                    dropped.check(document, "test", crop)

    def test_unmodified_definition_retains_legacy_tolerance(self) -> None:
        thing = {"at": [0, 0, 50, 94]}
        geometry = dropped.fit_geometry(thing, 48)
        self.assertEqual((geometry.draw, geometry.frame, geometry.offset),
                         ((32, 63), (32, 64), (0, 1)))
        fitted = dropped.fit_geometry({**thing, "tile": 48}, 48)
        self.assertEqual((fitted.draw, fitted.frame, fitted.offset),
                         ((33, 63), (64, 64), (15, 1)))

    def test_measured_surface_survives_unapproved_import_and_binds_review(self) -> None:
        image = Image.new("RGBA", (96, 96))
        ImageDraw.Draw(image).rectangle((2, 2, 93, 69), RED, BLACK)
        path = self.put("Yard.png", image)
        thing = {"id": "YARD_TABLE", "name": "Table", "at": [2, 2, 92, 68],
                 "tile": 64, "surfaceHeight": 25, "solid": ["##"]}
        document = {"schemaVersion": "art-sheet@1", "id": "YARD", "tile": 48,
                    "picture": dropped.hashlib.sha256(path.read_bytes()).hexdigest(),
                    "things": [thing]}
        path.with_suffix(".sheet.json").write_text(json.dumps(document))
        sheets = dropped.read_sheets(self.root, self.repo / "known", [])
        dropped.prepare(sheets, self.root, self.repo)
        [source] = self.made("regions.json")["sources"]
        row = source["prefabs"]["OWN_YARD_TABLE"]
        self.assertEqual(row["surfaceHeight"], 25)
        self.assertEqual(row["rect"][2:], [64, 64])
        config = dropped.author.approved_config(source["key"], "OWN_YARD_TABLE", row)
        self.assertEqual(config["surfaceHeight"], 25)
        other = dropped.author.approved_config(source["key"], "OWN_YARD_TABLE", {**row, "surfaceHeight": 24})
        self.assertNotEqual(dropped.author.canonical_sha256(config), dropped.author.canonical_sha256(other))
        files = dropped.game_props.Files(dropped.GAME, self.repo)
        with self.assertRaises(dropped.author.ApprovalError):
            dropped.game_props.make_sheets(files)
        self.assertFalse(list(self.repo.rglob("approvals.json")))
        for bad in (0, -1, 35, 1.5, True, None):
            thing["surfaceHeight"] = bad
            with self.subTest(bad=bad), self.assertRaisesRegex(dropped.DroppedArtError, "surfaceHeight"):
                dropped.check(document, "test", (96, 96))

    def test_says_which_thing_each_is_a_look_of_and_mirrors_it(self) -> None:
        self.put("Mill/Yard.png", things())
        self.run_it()
        beside = self.root / "Mill/Yard.sheet.json"
        sheet = json.loads(beside.read_text())
        sack = {"kind": "Storage/Sack", "group": "Sack"}
        sheet["things"][0] |= {"group": "Sack", "like": "GONE"}
        sheet["things"][1] |= {**sack, "look": "Torn", "facing": "front-left", "mirror": True}
        sheet["things"][1] |= {"name": "Torn sack", "solid": ["#."]}
        sheet["things"][2] |= {**sack, "like": "YARD_2"}
        dropped.write_sheet(beside, sheet)
        self.run_it()
        [source] = self.made("regions.json")["sources"]
        made = source["prefabs"]
        torn = {"name": "Sack", "kind": "Storage/Sack", "look": "Torn"}
        self.assertEqual(
            {name: one["group"] for name, one in made.items()},
            {
                "OWN_YARD_1": {"name": "Sack"},
                "OWN_YARD_2": {**torn, "facing": "front-left"},
                "OWN_YARD_2_MIRRORED": {**torn, "facing": "front-right"},
                "OWN_YARD_3": {"name": "Sack", "kind": "Storage/Sack", "like": "OWN_YARD_2"},
            },
        )
        other = made["OWN_YARD_2_MIRRORED"]
        self.assertEqual((other["label"], other["solid"]), ("Torn sack, mirrored", [".#"]))
        picture = Image.open(self.repo / source["path"])
        one, flipped = (
            picture.crop((x, y, x + w, y + h))
            for x, y, w, h in (made["OWN_YARD_2"]["rect"], other["rect"])
        )
        self.assertEqual(
            one.transpose(Image.Transpose.FLIP_LEFT_RIGHT).tobytes(), flipped.tobytes()
        )

    def test_suggests_what_could_be_dragged_to_size_and_makes_nothing_of_it(self) -> None:
        image = Image.new("RGBA", (48 * 8, 48 * 4))
        draw = ImageDraw.Draw(image)
        draw.rectangle((3, 60, 48 * 3 - 4, 92), RED, BLACK)
        draw.rectangle((48 * 5, 48, 48 * 7 - 1, 48 * 3 - 1), GREEN)
        draw.point((48 * 5 + 20, 70), BLACK)
        path = self.put("Mill/Yard.png", image)
        self.assertIn("1 could be ground or dragged to size", " ".join(self.run_it()))
        beside = path.with_suffix(".sheet.json")
        sheet = json.loads(beside.read_text())
        [bench] = sheet["things"]
        maybe = {"at": [0, 48, 144, 48], "stretch": {"across": {}}}
        self.assertEqual(bench["maybe"], maybe)
        self.assertEqual(len(sheet["grounds"]), 1)
        [source] = self.made("regions.json")["sources"]
        self.assertNotIn("stretch", source["prefabs"]["OWN_YARD_1"])
        # Somebody says no: it isn't asked again.
        bench["maybe"] = False
        dropped.write_sheet(beside, sheet)
        dropped.suggest(self.root)
        self.assertIs(json.loads(beside.read_text())["things"][0]["maybe"], False)
        # A file from before there were suggestions gets them when asked.
        del bench["maybe"]
        dropped.write_sheet(beside, sheet)
        with contextlib.redirect_stdout(io.StringIO()):
            dropped.suggest(self.root)
        self.assertEqual(json.loads(beside.read_text())["things"][0]["maybe"], maybe)
        # Somebody says yes, as look.html writes it.
        dropped.write_sheet(beside, {**sheet, "things": [{**bench, **maybe}]})
        self.run_it()
        [source] = self.made("regions.json")["sources"]
        self.assertEqual(source["prefabs"]["OWN_YARD_1"]["stretch"], {"across": {}})

    def test_suggests_no_stretch_that_is_solid_in_stripes(self) -> None:
        # As src/stretch.ts asks: it stands on all that repeats, or on none of it.
        size, under = (96, 96), {"x": 0, "width": 2, "rows": 1}
        self.assertTrue(dropped.repeats_whole("down", {}, size, under))
        self.assertTrue(dropped.repeats_whole("down", {"ends": [2, 0]}, size, under))
        self.assertFalse(dropped.repeats_whole("down", {"ends": [0, 0]}, size, under))
        self.assertTrue(dropped.repeats_whole("down", {"ends": [0, 0]}, size, "none"))
        self.assertTrue(dropped.repeats_whole("across", {"ends": [0, 0]}, size, under | {"width": 3}))
        self.assertFalse(dropped.repeats_whole("across", {"ends": [0, 0]}, size, under))

    def test_what_is_too_much_for_one_sheet_goes_on_more(self) -> None:
        large = Image.new("RGBA", (512, 32 * 40))
        self.assertEqual(
            [len(one) for one in dropped.in_sheets(dict.fromkeys("abc", large))], [1] * 3
        )
        small = Image.new("RGBA", (32, 32))
        self.assertEqual(len(dropped.in_sheets(dict.fromkeys("abc", small))), 1)

    def test_ground_joins_up(self) -> None:
        sheet = Image.new("RGBA", (48 * 16, 48 * 12))
        sheet.paste(block(), (96, 0))
        self.put("Out/Yard_A2.png", sheet)
        self.run_it()
        [ground, *_] = self.made("grounds.json")["sheets"]
        self.assertEqual(ground["shelf"], "Out")
        [tiles] = [one["tiles"] for one in ground["joining"].values()]
        self.assertEqual(sorted(one["around"] for one in tiles), sorted(cut.AROUND))

    def test_what_has_nothing_clear_in_it_can_be_a_flat_roof(self) -> None:
        sheet = Image.new("RGBA", (48 * 16, 48 * 12))
        sheet.paste(block(), (0, 0))
        # The inside of a wall, and ground with a clear edge.
        sheet.paste(Image.new("RGBA", (96, 144), BLACK), (96, 0))
        round_edge = block()
        round_edge.paste((0, 0, 0, 0), (0, 48, 3, 144))
        sheet.paste(round_edge, (192, 0))
        path = self.put("Out/Yard_A2.png", sheet)
        self.run_it()
        beside = path.with_suffix(".sheet.json")
        said = json.loads(beside.read_text())
        said["joining"] = [
            {"id": f"YARD_{x}", "name": str(x), "block": [x * 96, 0]} for x in range(3)
        ]
        dropped.write_sheet(beside, said)
        self.run_it()
        [ground, *_] = self.made("grounds.json")["sheets"]
        self.assertEqual(
            [name for name, one in ground["joining"].items() if one.get("covers")], ["OWN_YARD_0"]
        )

    def test_doors_and_windows_for_buildings(self) -> None:
        path = self.put("Camp/Parts.png", things())
        self.run_it()
        beside = path.with_suffix(".sheet.json")
        said = json.loads(beside.read_text())
        door, window, other = said["things"]
        door.update(stands="wall", hangs="door")
        window.update(stands="wall", hangs="window")
        dropped.write_sheet(beside, said)
        self.run_it()
        self.assertEqual(
            self.made("pieces.json"),
            {
                "schemaVersion": "game-prop-pieces@1",
                "doors": [f"OWN_{door['id']}"],
                "windows": [f"OWN_{window['id']}"],
            },
        )
        # A door stands on the ground.
        sheet = Image.open(self.repo / self.made("regions.json")["sources"][0]["path"])
        self.assertEqual(sheet.getpixel((16, 63))[3], 255)
        for change, why in ((other, "floor"), (door, "gate")):
            before = dict(change)
            change["hangs"] = "door" if why == "floor" else "gate"
            dropped.write_sheet(beside, said)
            with self.assertRaisesRegex(dropped.DroppedArtError, '"hangs" is one of door, window'):
                self.run_it()
            change.clear()
            change.update(before)

    def test_ground_of_rpg_maker_fills_whole_tiles(self) -> None:
        made = cut.from_rpg_maker(block(), 48)
        self.assertEqual(len(made), 47)
        for picture in made.values():
            self.assertEqual(picture.getchannel("A").getextrema(), (255, 255))
        alone, middle = made["00000000"], made["11111111"]
        for x, y in ((0, 24), (47, 24), (24, 0), (24, 47)):
            self.assertEqual(alone.getpixel((x, y)), BLACK)
            self.assertEqual(middle.getpixel((x, y)), GREEN)
        # On along the row: an edge above and below, and none at its sides.
        along = made["00010001"]
        self.assertEqual(along.getpixel((24, 0)), BLACK)

    def test_walls_and_roofs_for_buildings(self) -> None:
        # A wall with a line across its middle, which is there once however high the wall is.
        face = Image.new("RGBA", (96, 96), GREEN)
        ImageDraw.Draw(face).rectangle((0, 48, 95, 52), RED)
        tall = {
            name: one.getpixel((24, 2)) for name, one in cut.wall_from_rpg_maker(face, 48).items()
        }
        self.assertEqual((tall["11111111"], tall["11110001"]), (RED, RED))
        for repeat, middle, upper in (("upper", GREEN, GREEN), ("lower", RED, RED)):
            made = cut.wall_from_rpg_maker(face, 48, repeat)
            self.assertEqual(made["11111111"].getpixel((24, 2)), middle)
            self.assertEqual(made["11111111"].getpixel((24, 26)), upper)
            self.assertEqual(made["11110001"].getpixel((24, 2)), RED)
            self.assertEqual(made["00011111"].getpixel((24, 26)), GREEN)

        # A house whose roof is 62 pixels wide and 20 high, at 16 pixels to a tile.
        yard = Image.new("RGBA", (96, 96))
        draw = ImageDraw.Draw(yard)
        draw.rectangle((10, 10, 71, 29), BLUE)
        draw.rectangle((10, 10, 25, 29), RED)
        draw.rectangle((40, 10, 71, 29), BLACK)
        path = self.put("Camp/Houses.png", yard)
        self.run_it()
        beside = path.with_suffix(".sheet.json")
        sheet = json.loads(beside.read_text())
        roof = {"id": "HOUSES_ROOF", "name": "Tin roof", "at": [10, 10, 62, 20], "tile": 16}
        sheet["roofs"] = [roof]
        dropped.write_sheet(beside, sheet)
        self.run_it()
        [ground, *_] = self.made("grounds.json")["sheets"]
        self.assertEqual(
            ground["roofs"],
            {"OWN_HOUSES_ROOF": {"x": 0, "y": 0, "w": 3, "h": 2, "label": "Tin roof"}},
        )
        image = Image.open(self.repo / "games/dropped-art/assets" / ground["image"])
        self.assertEqual([image.getpixel((x, 31)) for x in (4, 90)], [RED, BLACK])
        # A row above the wall, and the four pixels that are left hang over it.
        self.assertEqual([image.getpixel((4, y))[3] for y in (0, 39, 40)], [255, 255, 0])
        for change, why in (
            ({"at": [10, 10, 40, 20]}, "at least 3 tiles wide"),
            ({"middle": [90]}, '"middle" is where'),
        ):
            sheet["roofs"] = [{**roof, **change}]
            dropped.write_sheet(beside, sheet)
            with self.assertRaisesRegex(dropped.DroppedArtError, why):
                self.run_it()

    def test_the_face_of_a_wall_is_as_high_as_it_is_laid(self) -> None:
        sheet = Image.new("RGBA", (48 * 16, 48 * 15))
        sheet.paste(block(), (0, 0))
        face = Image.new("RGBA", (96, 96), GREEN)
        ImageDraw.Draw(face).rectangle((0, 0, 95, 5), RED)
        ImageDraw.Draw(face).rectangle((0, 90, 95, 95), BLUE)
        sheet.paste(face, (0, 144))
        self.put("Out/Yard_A4.png", sheet)
        self.run_it()
        [ground, *more] = self.made("grounds.json")["sheets"]
        corners = [one for one in more if "bent" in one]
        self.assertEqual([one["bent"] for one in corners], [
            {kind: {name: 0}}
            for name, one in ground["joining"].items()
            for kind, needs in (("walls", "builds"), ("roofs", "covers"))
            if one.get(needs)
        ])  # fmt: skip
        self.assertEqual([one["rows"] for one in corners], [5, 11])
        # The wall also has the pieces for damage, and all are fitted to the same colors.
        [wall] = [name for name, one in ground["joining"].items() if one.get("builds")]
        [damage] = [one for one in more if "broken" in one]
        self.assertEqual((damage["broken"], damage["rows"]), ({wall: 0}, 4))
        picture = Image.open(self.repo / "games/dropped-art/assets" / damage["image"])
        self.assertEqual(picture.size, (damage["columns"] * 32, damage["rows"] * 32))
        whole = Image.open(self.repo / "games/dropped-art/assets" / ground["image"])
        self.assertEqual(
            {tuple(one["toneRange"]) for one in more}, {tuple(dropped.tone_range(whole))}
        )
        self.assertEqual(ground["grounds"], {})
        self.assertEqual([len(one["tiles"]) for one in ground["joining"].values()], [47, 47])
        made = cut.wall_from_rpg_maker(face, 48)
        for around, colors in (
            ("00011100", (RED, GREEN)),
            ("11111111", (GREEN, GREEN)),
            ("11000001", (GREEN, BLUE)),
        ):
            picture = made[around]
            self.assertEqual((picture.getpixel((9, 0)), picture.getpixel((9, 47))), colors)

    def test_an_inner_corner_has_only_the_turn_of_the_edge(self) -> None:
        inner = cut.from_rpg_maker(block(), 48)["11111101"]
        # The ground is missing at the bottom left only.
        self.assertEqual(inner.getpixel((1, 46)), BLACK)
        for x, y in ((1, 30), (20, 46), (10, 40), (46, 46)):
            self.assertEqual(inner.getpixel((x, y)), GREEN)

    def test_a_folder_says_who_made_it(self) -> None:
        self.put("Mill/Yard.png", things())
        about = self.root / "Mill/about.json"
        about.write_text(json.dumps({"label": "Old mill", "by": "Ada", "license": "CC-BY-4.0"}))
        self.run_it()
        [entry] = self.made("catalog.json")["entries"]
        self.assertEqual((entry["vendor"], entry["electedLicense"]), ("Ada", "CC-BY-4.0"))
        self.assertFalse(entry["committable"])
        self.assertEqual(self.made("regions.json")["categories"][0]["label"], "Old mill")
        about.write_text(json.dumps({"artist": "Ada"}))
        with self.assertRaisesRegex(dropped.DroppedArtError, "artist"):
            self.run_it()


if __name__ == "__main__":
    unittest.main()
