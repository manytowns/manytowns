#!/usr/bin/env python3
"""Which things seem to repeat. Every picture here is drawn by the test."""

from __future__ import annotations

import unittest

from PIL import Image, ImageDraw

import find_repeats

BROWN, DARK, GREEN = (150, 90, 50, 255), (30, 20, 20, 255), (70, 150, 70, 255)
TILE = 32


def bench(tiles: int = 3) -> Image.Image:
    """A board with an outline and a leg at each end."""
    image = Image.new("RGBA", (tiles * TILE, TILE))
    draw = ImageDraw.Draw(image)
    draw.rectangle((2, 4, image.width - 3, 16), BROWN, DARK)
    for x in (4, image.width - 9):
        draw.rectangle((x, 17, x + 4, 30), DARK)
    return image


def grass(across: int = 2, down: int = 2) -> Image.Image:
    """A tuft in the middle of each tile, so that it goes on at every side."""
    image = Image.new("RGBA", (across * TILE, down * TILE), GREEN)
    draw = ImageDraw.Draw(image)
    for y in range(down):
        for x in range(across):
            left, top = x * TILE + 10, y * TILE + 10
            draw.rectangle((left, top, left + 8, top + 8), (50, 120, 60, 255))
    return image


class FindRepeats(unittest.TestCase):
    def test_a_bench_grows_between_its_ends(self) -> None:
        self.assertEqual(find_repeats.stretches(bench(), TILE), {"across": {}})
        upright = bench().transpose(Image.Transpose.TRANSPOSE)
        self.assertEqual(find_repeats.stretches(upright, TILE), {"down": {}})

    def test_one_with_no_middle_does_not(self) -> None:
        self.assertEqual(find_repeats.stretches(bench(2), TILE), {})

    def test_two_that_only_look_alike_at_their_outlines_do_not_run_on(self) -> None:
        crate = Image.new("RGBA", (TILE, TILE), BROWN)
        ImageDraw.Draw(crate).rectangle((0, 0, TILE - 1, TILE - 1), BROWN, DARK, 3)
        self.assertEqual(find_repeats.stretches(crate, TILE), {})
        self.assertFalse(find_repeats.is_ground(crate))

    def test_a_pipe_without_ends_runs_on(self) -> None:
        pipe = Image.new("RGBA", (TILE, TILE))
        ImageDraw.Draw(pipe).rectangle((0, 12, TILE - 1, 19), BROWN)
        self.assertEqual(find_repeats.stretches(pipe, TILE), {"across": {"ends": [0, 0]}})

    def test_what_stands_only_at_the_ends_is_no_middle(self) -> None:
        posts = Image.new("RGBA", (3 * TILE, TILE))
        for x in (2, 2 * TILE + 2):
            ImageDraw.Draw(posts).rectangle((x, 0, x + 6, TILE - 1), BROWN)
        self.assertNotIn("across", find_repeats.stretches(posts, TILE))

    def test_whole_and_even_at_its_sides_is_ground(self) -> None:
        self.assertTrue(find_repeats.is_ground(grass()))
        uneven = grass()
        ImageDraw.Draw(uneven).rectangle((0, 0, 20, 2 * TILE), DARK)
        self.assertFalse(find_repeats.is_ground(uneven))

    def test_finds_the_whole_tiles_round_a_thing_and_leaves_out_what_shares_them(self) -> None:
        sheet = Image.new("RGBA", (8 * TILE, 3 * TILE))
        sheet.paste(bench(), (TILE, TILE))
        box = (TILE + 2, TILE + 4, 3 * TILE - 4, 27)
        self.assertEqual(
            find_repeats.suggested(sheet, box, TILE),
            {"at": [TILE, TILE, 3 * TILE, TILE], "stretch": {"across": {}}},
        )
        # Something else in every place the tiles could be.
        ImageDraw.Draw(sheet).rectangle((TILE, TILE + 24, 4 * TILE, TILE + 26), GREEN)
        self.assertIsNone(find_repeats.suggested(sheet, box[:3] + (13,), TILE))


if __name__ == "__main__":
    unittest.main()
