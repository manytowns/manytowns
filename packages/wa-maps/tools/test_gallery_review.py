#!/usr/bin/env python3
"""Synthetic tests for the bounded Test Gallery visual-review bundle."""

from __future__ import annotations

import json
import tempfile
import time
import unittest
from pathlib import Path

from PIL import Image, ImageChops

from render_gallery_review import generate_review


class GalleryReviewTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.dist = self.root / "dist"
        self.output = self.root / "review"
        self.avatar = self.root / "avatar.png"
        self._write_fixture("build-one")

    def tearDown(self) -> None:
        self.temp.cleanup()

    def _write_fixture(self, build_id: str) -> None:
        zoo = self.dist / "zoo"
        tilesets = zoo / "tilesets"
        wokas = self.dist / "wokas" / "lpc"
        tilesets.mkdir(parents=True, exist_ok=True)
        wokas.mkdir(parents=True, exist_ok=True)
        (self.dist / "BUILD_ID").write_text(build_id + "\n")

        tile = Image.new("RGBA", (16, 16), (140, 100, 70, 255))
        tile.save(tilesets / "test.png")
        avatar = Image.new("RGBA", (96, 128), (0, 0, 0, 0))
        avatar.paste(Image.new("RGBA", (32, 32), (30, 120, 240, 255)), (32, 0))
        avatar.save(self.avatar)

        size = 8 * 8
        ground = [1] * size
        props = [0] * size
        props[3 * 8 + 3] = 1
        collisions = [0] * size
        collisions[3 * 8 + 3] = 1
        above = [0] * size
        above[2 * 8 + 3] = 1
        tmj = {
            "width": 8,
            "height": 8,
            "tilewidth": 16,
            "tileheight": 16,
            "tilesets": [
                {
                    "firstgid": 1,
                    "image": "tilesets/test.png?v=build-one",
                    "columns": 1,
                    "tilewidth": 16,
                    "tileheight": 16,
                    "margin": 0,
                    "spacing": 0,
                }
            ],
            "layers": [
                {"type": "tilelayer", "name": "ground", "visible": True, "data": ground},
                {"type": "tilelayer", "name": "props", "visible": True, "data": props},
                {
                    "type": "tilelayer",
                    "name": "collisions",
                    "visible": True,
                    "data": collisions,
                },
                {"type": "objectgroup", "name": "floorLayer", "visible": True},
                {
                    "type": "group",
                    "name": "above",
                    "visible": True,
                    "layers": [
                        {
                            "type": "tilelayer",
                            "name": "above-props",
                            "visible": True,
                            "data": above,
                        }
                    ],
                },
            ],
        }
        (zoo / "sample.tmj").write_text(json.dumps(tmj))
        (zoo / "sample.wam").write_text(
            json.dumps(
                {
                    "areas": [
                        {
                            "name": "01 sample/object",
                            "x": 16,
                            "y": 16,
                            "width": 64,
                            "height": 64,
                            "properties": [],
                        }
                    ]
                }
            )
        )
        (zoo / "legend.json").write_text(
            json.dumps(
                {
                    "sample": [
                        {
                            "n": 1,
                            "id": "sample/object",
                            "proves": "one rendered object",
                        }
                    ]
                }
            )
        )

    def test_generates_all_views_manifest_index_and_checklist(self) -> None:
        run = generate_review(
            self.dist,
            self.output,
            keep_runs=2,
            zoom=2,
            avatar_path=self.avatar,
        )
        manifest = json.loads((run / "manifest.json").read_text())
        case = manifest["halls"][0]["cases"][0]

        self.assertEqual(manifest["schemaVersion"], "gallery-review@1")
        self.assertEqual(manifest["buildId"], "build-one")
        self.assertEqual(case["id"], "sample/object")
        self.assertEqual(set(case["files"]), {"render", "collision", "behind", "front"})
        self.assertTrue((run / "index.html").exists())
        self.assertIn("sample/object", (run / "review-checklist.md").read_text())
        self.assertEqual((self.output / "CURRENT").read_text().strip(), "build-one")

        images = {
            kind: Image.open(run / path).convert("RGBA") for kind, path in case["files"].items()
        }
        self.assertTrue(all(image.size == (192, 192) for image in images.values()))
        self.assertIsNotNone(
            ImageChops.difference(
                images["render"].convert("RGB"),
                images["collision"].convert("RGB"),
            ).getbbox()
        )
        for kind in ("behind", "front"):
            pixels = (
                images[kind].get_flattened_data()
                if hasattr(images[kind], "get_flattened_data")
                else images[kind].getdata()
            )
            blue_pixels = sum(
                1
                for red, green, blue, alpha in pixels
                if blue > 200 and red < 60 and green < 160 and alpha
            )
            self.assertGreater(blue_pixels, 0, f"{kind} view omitted the WOKA")

    def test_prunes_history_to_the_configured_run_count(self) -> None:
        for build_id in ("build-one", "build-two", "build-three"):
            self._write_fixture(build_id)
            generate_review(
                self.dist,
                self.output,
                keep_runs=2,
                avatar_path=self.avatar,
            )
            time.sleep(0.002)

        runs = sorted(path.name for path in (self.output / "runs").iterdir())
        self.assertEqual(runs, ["build-three", "build-two"])
        self.assertEqual((self.output / "CURRENT").read_text().strip(), "build-three")

    def test_rejects_a_legend_case_without_a_wam_area(self) -> None:
        wam = self.dist / "zoo" / "sample.wam"
        wam.write_text(json.dumps({"areas": []}))
        with self.assertRaisesRegex(ValueError, "missing gallery area"):
            generate_review(
                self.dist,
                self.output,
                avatar_path=self.avatar,
            )


if __name__ == "__main__":
    unittest.main()
