#!/usr/bin/env python3
"""The prop repairs are well formed, fit their props, and change only pixels."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image

import prop_repairs

MANIFEST = Path(__file__).resolve().parents[1] / "generated" / "prop-asset-manifest.json"
RED, BLUE = (200, 40, 40, 255), (40, 40, 200, 255)


def sheet() -> Image.Image:
    """A red thing 10 wide and 8 tall, with a blue neighbour's corner beside it."""
    image = Image.new("RGBA", (64, 32))
    image.paste(RED, (4, 12, 14, 20))
    image.paste(BLUE, (20, 12, 23, 14))
    return image


class Repairs(unittest.TestCase):
    def test_a_prop_without_a_repair_is_left_alone(self):
        block = sheet().crop((0, 0, 32, 32))
        self.assertIs(prop_repairs.repaired(block, sheet(), None), block)

    def test_loose_bits_go_and_the_rest_stays_where_it_was(self):
        block = sheet().crop((0, 0, 32, 32))
        out = prop_repairs.repaired(block, sheet(), {"keepLargest": True})
        self.assertEqual(out.size, block.size)
        self.assertEqual(out.getbbox(), (4, 12, 14, 20))

    def test_a_large_loose_shadow_is_not_the_largest_piece(self):
        block = sheet().crop((0, 0, 32, 32))
        block.paste((42, 23, 34, 120), (0, 24, 32, 32))
        self.assertEqual(prop_repairs.largest_piece(block).getbbox(), (4, 12, 14, 20))

    def test_a_new_cut_stands_at_the_bottom_centre_or_where_it_is_told(self):
        block = Image.new("RGBA", (32, 32))
        layer = {"rect": [4, 12, 10, 8]}
        out = prop_repairs.repaired(block, sheet(), {"layers": [layer]})
        self.assertEqual(out.getbbox(), (11, 24, 21, 32))
        out = prop_repairs.repaired(block, sheet(), {"layers": [{**layer, "at": [0, 3]}]})
        self.assertEqual(out.getbbox(), (0, 3, 10, 11))

    def test_a_cut_that_does_not_fit_is_refused(self):
        block = Image.new("RGBA", (32, 32))
        for layer in ({"rect": [0, 0, 40, 8]}, {"rect": [60, 0, 8, 8]}):
            with self.assertRaises(ValueError):
                prop_repairs.repaired(block, sheet(), {"layers": [layer]})

    def test_a_malformed_repair_is_refused(self):
        for repair in ({"reason": "x"}, {"keepLargest": True}, {"reason": "x", "erase": []}):
            with tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / "repairs.json"
                document = {"schemaVersion": "prop-repairs@1", "repairs": {"A": repair}}
                path.write_text(json.dumps(document), encoding="utf-8")
                with self.assertRaises(ValueError):
                    prop_repairs.load_repairs(path)

    def test_every_repair_names_a_prop_and_fits_its_block(self):
        items = json.loads(MANIFEST.read_text(encoding="utf-8"))["items"]
        geometry = {item["prefabName"]: item["geometry"] for item in items}
        for name, repair in prop_repairs.load_repairs().items():
            with self.subTest(name):
                self.assertIn(name, geometry)
                width = geometry[name]["width"] * 32
                height = geometry[name]["height"] * 32
                for layer in repair.get("layers", []):
                    _, _, wide, tall = layer["rect"]
                    left, top = layer.get("at", [0, 0])
                    self.assertLessEqual(left + wide, width)
                    self.assertLessEqual(top + tall, height)


if __name__ == "__main__":
    unittest.main()
