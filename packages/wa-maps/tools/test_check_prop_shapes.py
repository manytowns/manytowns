#!/usr/bin/env python3
"""The drawn props' views agree, and the checker sees each fault.

The faults are made from the approved drawings, by moving, squashing or
cropping one. The off-the-wall ones are real: the olive boxes and the gun rack
stood in the middle of their squares until the owner asked for the wall.
"""

from __future__ import annotations

import unittest

from PIL import Image

import check_drawn_art as art
import check_prop_shapes as shapes


def drawing(name: str) -> Image.Image:
    with Image.open(art.DRAWN / f"{name}.png") as image:
        return image.convert("RGBA")


def moved(image: Image.Image, dx: int, dy: int) -> Image.Image:
    out = Image.new("RGBA", image.size)
    out.paste(image, (dx, dy))
    return out


def views(family: str, facings: str = "NSEW", **changed) -> dict[str, shapes.Box]:
    return {
        facing: shapes.Box(changed.get(facing) or drawing(f"{family}_{facing}"))
        for facing in facings
    }


class CheckerSeesEachFault(unittest.TestCase):
    def faults(self, family, boxes, **options):
        return " | ".join(shapes.check_family(family, boxes, **options))

    def test_a_piece_in_the_middle_of_its_square_is_refused(self):
        for family in ("GUN_RACK", "FOOTLOCKER_OLIVE", "STORAGE_BOX_OLIVE"):
            for facing, (dx, dy) in {"E": (4, 0), "W": (-4, 0), "N": (0, -3)}.items():
                with self.subTest(family=family, facing=facing):
                    self.assertEqual(self.faults(family, views(family)), "")
                    off = moved(drawing(f"{family}_{facing}"), dx, dy)
                    found = self.faults(family, views(family, **{facing: off}))
                    self.assertIn(f"wall: the {facing} view", found)

    def test_a_wall_piece_the_cutter_would_centre_again_is_refused(self):
        self.assertIn("keepFrame", self.faults("GUN_RACK", views("GUN_RACK"), cut_as_drawn=False))

    def test_a_piece_that_stands_alone_needs_no_wall(self):
        self.assertEqual(self.faults("ARMY_COT", views("ARMY_COT"), cut_as_drawn=False), "")

    def test_a_front_view_may_stand_off_the_edge(self):
        front = moved(drawing("GUN_RACK_S"), 0, -3)
        self.assertEqual(self.faults("GUN_RACK", views("GUN_RACK", S=front)), "")

    def test_a_side_view_too_short_for_its_front_is_refused(self):
        for family in ("COMMAND_TABLE", "GUN_RACK", "TELEGRAPH_DESK"):
            with self.subTest(family=family):
                squashed = {}
                for facing in "EW":
                    image = drawing(f"{family}_{facing}")
                    squashed[facing] = image.resize((image.width, image.height * 3 // 4), 0)
                self.assertIn("turn:", self.faults(family, views(family, **squashed)))

    def test_views_of_two_sizes_are_refused(self):
        wide = drawing("COMMAND_TABLE_E").resize((76, 96), 0)
        self.assertIn("pair:", self.faults("COMMAND_TABLE", views("COMMAND_TABLE", E=wide)))

    def test_a_back_view_may_show_less_standing_up(self):
        boxes = views("WATCH_POST")
        self.assertNotEqual(boxes["N"].height, boxes["S"].height)
        self.assertEqual(self.faults("WATCH_POST", boxes), "")

    def test_a_bed_shorter_than_a_person_is_refused(self):
        cot = drawing("ARMY_COT_S")
        self.assertEqual(shapes.check_lying("ARMY_COT_S", shapes.Box(cot)), [])
        short = shapes.Box(cot.resize((cot.width, cot.height * 3 // 4), 0))
        self.assertIn("lying:", shapes.check_lying("ARMY_COT_S", short)[0])
        self.assertEqual(shapes.check_lying("APRICOT_JAR", short), [])


class Families(unittest.TestCase):
    def test_lettered_kinds_are_not_facings(self):
        crates = [f"CRATE_{letter}" for letter in "ABCDEFGHIJKLMN"]
        self.assertEqual(shapes.families(crates), {})

    def test_a_front_without_a_letter_joins_its_side_view(self):
        self.assertEqual(
            shapes.families(["SANDBAG_BARRIER", "SANDBAG_BARRIER_NS"]),
            {"SANDBAG_BARRIER": {"NS": "SANDBAG_BARRIER_NS", "S": "SANDBAG_BARRIER"}},
        )


class EveryDrawnPiece(unittest.TestCase):
    def test_every_drawn_piece_keeps_the_rules(self):
        paths = shapes.drawn_paths()
        self.assertGreaterEqual(len(shapes.families(paths)), 22)
        self.assertEqual(shapes.check_pieces(paths, shapes.trimmed_pieces()), {})

    def test_every_exception_is_still_a_piece(self):
        found = set(shapes.families(shapes.drawn_paths()))
        self.assertEqual((set(shapes.STANDS_ALONE) | set(shapes.TURN_BY_EYE)) - found, set())


if __name__ == "__main__":
    unittest.main()
