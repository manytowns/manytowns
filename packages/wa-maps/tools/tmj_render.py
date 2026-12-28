#!/usr/bin/env python3
"""Shared raster helpers for generated TMJ visual review tools."""

from __future__ import annotations

import json
from collections.abc import Iterable, Iterator, Sequence
from pathlib import Path
from typing import Any

from PIL import Image

GID_MASK = 0x0FFFFFFF
BACKGROUND = (24, 22, 20, 255)


def flat_layers(layers: Sequence[dict[str, Any]]) -> Iterator[dict[str, Any]]:
    """Yield visible layers depth-first in Tiled render order."""
    for layer in layers:
        if layer["type"] == "group":
            if layer.get("visible", True):
                yield from flat_layers(layer["layers"])
        else:
            yield layer


def nearest(image: Image.Image, scale: int) -> Image.Image:
    if scale < 1:
        raise ValueError("scale must be at least 1")
    if scale == 1:
        return image.copy()
    return image.resize(
        (image.width * scale, image.height * scale),
        Image.Resampling.NEAREST,
    )


def crop_with_background(
    image: Image.Image,
    box: tuple[int, int, int, int],
    background: tuple[int, int, int, int] = BACKGROUND,
) -> Image.Image:
    """Crop a box without introducing transparent/black edges outside the map."""
    left, top, right, bottom = box
    if right <= left or bottom <= top:
        raise ValueError(f"invalid crop box {box}")
    out = Image.new("RGBA", (right - left, bottom - top), background)
    source = (
        max(0, left),
        max(0, top),
        min(image.width, right),
        min(image.height, bottom),
    )
    if source[2] <= source[0] or source[3] <= source[1]:
        return out
    region = image.crop(source)
    out.alpha_composite(region, (source[0] - left, source[1] - top))
    return out


class TmjRenderer:
    """Render one generated TMJ with the exact referenced tileset images."""

    def __init__(self, tmj_path: Path):
        self.path = tmj_path
        self.tmj: dict[str, Any] = json.loads(tmj_path.read_text())
        self.tile_width = int(self.tmj["tilewidth"])
        self.tile_height = int(self.tmj["tileheight"])
        self.width = int(self.tmj["width"])
        self.height = int(self.tmj["height"])
        self.pixel_size = (self.width * self.tile_width, self.height * self.tile_height)
        self.tilesets: list[tuple[dict[str, Any], Image.Image]] = []
        for tileset in sorted(self.tmj["tilesets"], key=lambda item: item["firstgid"]):
            image_path = tileset["image"].split("?", 1)[0].split("#", 1)[0]
            image = Image.open(tmj_path.parent / image_path).convert("RGBA")
            self.tilesets.append((tileset, image))
        self._tile_cache: dict[int, Image.Image | None] = {0: None}

    @property
    def layers(self) -> list[dict[str, Any]]:
        return list(flat_layers(self.tmj["layers"]))

    def tile_image(self, raw_gid: int) -> Image.Image | None:
        gid = raw_gid & GID_MASK
        if gid in self._tile_cache:
            return self._tile_cache[gid]
        for tileset, image in reversed(self.tilesets):
            if gid < tileset["firstgid"]:
                continue
            local = gid - tileset["firstgid"]
            col = local % tileset["columns"]
            row = local // tileset["columns"]
            x = tileset["margin"] + col * (tileset["tilewidth"] + tileset["spacing"])
            y = tileset["margin"] + row * (tileset["tileheight"] + tileset["spacing"])
            if x + tileset["tilewidth"] > image.width or y + tileset["tileheight"] > image.height:
                raise ValueError(
                    f"{self.path}: gid {gid} resolves outside tileset {tileset.get('name', local)}"
                )
            tile = image.crop(
                (
                    x,
                    y,
                    x + tileset["tilewidth"],
                    y + tileset["tileheight"],
                )
            )
            self._tile_cache[gid] = tile
            return tile
        raise ValueError(f"{self.path}: gid {gid} does not resolve to a tileset")

    def paint_layer(self, canvas: Image.Image, layer: dict[str, Any]) -> None:
        if layer["type"] != "tilelayer" or not layer.get("visible", True):
            return
        for index, raw_gid in enumerate(layer["data"]):
            tile = self.tile_image(raw_gid)
            # Tiled flip flags (top bits): diagonal first, then horizontal and
            # vertical, as the engine applies them. Ignoring them drew every
            # mirrored right-edge tile (corner stones, pilasters) unmirrored.
            if tile is not None and raw_gid & ~GID_MASK:
                if raw_gid & 0x20000000:
                    tile = tile.transpose(Image.Transpose.TRANSPOSE)
                if raw_gid & 0x80000000:
                    tile = tile.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
                if raw_gid & 0x40000000:
                    tile = tile.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
            if tile is None:
                continue
            x = (index % self.width) * self.tile_width
            y = (index // self.width) * self.tile_height
            canvas.alpha_composite(tile, (x, y))

    def render(
        self,
        layers: Iterable[dict[str, Any]] | None = None,
        *,
        transparent: bool = False,
        skip_names: set[str] | None = None,
    ) -> Image.Image:
        background = (0, 0, 0, 0) if transparent else BACKGROUND
        canvas = Image.new("RGBA", self.pixel_size, background)
        skipped = skip_names or set()
        for layer in layers if layers is not None else self.layers:
            if layer.get("name") not in skipped:
                self.paint_layer(canvas, layer)
        return canvas

    def split_at_floor(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        below: list[dict[str, Any]] = []
        above: list[dict[str, Any]] = []
        seen_floor = False

        def walk(layers: Sequence[dict[str, Any]]) -> None:
            nonlocal seen_floor
            for layer in layers:
                if layer["type"] == "group":
                    if layer.get("visible", True):
                        walk(layer["layers"])
                elif layer["type"] == "objectgroup":
                    if layer.get("name") == "floorLayer":
                        seen_floor = True
                elif layer["type"] == "tilelayer":
                    (above if seen_floor else below).append(layer)

        walk(self.tmj["layers"])
        if not seen_floor:
            raise ValueError(f'{self.path}: no "floorLayer" boundary')
        return below, above

    def scene_planes(self) -> tuple[Image.Image, Image.Image]:
        below, above = self.split_at_floor()
        skipped = {"collisions", "start"}
        return (
            self.render(below, skip_names=skipped),
            self.render(above, transparent=True, skip_names=skipped),
        )

    def collision_cells(self) -> set[tuple[int, int]]:
        cells: set[tuple[int, int]] = set()
        for layer in self.layers:
            if layer["type"] != "tilelayer" or layer.get("name") != "collisions":
                continue
            for index, gid in enumerate(layer["data"]):
                if gid & GID_MASK:
                    cells.add((index % self.width, index // self.width))
        return cells

    def art_cells(
        self,
        bounds: tuple[int, int, int, int],
    ) -> set[tuple[int, int]]:
        """Return non-background art cells inside tile bounds x/y/w/h."""
        x0, y0, width, height = bounds
        x1, y1 = x0 + width, y0 + height
        cells: set[tuple[int, int]] = set()
        skipped = {"ground", "deco", "collisions", "start"}
        for layer in self.layers:
            if layer["type"] != "tilelayer":
                continue
            base_name = layer.get("name", "").split("@", 1)[0]
            if base_name in skipped:
                continue
            for index, gid in enumerate(layer["data"]):
                if not gid & GID_MASK:
                    continue
                x, y = index % self.width, index // self.width
                if x0 <= x < x1 and y0 <= y < y1:
                    cells.add((x, y))
        return cells

    def collision_overlay(
        self,
        canvas: Image.Image,
        *,
        color: tuple[int, int, int, int] = (220, 40, 40, 105),
    ) -> Image.Image:
        result = canvas.copy()
        overlay = Image.new("RGBA", self.pixel_size, (0, 0, 0, 0))
        cell = Image.new("RGBA", (self.tile_width, self.tile_height), color)
        for x, y in self.collision_cells():
            overlay.alpha_composite(cell, (x * self.tile_width, y * self.tile_height))
        return Image.alpha_composite(result, overlay)

    def with_avatar(
        self,
        below: Image.Image,
        above: Image.Image,
        avatar: Image.Image,
        tile_position: tuple[int, int],
    ) -> Image.Image:
        return self.with_avatars(below, above, avatar, [tile_position])

    def with_avatars(
        self,
        below: Image.Image,
        above: Image.Image,
        avatar: Image.Image,
        tile_positions: Iterable[tuple[int, int]],
    ) -> Image.Image:
        result = below.copy()
        for tx, ty in tile_positions:
            x = tx * self.tile_width + self.tile_width // 2 - avatar.width // 2
            y = (ty + 1) * self.tile_height - avatar.height
            result.alpha_composite(avatar, (x, y))
        result.alpha_composite(above)
        return result
