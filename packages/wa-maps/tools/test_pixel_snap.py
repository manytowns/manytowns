#!/usr/bin/env python3
"""Regression tests for generated-image normalization."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageDraw


HERE = Path(__file__).resolve().parent


class PixelSnapTests(unittest.TestCase):
    def test_preserves_transparency_while_reducing_detected_pixel_scale(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            logical = Image.new("RGBA", (24, 24), (0, 0, 0, 0))
            draw = ImageDraw.Draw(logical)
            for y in range(4, 20):
                inset = abs(12 - y) // 2
                for x in range(4 + inset, 20 - inset):
                    draw.point((x, y), fill=(160 + (x % 3) * 20, 70 + y * 2, 35, 255))
            source = root / "transparent-3x.png"
            output = root / "snapped.png"
            logical.resize((72, 72), Image.Resampling.NEAREST).save(source)

            result = subprocess.run(
                [
                    sys.executable,
                    str(HERE / "pixel-snap.py"),
                    "--input",
                    str(source),
                    "--output",
                    str(output),
                    "--tiles-w",
                    "1",
                ],
                check=True,
                capture_output=True,
                text=True,
            )

            with Image.open(output).convert("RGBA") as snapped:
                self.assertEqual(snapped.size, (32, 32))
                self.assertEqual(snapped.getpixel((0, 0))[3], 0)
                self.assertEqual(snapped.getpixel((16, 16))[3], 255)
                self.assertIsNotNone(snapped.getchannel("A").getbbox())
            self.assertIn("snapped->keyed->cropped", result.stdout)


if __name__ == "__main__":
    unittest.main()
