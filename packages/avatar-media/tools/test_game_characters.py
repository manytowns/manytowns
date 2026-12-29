#!/usr/bin/env python3
"""Tests for the character parts, skins and builds a game brings itself.

Run from the repository root:
    python3 packages/avatar-media/tools/test_game_characters.py
"""

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import game_characters  # noqa: E402
import game_parts  # noqa: E402
import lpc2woka  # noqa: E402

REPO = Path(__file__).resolve().parents[3]
LIVE_CATALOG = REPO / "packages" / "avatar-media" / "generated" / "lpc-catalog.json"
LIGHT = [tuple(int(shade[at : at + 2], 16) for at in (1, 3, 5)) for shade in game_parts.LIGHT_SHADES]
AMBER = [(red // 2, green, blue) for red, green, blue in LIGHT]
MOSS = ["#101010", "#202020", "#303030", "#404040", "#505050", "#606060"]
CREDIT = {"authors": ["Ada"], "licenses": ["CC0"], "urls": ["https://example.com"]}
# Where the library's head is in each frame, from where it is when they stand.
SIT = ((0, 2), (0, 7), (0, -2))


def paint(size, boxes) -> Image.Image:
    """A sheet with a box at the same place in every frame, or moved in each column."""
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    for (left, top, right, bottom), color, moves in boxes:
        for row in range(size[1] // 64):
            for column in range(size[0] // 64):
                x, y = moves[column] if moves else (0, 0)
                for at in range(top, bottom):
                    shade = color[at % len(color)] if isinstance(color, list) else color
                    line = (column * 64 + left + x, row * 64 + at + y)
                    image.paste((*shade, 255), (*line, line[0] + right - left, line[1] + 1))
    return image


class Town:
    """A library of a body, a head and a shirt, and a game beside it."""

    def __init__(self, root: Path):
        self.root = root
        self.ulpc = root / "library"
        self.characters = root / "games" / "mytown" / "characters"
        body, head = (20, 34, 44, 62), (24, 12, 40, 34)
        self.definition("body", "body", "body/bodies/male/", 10, skin=True)
        self.definition("heads_human_male", "head", "head/", 100, skin=True, tags=["human"])
        self.definition("shirt", "clothes", "shirt/", 35)
        for skin, shades in (("light", LIGHT), ("amber", AMBER)):
            self.library_sheet(f"body/bodies/male/walk/{skin}", (576, 256), [(body, shades, None)])
            self.library_sheet(f"head/walk/{skin}", (576, 256), [(head, shades, None)])
            self.library_sheet(f"body/bodies/male/sit/{skin}", (192, 256), [(body, shades, None)])
            self.library_sheet(f"head/sit/{skin}", (192, 256), [(head, shades, SIT)])
        self.library_sheet("shirt/walk/red", (576, 256), [((18, 34, 46, 48), (200, 0, 0), None)])
        self.library = root / "lpc-catalog.json"
        self.library.write_text(
            json.dumps(
                {
                    "items": {"body": {"variants": ["light", "amber"]}},
                    "categories": {
                        "head": {"label": "Head", "region": "face"},
                        "clothes": {"label": "Clothes", "region": "torso"},
                    },
                    "regions": {"face": [], "torso": [], "body": [], "hair": []},
                }
            )
        )
        self.parts = {
            "schemaVersion": "game-character-parts@1",
            "credits": {"ada": CREDIT},
            "kinds": {
                "mytown_crest": {"label": "Crest", "region": "hair", "z": 125, "moves": "head"}
            },
            "skins": {"mytown_moss": {"label": "Moss", "shades": MOSS}},
            "builds": {"mytown_small": {"name": "Small", "legs": -6, "trunk": -2}},
            "parts": {
                "mytown_head": {
                    "name": "Long head",
                    "kind": "head",
                    "credit": "ada",
                    "colors": "skin",
                    "bodies": ["male"],
                    "tags": ["long"],
                    "layers": [{"folder": "head", "z": 100}],
                },
                "mytown_crest_low": {
                    "name": "Low crest",
                    "kind": "mytown_crest",
                    "credit": "ada",
                    "colors": ["ash brown", "white"],
                    "bodies": ["male"],
                    "needs": ["long"],
                    "layers": [{"folder": "crest"}, {"folder": "crest-behind", "z": 5}],
                },
            },
        }
        self.sheet("head/walk/light", (576, 256), [((26, 14, 38, 34), LIGHT, None)])
        for color, rgb in (("ash_brown", (90, 80, 70)), ("white", (250, 250, 250))):
            self.sheet(f"crest/walk/{color}", (576, 256), [((28, 4, 36, 14), rgb, None)])
            self.sheet(f"crest-behind/walk/{color}", (576, 256), [((22, 4, 42, 8), rgb, None)])

    def definition(self, stem, kind, folder, z, *, skin=False, tags=()):
        path = self.ulpc / "sheet_definitions" / f"{stem}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        credit = {**CREDIT, "file": folder[:-1], "licenses": ["CC-BY-SA 3.0"]}
        layer = {"zPos": z, "male": folder}
        document = {"type_name": kind, "tags": list(tags), "credits": [credit], "layer_1": layer}
        path.write_text(json.dumps({**document, "match_body_color": skin}))

    def library_sheet(self, name, size, boxes):
        self.save(self.ulpc / "spritesheets" / f"{name}.png", size, boxes)

    def sheet(self, name, size, boxes):
        self.save(self.characters / "sheets" / f"{name}.png", size, boxes)

    @staticmethod
    def save(path, size, boxes):
        path.parent.mkdir(parents=True, exist_ok=True)
        paint(size, boxes).save(path)

    def game(self) -> game_characters.Game:
        (self.characters / "parts.json").write_text(json.dumps(self.parts))
        return game_characters.Game("mytown", repo=self.root, library=self.library)

    def publish(self) -> dict:
        """The list with everything in it approved."""
        game = self.game()
        catalog, _ = game.make(None)
        (self.characters / "catalog.json").write_bytes(game_characters.rendered(catalog))
        return catalog


class TownTest(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.town = Town(Path(folder.name))
        for change in (
            mock.patch.object(lpc2woka, "ULPC", self.town.ulpc),
            mock.patch.object(lpc2woka, "SHEETS", self.town.ulpc / "spritesheets"),
            mock.patch.object(lpc2woka, "DEFS", self.town.ulpc / "sheet_definitions"),
            mock.patch.dict(os.environ, {"GAME_CHARACTERS_ROOT": str(self.town.characters)}),
        ):
            change.start()
            self.addCleanup(change.stop)
        lpc2woka._DEF_CACHE.clear()
        self.addCleanup(lpc2woka._DEF_CACHE.clear)

    def draw(self, skin="light", moves=False, **layers) -> tuple[Image.Image, dict]:
        worn = {kind: {"stem": stem, "color": color} for kind, (stem, color) in layers.items()}
        app = {"body_type": "male", "skin": skin, "layers": worn}
        build = lpc2woka.build_moves_with_provenance if moves else None
        sheet, provenance, problems = (build or lpc2woka.build_sheet_with_provenance)(app)
        self.assertEqual(problems, [])
        return sheet, provenance

    @staticmethod
    def standing(sheet: Image.Image) -> Image.Image:
        return lpc2woka.crop_woka_down_frame(sheet)


class ListTest(TownTest):
    def fails(self, words: str) -> None:
        with self.assertRaises(game_characters.PartsError) as caught:
            self.town.game().make(None)
        self.assertIn(words, str(caught.exception))

    def test_only_what_somebody_approved_is_in_the_list(self) -> None:
        game = self.town.game()
        catalog, pending = game.make({})
        self.assertEqual(catalog["items"], {})
        self.assertEqual(
            set(pending), {"mytown_head", "mytown_crest_low", "mytown_moss", "mytown_small"}
        )
        approvals = {name: {**one, "reviewReference": "Ada"} for name, one in pending.items()}
        catalog, pending = game.make(approvals)
        self.assertEqual(pending, {})
        self.assertEqual(
            set(catalog["items"]), {"mytown_head", "mytown_crest_low", "mytown_small"}
        )
        # Another picture needs another look, and another name doesn't.
        self.town.parts["parts"]["mytown_head"]["name"] = "Longer head"
        self.town.sheet("crest/walk/white", (576, 256), [((28, 5, 36, 14), (250,) * 3, None)])
        catalog, pending = self.town.game().make(approvals)
        self.assertEqual(set(pending), {"mytown_crest_low"})
        self.assertEqual(catalog["items"]["mytown_head"]["name"], "Longer head")

    def test_a_skin_nobody_approved_is_no_color_of_a_part(self) -> None:
        _, pending = self.town.game().make({})
        approvals = {
            name: {**one, "reviewReference": "Ada"}
            for name, one in pending.items()
            if name != "mytown_moss"
        }
        catalog, _ = self.town.game().make(approvals)
        self.assertEqual(catalog["items"]["mytown_head"]["variants"], ["amber", "light"])
        self.assertEqual(catalog["skins"], {})

    def test_approving_without_saying_who_is_no_approval(self) -> None:
        _, pending = self.town.game().make({})
        self.assertEqual(self.town.game().make(pending)[0]["items"], {})

    def test_the_list_says_what_each_part_is(self) -> None:
        catalog = self.town.publish()
        crest = catalog["items"]["mytown_crest_low"]
        self.assertEqual(crest["region"], "hair")
        self.assertEqual(crest["zBands"], [5, 125])
        self.assertEqual(catalog["kinds"]["mytown_crest"]["label"], "Crest")
        self.assertEqual(catalog["swatches"]["mytown_crest_low"]["ash brown"], "#5a5046")
        self.assertEqual(
            catalog["items"]["mytown_head"]["variants"], ["amber", "light", "mytown_moss"]
        )
        self.assertEqual(catalog["items"]["mytown_small"]["typeName"], "build")
        # The database keeps no part without a color or a place in the order.
        for item in catalog["items"].values():
            self.assertTrue(item["variants"] and item["zBands"])
        self.assertEqual(
            catalog["builds"]["mytown_small"], {"legs": -6, "trunk": -2, "arms": 0}
        )

    def test_names_that_could_clash_are_refused(self) -> None:
        self.town.parts["parts"]["crest"] = self.town.parts["parts"].pop("mytown_crest_low")
        self.fails("names start with mytown_")

    def test_a_name_twice_is_refused(self) -> None:
        self.town.parts["builds"]["mytown_head"] = {"name": "Head"}
        self.fails("is there twice")

    def test_a_missing_sheet_is_named(self) -> None:
        self.town.parts["parts"]["mytown_crest_low"]["colors"].append("green")
        self.fails("there is no sheets/crest/walk/green.png")

    def test_a_sheet_of_another_size_is_refused(self) -> None:
        self.town.sheet("crest/walk/white", (192, 256), [])
        self.fails("has to be 576 by 256")
        self.town.sheet("crest/walk/white", (576, 256), [])
        self.town.sheet("crest/sit/white", (576, 256), [])
        self.fails("has to be 192 by 256")

    def test_what_the_engine_could_not_credit_is_refused(self) -> None:
        self.town.parts["credits"]["ada"] = {**CREDIT, "licenses": ["All rights reserved"]}
        self.fails("unsupported licenses")
        self.town.parts["credits"]["ada"] = {**CREDIT, "urls": []}
        self.fails("needs an address")

    def test_a_build_beyond_the_frame_is_refused(self) -> None:
        self.town.parts["builds"]["mytown_small"]["legs"] = -8
        self.fails("from -7 to 4")

    def test_a_folder_cannot_leave_the_sheets(self) -> None:
        self.town.parts["parts"]["mytown_head"]["layers"][0]["folder"] = "../../secret"
        self.fails("can't be a folder")

    def test_a_word_it_does_not_know_is_refused(self) -> None:
        self.town.parts["parts"]["mytown_head"]["colour"] = "red"
        self.fails("doesn't know colour")

    def test_the_commands(self) -> None:
        self.town.game()
        output, errors = io.StringIO(), io.StringIO()
        with (
            mock.patch.object(game_characters, "Game", lambda name, game=self.town.game(): game),
            contextlib.redirect_stdout(output),
            contextlib.redirect_stderr(errors),
        ):
            self.assertEqual(game_characters.main(["mytown", "--check"]), 1)
            self.assertEqual(game_characters.main(["mytown"]), 0)
            self.assertIn("4 not approved yet", errors.getvalue())
            self.assertEqual(game_characters.main(["mytown", "--check"]), 0)
            self.assertEqual(game_characters.main(["mytown", "--pending"]), 0)
            picture = self.town.root / "all.png"
            self.assertEqual(game_characters.main(["mytown", "--picture", str(picture)]), 0)
        self.assertEqual(len(json.loads(output.getvalue())), 4)
        self.assertGreater(Image.open(picture).width, 0)


class DrawingTest(TownTest):
    def setUp(self) -> None:
        super().setUp()
        self.town.publish()

    def test_a_head_of_the_games_comes_in_place_of_the_librarys(self) -> None:
        sheet, provenance = self.draw(head=("mytown_head", "light"))
        self.assertEqual(self.standing(sheet).getpixel((25, 20))[3], 0)
        self.assertEqual(self.standing(sheet).getpixel((30, 20))[3], 255)
        self.assertIn("game/head/walk/light.png", provenance["usedLayerPaths"])
        self.assertNotIn("head/walk/light.png", provenance["usedLayerPaths"])

    def test_a_skin_of_the_games_is_on_everything_that_follows_the_skin(self) -> None:
        sheet, provenance = self.draw("mytown_moss", head=("mytown_head", "x"))
        colors = {color for _, color in self.standing(sheet).getcolors() if color[3]}
        moss = {tuple(int(one[at : at + 2], 16) for at in (1, 3, 5)) for one in MOSS}
        self.assertEqual({color[:3] for color in colors}, moss)
        self.assertIn("skin", provenance["changeStatement"].removeprefix(lpc2woka.CHANGE_STATEMENT))

    def test_a_part_of_the_games_follows_the_librarys_skins_too(self) -> None:
        sheet, _ = self.draw("amber", head=("mytown_head", "x"))
        colors = {color[:3] for _, color in self.standing(sheet).getcolors() if color[3]}
        self.assertEqual(colors, set(AMBER))

    def test_a_sheet_drawn_for_a_skin_is_taken_as_it_is(self) -> None:
        self.town.sheet("head/walk/mytown_moss", (576, 256), [((26, 14, 38, 34), (1, 2, 3), None)])
        self.town.publish()
        sheet, _ = self.draw("mytown_moss", head=("mytown_head", "x"))
        self.assertEqual(self.standing(sheet).getpixel((30, 20)), (1, 2, 3, 255))

    def test_a_part_can_be_before_and_behind_them(self) -> None:
        sheet, _ = self.draw(
            head=("mytown_head", "light"), mytown_crest=("mytown_crest_low", "ash brown")
        )
        standing = self.standing(sheet)
        self.assertEqual(standing.getpixel((23, 5)), (90, 80, 70, 255))
        self.assertEqual(standing.getpixel((30, 13)), (90, 80, 70, 255))

    def test_a_build_keeps_the_feet_and_lowers_the_head(self) -> None:
        plain, _ = self.draw(clothes=("shirt", "red"))
        small, provenance = self.draw(clothes=("shirt", "red"), build=("mytown_small", ""))
        was, now = self.standing(plain).getbbox(), self.standing(small).getbbox()
        self.assertEqual((now[1], now[3]), (was[1] + 8, was[3]))
        head = (24, was[1], 40, 34)
        self.assertEqual(
            self.standing(plain).crop(head).tobytes(),
            self.standing(small).crop((24, was[1] + 8, 40, 42)).tobytes(),
        )
        self.assertIn("build", provenance["changeStatement"])
        self.assertNotIn("build", self.draw()[1]["changeStatement"])

    def test_broad_arms_are_broad_from_the_front_only(self) -> None:
        self.town.parts["builds"]["mytown_broad"] = {"name": "Broad", "arms": 5}
        self.town.publish()
        plain, _ = self.draw()
        broad, _ = self.draw(build=("mytown_broad", ""))
        for row, more in ((0, 10), (1, 0), (2, 0), (3, 10)):
            was = plain.crop((64, row * 64 + 34, 128, row * 64 + 64)).getbbox()
            now = broad.crop((64, row * 64 + 34, 128, row * 64 + 64)).getbbox()
            self.assertEqual(now[2] - now[0], was[2] - was[0] + more, row)

    def test_what_only_walks_goes_with_the_head_when_they_sit(self) -> None:
        # Out of the body's way, so that only the crest is there.
        moves, _ = self.draw(
            moves=True,
            head=("mytown_head", "light"),
            mytown_crest=("mytown_crest_low", "white"),
        )
        top = sum(4 if turns else 1 for name, _, turns in lpc2woka.MOVES[:5])
        for column, (_, down) in enumerate(SIT):
            frame = moves.crop((column * 64, top * 64, column * 64 + 64, top * 64 + 64))
            self.assertEqual(frame.getbbox()[1], 4 + down)

    def test_what_is_on_the_trunk_goes_along_and_what_is_on_a_limb_only_when_seated(self) -> None:
        kinds, parts = self.town.parts["kinds"], self.town.parts["parts"]
        for moves in ("trunk", "limbs"):
            kinds[f"mytown_{moves}"] = {"label": moves, "region": "hair", "z": 126, "moves": moves}
            parts[f"mytown_on_{moves}"] = {
                **parts["mytown_crest_low"],
                "name": moves,
                "kind": f"mytown_{moves}",
                "needs": [],
                "layers": [{"folder": "crest"}],
            }
        self.town.publish()
        top = sum(4 if turns else 1 for name, _, turns in lpc2woka.MOVES[:5])
        for moves in ("trunk", "limbs"):
            worn = {f"mytown_{moves}": (f"mytown_on_{moves}", "white")}
            sheet, _ = self.draw(moves=True, **worn)
            for column, (_, down) in enumerate(SIT):
                frame = sheet.crop((column * 64, top * 64, column * 64 + 64, top * 64 + 64))
                self.assertEqual(frame.getbbox()[1], 4 + down, moves)
        self.assertTrue(lpc2woka._goes_along("mytown_on_trunk", "slash"))
        self.assertFalse(lpc2woka._goes_along("mytown_on_limbs", "slash"))

    def test_a_build_is_as_high_on_a_chair_but_for_the_trunk(self) -> None:
        top = sum(4 if turns else 1 for name, _, turns in lpc2woka.MOVES[:5])
        chair = (lpc2woka.ON_CHAIR * 64, top * 64, lpc2woka.ON_CHAIR * 64 + 64, top * 64 + 64)
        plain = self.draw(moves=True)[0].crop(chair).getbbox()
        small = self.draw(moves=True, build=("mytown_small", ""))[0].crop(chair).getbbox()
        self.assertEqual(small[1], plain[1] + 2)

    def test_a_head_has_its_size_and_stays_on_the_neck(self) -> None:
        self.town.parts["builds"]["mytown_big_head"] = {"name": "Big head", "head": 120}
        self.town.publish()
        head = {"head": ("mytown_head", "light")}
        was = self.standing(self.draw(**head)[0]).getbbox()
        now = self.standing(self.draw(**head, build=("mytown_big_head", ""))[0]).getbbox()
        self.assertEqual((was[1], now[1]), (14, 10))
        self.assertEqual(now[3], was[3])
        # Wherever it goes when they sit.
        top = sum(4 if turns else 1 for name, _, turns in lpc2woka.MOVES[:5])
        moves, _ = self.draw(moves=True, **head, build=("mytown_big_head", ""))
        for column, (_, down) in enumerate(SIT):
            frame = moves.crop((column * 64, top * 64, column * 64 + 64, top * 64 + 64))
            self.assertEqual(frame.getbbox()[1], 10 + down)

    def test_a_size_is_said_and_not_drawn(self) -> None:
        self.town.parts["builds"]["mytown_giant"] = {"name": "Giant", "width": 120, "height": 150}
        self.town.publish()
        self.assertEqual(
            game_parts.catalog()["builds"]["mytown_giant"],
            {"legs": 0, "trunk": 0, "arms": 0, "width": 120, "height": 150},
        )
        giant, _ = self.draw(build=("mytown_giant", ""))
        self.assertEqual(giant.tobytes(), self.draw()[0].tobytes())

    def test_a_size_of_a_hundred_needs_no_new_approval(self) -> None:
        before, _ = self.town.game().make(None)
        self.town.parts["builds"]["mytown_small"].update({"width": 100, "height": 100, "head": 100})
        after, _ = self.town.game().make(None)
        self.assertEqual(after["digests"], before["digests"])

    def test_a_size_beyond_reason_is_refused(self) -> None:
        for way, percent in (("width", 151), ("height", 59), ("head", 121), ("head", 90.5)):
            self.town.parts["builds"]["mytown_small"] = {"name": "Small", way: percent}
            with self.assertRaisesRegex(game_characters.PartsError, f"mytown_small.{way}"):
                self.town.publish()

    def test_pictures_of_builds_are_as_large_as_they_are_to_each_other(self) -> None:
        self.town.parts["builds"]["mytown_giant"] = {"name": "Giant", "width": 150, "height": 150}
        self.town.publish()
        high = {}
        for name in ("mytown_small", "mytown_giant"):
            box = lpc2woka.build_item_thumb(name, "male", "light", 56).getbbox()
            high[name] = box[3] - box[1]
        self.assertGreater(high["mytown_giant"], 1.4 * high["mytown_small"])

    def test_a_picture_of_a_build_shows_somebody(self) -> None:
        small = lpc2woka.build_item_thumb("mytown_small", "male", "mytown_moss")
        self.assertIsNotNone(small.getbbox())

    def test_the_two_versions_of_a_share_alike_license_mix(self) -> None:
        credit = {**CREDIT, "licenses": ["CC-BY-SA 4.0"]}
        self.town.parts["credits"]["ada"] = credit
        self.town.publish()
        _, provenance = self.draw(head=("mytown_head", "light"))
        self.assertEqual(provenance["artifactLicense"], "CC-BY-SA 4.0")
        self.assertEqual(provenance["electedLicenses"], ["CC-BY-SA 3.0", "CC-BY-SA 4.0"])
        self.assertEqual(
            {one["electedLicense"] for source in provenance["sources"] for one in source["credits"]},
            {"CC-BY-SA 3.0", "CC-BY-SA 4.0"},
        )

    def test_other_share_alike_licenses_still_do_not(self) -> None:
        for licenses in (["CC-BY-SA 4.0", "GPL 3.0"], ["CC-BY-SA 3.0", "CC-BY-SA 4.0", "OGA-SA 3.0"]):
            with self.assertRaises(lpc2woka.ProvenanceError):
                lpc2woka.artifact_license_of(licenses)

    def test_only_who_wears_something_of_the_games_is_drawn_again(self) -> None:
        worn = {"layers": {"head": {"stem": "mytown_head", "color": ""}, "hat": None}}
        self.assertEqual(game_parts.fingerprint({"skin": "light", "layers": {}}), {})
        before = game_parts.fingerprint(worn)
        self.assertEqual(list(before), ["mytown_head"])
        self.town.sheet("head/walk/light", (576, 256), [((26, 15, 38, 34), LIGHT, None)])
        self.town.publish()
        self.assertNotEqual(game_parts.fingerprint(worn), before)
        self.assertEqual(
            list(game_parts.fingerprint({"skin": "mytown_moss", "layers": {}})), ["mytown_moss"]
        )

    def test_a_missing_sheet_is_seen_at_the_start(self) -> None:
        self.assertEqual(game_parts.missing_sheets(), [])
        (self.town.characters / "sheets/head/walk/light.png").unlink()
        self.assertEqual(game_parts.missing_sheets(), ["head/walk/light.png"])

    def test_without_a_game_there_is_only_the_library(self) -> None:
        with mock.patch.dict(os.environ, {"GAME_CHARACTERS_ROOT": ""}):
            self.assertIsNone(game_parts.definition("mytown_head"))
            self.assertEqual(game_parts.missing_sheets(), [])
        with mock.patch.dict(os.environ, {"GAME_CHARACTERS_ROOT": str(self.town.root)}):
            self.assertIsNone(game_parts.definition("mytown_head"))


@unittest.skipUnless(LIVE_CATALOG.is_file(), "the list of character parts is required")
class LiveLibraryTest(unittest.TestCase):
    def test_every_kind_on_the_head_is_known(self) -> None:
        catalog = json.loads(LIVE_CATALOG.read_text())
        regions = catalog["regions"]
        on_head = {*regions["face"], *regions["hair"], *regions["headwear"]}
        on_head |= {"ears", "ears_inner", "fins", "furry_ears", "furry_ears_skin", "horns"}
        on_head |= {"earring_left", "earring_right", "earrings"}
        on_head |= {kind for kind in catalog["categories"] if kind.startswith("wound_")}
        on_head -= {"wound_arm", "wound_ribs"}
        # How an appearance from before the kinds had names calls a hat.
        self.assertEqual({*on_head, "headwear"}, set(game_parts.ON_HEAD))


if __name__ == "__main__":
    unittest.main()
