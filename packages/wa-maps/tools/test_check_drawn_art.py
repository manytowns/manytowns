#!/usr/bin/env python3
"""The drawn props keep the LPC style guides, and the checker sees each fault."""

from __future__ import annotations

import unittest

from PIL import Image

import check_drawn_art as check
import drawn_art_kit as kit


def crate() -> Image.Image:
    return kit.example_crate().im


class CheckerSeesEachFault(unittest.TestCase):
    def faults(self, image, palette=check.LIBERATED):
        return " | ".join(check.check_image(image, palette))

    def test_the_kits_worked_piece_keeps_every_rule(self):
        self.assertEqual(check.check_image(crate()), [])

    def test_canvas_must_be_whole_tiles(self):
        image = Image.new("RGBA", (40, 32), kit.CLEAR)
        image.paste(crate().crop((0, 0, 32, 32)), (0, 0))
        self.assertIn("tiles:", self.faults(image))

    def test_shadow_must_be_the_guides_strength(self):
        image = crate()
        px = image.load()
        for y in range(image.height):
            for x in range(image.width):
                if px[x, y] == kit.SHADOW:
                    px[x, y] = (42, 23, 34, 110)
        self.assertIn("glass:", self.faults(image))

    def test_dithered_shadow_is_refused(self):
        image = crate()
        px = image.load()
        for y in range(image.height):
            for x in range(image.width):
                if px[x, y] == kit.SHADOW and (x + y) % 2:
                    px[x, y] = kit.CLEAR
        self.assertIn("shadow: dithered", self.faults(image))

    def test_checkerboard_of_solid_pixels_is_refused(self):
        image = Image.new("RGBA", (32, 32), kit.CLEAR)
        for y in range(4, 20):
            for x in range(6, 26):
                image.putpixel((x, y), kit.IRON[4])
        for y in range(20, 27):
            for x in range(4, 28):
                if (x + y) % 2:
                    image.putpixel((x, y), kit.OUTLINE_COOL)
        self.assertIn("checkerboard", self.faults(image))

    def test_colour_off_the_palette_is_refused(self):
        image = crate()
        image.putpixel((10, 10), (1, 200, 3, 255))
        self.assertIn("palette:", self.faults(image))

    def test_pure_black_is_refused(self):
        image = crate()
        image.putpixel((10, 10), (0, 0, 0, 255))
        self.assertIn("black:", self.faults(image))

    def test_cool_outline_round_a_warm_piece_is_refused(self):
        piece = kit.Sprite(32, 32)
        piece.rect(4, 4, 27, 28, kit.WOOD[5])
        piece.outline(kit.OUTLINE_COOL)
        self.assertIn("outline:", self.faults(piece.im))
        self.assertEqual(check.check_image(piece.finish().im), [])

    def test_master_palette_pieces_use_the_graded_shadow(self):
        colours = kit.load_master_palette()
        image = Image.new("RGBA", (32, 32), kit.CLEAR)
        for y in range(8, 24):
            for x in range(8, 24):
                image.putpixel((x, y), (*colours[40], 255))
        for x in range(9, 27):
            image.putpixel((x, 24), kit.MASTER_SHADOW)
        self.assertEqual(check.check_image(image, check.MASTER), [])
        image.putpixel((9, 24), kit.SHADOW)
        self.assertIn("glass:", self.faults(image, check.MASTER))


class KitFinish(unittest.TestCase):
    def test_flatten_shadow_fills_a_dither_and_sets_the_strength(self):
        image = Image.new("RGBA", (32, 32), kit.CLEAR)
        for x in range(4, 20):
            if x % 2:
                image.putpixel((x, 20), (42, 23, 34, 110))
        flat = kit.flatten_shadow(image)
        row = [flat.getpixel((x, 20)) for x in range(5, 20)]
        self.assertEqual(set(row), {kit.SHADOW})

    def test_soft_outline_is_lighter_along_a_lit_top(self):
        image = crate()
        top = image.getpixel((14, 3))
        side = image.getpixel((3, 22))
        self.assertGreater(kit.luminance(top), kit.luminance(side))
        self.assertLess(kit.luminance(top), kit.luminance(image.getpixel((14, 5))))

    def test_every_ramp_shade_is_on_the_liberated_palette(self):
        colours = set(kit.load_palette())
        ramps = (
            kit.IRON, kit.STEEL, kit.RUST, kit.WOOD, kit.TAN, kit.CANVAS, kit.OLIVE, kit.RED,
            kit.BLUE, kit.NAVY, kit.YEL, kit.FLAME, kit.PLUM, kit.VIOLET, kit.GREEN, kit.BLACK,
        )  # fmt: skip
        for shades in ramps:
            for shade in shades:
                self.assertIn(shade[:3], colours, check.hex_of(shade))


class EveryDrawnPiece(unittest.TestCase):
    def test_every_cut_piece_has_its_drawing_and_keeps_the_rules(self):
        pieces = check.drawn_pieces()
        self.assertGreaterEqual(len(pieces), 138)
        broken = {}
        for name, palette in sorted(pieces.items()):
            path = check.DRAWN / name
            self.assertTrue(path.is_file(), f"{name} is cut by the game but is not in the folder")
            faults = check.check_file(path, palette)
            if faults:
                broken[name] = faults
        self.assertEqual(broken, {})

    def test_no_drawing_sits_in_the_folder_uncut(self):
        on_disk = {path.name for path in check.DRAWN.glob("*.png")}
        self.assertEqual(on_disk - set(check.drawn_pieces()), set())


if __name__ == "__main__":
    unittest.main()
