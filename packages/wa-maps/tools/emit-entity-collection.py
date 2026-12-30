#!/usr/bin/env python3
"""Materialize the compiler-owned world-prop manifest for the game.

The map editor needs a static, complete collection to render both new and
grandfathered WAM placements. Identity, source geometry, collision, initial
taxonomy, and license facts therefore come only from the tracked
``generated/prop-asset-manifest.json``. This tool performs the byte-producing
PIL crop and collection JSON projection; it owns no parallel taxonomy or
identity rules.

Run from the repository root:
  python3 packages/wa-maps/tools/emit-entity-collection.py [OUT_DIR] [--game GAME [--setting SETTING]]

With --game, the collection also has the props of ``games/GAME/props/manifest.json``, and with
--setting those of the setting it is played in, in ``games/SETTING``. --themes adds those of the
engine's packs that the game turns on, by their folders in ``themes``: ``--themes offices,shops``.

Output (default ``assets/lpc-composed/props/``): ``PropCollection.json`` plus
``props/<namespace>/<PREFAB_NAME>.png``.
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import shutil
import stat
import sys
from collections import defaultdict
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[3]
DEFAULT_MANIFEST = REPO / "packages" / "wa-maps" / "generated" / "prop-asset-manifest.json"
DEFAULT_OUTPUT = REPO / "assets" / "lpc-composed" / "props"

SCHEMA_VERSION = "asset-manifest@1"
ASSET_TYPE = "world_prop"
COLLECTION_NAME = "World Props"
SHA256 = re.compile(r"^[0-9a-f]{64}$")
PREFAB_NAME = re.compile(r"^[A-Z0-9]+(?:_[A-Z0-9]+)*$")
NAMESPACE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
GAME_ASSETS = re.compile(r"^(?:games|themes)/[a-z0-9]+(?:-[a-z0-9]+)*/assets/")
PRESENTATION_CATEGORY = re.compile(r"^mt-[a-z0-9]+(?:-[a-z0-9]+)*$")


def _record(value: Any, context: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"{context} must be an object")
    return value


def _positive_int(value: Any, context: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise ValueError(f"{context} must be a positive integer")
    return value


def _nonnegative_int(value: Any, context: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        raise ValueError(f"{context} must be a non-negative integer")
    return value


def _safe_relative_path(value: Any, context: str) -> str:
    if not isinstance(value, str) or not value or "\\" in value:
        raise ValueError(f"{context} must be a non-empty POSIX relative path")
    parts = value.split("/")
    if value.startswith("/") or any(part in {"", ".", ".."} for part in parts):
        raise ValueError(f"{context} must be a confined POSIX relative path")
    return value


def _validate_item(value: Any, index: int) -> dict[str, Any]:
    context = f"items[{index}]"
    item = _record(value, context)
    prefab_name = item.get("prefabName")
    namespace = item.get("namespace")
    if not isinstance(prefab_name, str) or not PREFAB_NAME.fullmatch(prefab_name):
        raise ValueError(f"{context}.prefabName is invalid")
    if not isinstance(namespace, str) or not NAMESPACE.fullmatch(namespace):
        raise ValueError(f"{context}.namespace is invalid")
    if item.get("manifestKey") != f"mt:{namespace}:{prefab_name}":
        raise ValueError(f"{context}.manifestKey is not the stable prefab id")
    if not isinstance(item.get("displayName"), str) or not item["displayName"].strip():
        raise ValueError(f"{context}.displayName must be non-empty")
    category = item.get("presentationCategory")
    if not isinstance(category, str) or not PRESENTATION_CATEGORY.fullmatch(category):
        raise ValueError(f"{context}.presentationCategory is invalid")
    if item.get("tags") != [category]:
        raise ValueError(f"{context}.tags must contain exactly the initial category")
    expected_image = f"props/{namespace}/{prefab_name}.png"
    if _safe_relative_path(item.get("imagePath"), f"{context}.imagePath") != expected_image:
        raise ValueError(f"{context}.imagePath is not the stable collection path")
    if not isinstance(item.get("class"), str) or not item["class"]:
        raise ValueError(f"{context}.class must be non-empty")
    if not isinstance(item.get("electedLicense"), str) or not item["electedLicense"]:
        raise ValueError(f"{context}.electedLicense must be non-empty")
    if not isinstance(item.get("licenseShareAlike"), bool):
        raise ValueError(f"{context}.licenseShareAlike must be boolean")
    if not isinstance(item.get("sourceDigest"), str) or not SHA256.fullmatch(item["sourceDigest"]):
        raise ValueError(f"{context}.sourceDigest must be lowercase SHA-256")

    atlas = _record(item.get("sourceAtlas"), f"{context}.sourceAtlas")
    atlas_path = _safe_relative_path(atlas.get("path"), f"{context}.sourceAtlas.path")
    if not atlas_path.startswith("assets/") and not GAME_ASSETS.match(atlas_path):
        raise ValueError(f"{context}.sourceAtlas.path must remain below assets/ or a game's")
    if not isinstance(atlas.get("packName"), str) or not atlas["packName"]:
        raise ValueError(f"{context}.sourceAtlas.packName must be non-empty")
    tile_size = _positive_int(atlas.get("tileSize"), f"{context}.sourceAtlas.tileSize")
    columns = _positive_int(atlas.get("columns"), f"{context}.sourceAtlas.columns")
    rows = _positive_int(atlas.get("rows"), f"{context}.sourceAtlas.rows")

    geometry = _record(item.get("geometry"), f"{context}.geometry")
    x = _nonnegative_int(geometry.get("x"), f"{context}.geometry.x")
    y = _nonnegative_int(geometry.get("y"), f"{context}.geometry.y")
    width = _positive_int(geometry.get("width"), f"{context}.geometry.width")
    height = _positive_int(geometry.get("height"), f"{context}.geometry.height")
    footprint_rows = _nonnegative_int(
        geometry.get("footprintRows"), f"{context}.geometry.footprintRows"
    )
    overhead_rows = _nonnegative_int(
        geometry.get("overheadRows"), f"{context}.geometry.overheadRows"
    )
    if footprint_rows > height or footprint_rows + overhead_rows != height:
        raise ValueError(f"{context}.geometry vertical bands are invalid")
    footprint = _record(geometry.get("footprint"), f"{context}.geometry.footprint")
    footprint_x = _nonnegative_int(footprint.get("x"), f"{context}.geometry.footprint.x")
    footprint_width = _positive_int(footprint.get("width"), f"{context}.geometry.footprint.width")
    if footprint_x + footprint_width > width:
        raise ValueError(f"{context}.geometry.footprint exceeds the sprite width")
    if x + width > columns or y + height > rows:
        raise ValueError(f"{context}.geometry source rectangle exceeds the atlas")

    collision_grid = item.get("collisionGrid")
    if footprint_rows == 0:
        if collision_grid is not None:
            raise ValueError(f"{context}.collisionGrid must be null without a footprint")
    else:
        if not isinstance(collision_grid, list) or len(collision_grid) != height:
            raise ValueError(f"{context}.collisionGrid has the wrong height")
        if any(
            not isinstance(row, list)
            or len(row) != width
            or any(
                not isinstance(cell, int) or isinstance(cell, bool) or cell not in (0, 1)
                for cell in row
            )
            for row in collision_grid
        ):
            raise ValueError(f"{context}.collisionGrid must be a binary height-by-width grid")

    # Store normalized facts used by the byte writer without adding them to the
    # serialized manifest object.
    item["_crop"] = {
        "atlasPath": atlas_path,
        "tileSize": tile_size,
        "columns": columns,
        "rows": rows,
        "x": x,
        "y": y,
        "width": width,
        "height": height,
    }
    return item


def load_manifest(path: str | os.PathLike[str] = DEFAULT_MANIFEST) -> dict[str, Any]:
    manifest_path = Path(path)
    with manifest_path.open("r", encoding="utf-8") as source:
        manifest = _record(json.load(source), "manifest")
    if manifest.get("schemaVersion") != SCHEMA_VERSION:
        raise ValueError(f"manifest.schemaVersion must be {SCHEMA_VERSION}")
    if manifest.get("assetType") != ASSET_TYPE:
        raise ValueError(f"manifest.assetType must be {ASSET_TYPE}")
    if manifest.get("collectionName") != COLLECTION_NAME:
        raise ValueError(f"manifest.collectionName must be {COLLECTION_NAME}")
    if not isinstance(manifest.get("sourceDigest"), str) or not SHA256.fullmatch(
        manifest["sourceDigest"]
    ):
        raise ValueError("manifest.sourceDigest must be lowercase SHA-256")
    raw_items = manifest.get("items")
    if not isinstance(raw_items, list):
        raise ValueError("manifest.items must be an array")
    if manifest.get("itemCount") != len(raw_items):
        raise ValueError("manifest.itemCount does not match items length")
    items = [_validate_item(value, index) for index, value in enumerate(raw_items)]
    ids = [item["manifestKey"] for item in items]
    if len(set(ids)) != len(ids):
        raise ValueError("manifest contains duplicate prefab ids")
    manifest["items"] = items
    return manifest


def with_game(manifest: dict[str, Any], game: str, root: str = "games") -> dict[str, Any]:
    """The props so far and then those in ``games/<game>``, or in ``themes/<pack>``."""
    if not NAMESPACE.fullmatch(game):
        raise ValueError(f"{game!r} cannot be the folder of a game")
    more = load_manifest(REPO / root / game / "props" / "manifest.json")["items"]
    known = {item["prefabName"] for item in manifest["items"]}
    twice = sorted(item["prefabName"] for item in more if item["prefabName"] in known)
    if twice:
        raise ValueError(f"there are already props called {', '.join(twice)}")
    return {**manifest, "items": [*manifest["items"], *more]}


def with_finished(manifest: dict[str, Any], props: Path) -> dict[str, Any]:
    """The same props, cut from the finished pictures that ``finished.json`` has for their sheets."""
    if not (props / "finished.json").is_file():
        return manifest
    finished = json.loads((props / "finished.json").read_text("utf-8")).get("sheets", {})
    assets = props.parent.relative_to(REPO) / "assets"

    def cut(item: dict[str, Any]) -> dict[str, Any]:
        image = finished.get(item["sourceAtlas"]["packName"])
        if image is None:
            return item
        return {**item, "_crop": {**item["_crop"], "atlasPath": (assets / image).as_posix()}}

    return {**manifest, "items": [cut(item) for item in manifest["items"]]}


def build_collection(manifest: dict[str, Any]) -> dict[str, Any]:
    """Project manifest metadata to the exact collection shape."""
    collection: list[dict[str, Any]] = []
    for item in manifest["items"]:
        entry: dict[str, Any] = {
            "id": item["manifestKey"],
            "name": item["displayName"],
            "tags": list(item["tags"]),
            "imagePath": item["imagePath"],
            "direction": "Down",
            "color": "default",
        }
        if item["collisionGrid"] is not None:
            entry["collisionGrid"] = item["collisionGrid"]
        collection.append(entry)
    collection.sort(key=lambda entry: (entry["tags"][0], entry["name"], entry["id"]))
    return {
        "collectionName": manifest["collectionName"],
        "tags": [],
        "version": "1",
        "collection": collection,
    }


def emit_prop_images(
    manifest: dict[str, Any],
    out_dir: str | os.PathLike[str],
    source_root: str | os.PathLike[str] = REPO,
) -> None:
    """Crop every manifest item from its cataloged atlas without deriving metadata."""
    # Pillow is intentionally a byte-production dependency, not a requirement
    # for loading or testing the pure manifest-to-collection projection.
    from PIL import Image

    output = Path(out_dir)
    resolved_source_root = Path(source_root).resolve()
    items_by_atlas: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for item in manifest["items"]:
        items_by_atlas[item["_crop"]["atlasPath"]].append(item)

    for relative_atlas, items in items_by_atlas.items():
        atlas_path = (resolved_source_root / relative_atlas).resolve()
        if not atlas_path.is_relative_to(resolved_source_root):
            raise ValueError(f"source atlas escaped the repository: {relative_atlas}")
        first = items[0]["_crop"]
        with Image.open(atlas_path) as source_image:
            atlas = source_image.convert("RGBA")
            expected_size = (
                first["columns"] * first["tileSize"],
                first["rows"] * first["tileSize"],
            )
            if atlas.size != expected_size:
                raise ValueError(
                    f"{relative_atlas}: atlas is {atlas.size[0]}x{atlas.size[1]}, "
                    f"expected {expected_size[0]}x{expected_size[1]}"
                )
            for item in items:
                crop = item["_crop"]
                if (
                    crop["tileSize"] != first["tileSize"]
                    or crop["columns"] != first["columns"]
                    or crop["rows"] != first["rows"]
                ):
                    raise ValueError(f"{relative_atlas}: manifest repeats inconsistent atlas facts")
                tile = crop["tileSize"]
                box = (
                    crop["x"] * tile,
                    crop["y"] * tile,
                    (crop["x"] + crop["width"]) * tile,
                    (crop["y"] + crop["height"]) * tile,
                )
                destination = output / item["imagePath"]
                destination.parent.mkdir(parents=True, exist_ok=True)
                atlas.crop(box).save(destination)


def _collection_bytes(document: dict[str, Any]) -> bytes:
    return (json.dumps(document, indent=2) + "\n").encode("utf-8")


def _expected_tree(manifest: dict[str, Any]) -> tuple[set[str], set[str]]:
    files = {"PropCollection.json", *(item["imagePath"] for item in manifest["items"])}
    directories: set[str] = set()
    for relative_file in files:
        parent = Path(relative_file).parent
        while parent != Path("."):
            directories.add(parent.as_posix())
            parent = parent.parent
    return files, directories


def verify_materialized_collection(
    manifest: dict[str, Any],
    document: dict[str, Any],
    out_dir: str | os.PathLike[str],
) -> None:
    """Require the staged tree to be the exact manifest projection."""
    from PIL import Image

    output = Path(out_dir)
    if document != build_collection(manifest):
        raise ValueError("collection document differs from the manifest projection")
    expected_files, expected_directories = _expected_tree(manifest)
    actual_files: set[str] = set()
    actual_directories: set[str] = set()
    for path in output.rglob("*"):
        relative = path.relative_to(output).as_posix()
        if path.is_symlink():
            raise ValueError(f"materialized collection contains a symlink: {relative}")
        if path.is_file():
            actual_files.add(relative)
        elif path.is_dir():
            actual_directories.add(relative)
        else:
            raise ValueError(f"materialized collection contains a special file: {relative}")

    if actual_files != expected_files:
        missing = sorted(expected_files - actual_files)
        unexpected = sorted(actual_files - expected_files)
        raise ValueError(
            "materialized collection file set differs from the manifest "
            f"(missing={missing}, unexpected={unexpected})"
        )
    if actual_directories != expected_directories:
        missing = sorted(expected_directories - actual_directories)
        unexpected = sorted(actual_directories - expected_directories)
        raise ValueError(
            "materialized collection directory set differs from the manifest "
            f"(missing={missing}, unexpected={unexpected})"
        )

    collection_path = output / "PropCollection.json"
    if collection_path.read_bytes() != _collection_bytes(document):
        raise ValueError("materialized PropCollection.json differs from the manifest projection")

    for item in manifest["items"]:
        crop = item["_crop"]
        expected_size = (
            crop["width"] * crop["tileSize"],
            crop["height"] * crop["tileSize"],
        )
        image_path = output / item["imagePath"]
        with Image.open(image_path) as image:
            if image.format != "PNG":
                raise ValueError(f"{item['imagePath']}: materialized image is not PNG")
            if image.size != expected_size:
                raise ValueError(
                    f"{item['imagePath']}: materialized image is "
                    f"{image.size[0]}x{image.size[1]}, expected "
                    f"{expected_size[0]}x{expected_size[1]}"
                )
            image.verify()


def _materialization_sibling(output: Path, role: str) -> Path:
    if role not in {"staging", "previous"}:
        raise ValueError(f"invalid materialization sibling role: {role}")
    return output.parent / f".{output.name}.materialize.{role}"


def _confined_sibling(path: Path, output: Path, role: str) -> None:
    if path != _materialization_sibling(output, role):
        raise RuntimeError(f"refusing to remove an unconfined materialization path: {path}")


def _assert_parent_anchor(output: Path, parent_fd: int) -> None:
    opened = os.fstat(parent_fd)
    try:
        current = output.parent.stat(follow_symlinks=False)
    except OSError as error:
        raise RuntimeError(f"materialization parent path changed: {output.parent}") from error
    if not stat.S_ISDIR(current.st_mode) or (opened.st_dev, opened.st_ino) != (
        current.st_dev,
        current.st_ino,
    ):
        raise RuntimeError(f"materialization parent path changed: {output.parent}")


def _remove_sibling_tree(path: Path, output: Path, role: str, parent_fd: int) -> None:
    _confined_sibling(path, output, role)
    _assert_parent_anchor(output, parent_fd)
    try:
        metadata = os.stat(path.name, dir_fd=parent_fd, follow_symlinks=False)
    except FileNotFoundError:
        return
    if stat.S_ISLNK(metadata.st_mode):
        os.unlink(path.name, dir_fd=parent_fd)
    elif stat.S_ISDIR(metadata.st_mode):
        if not shutil.rmtree.avoids_symlink_attacks:
            raise RuntimeError("safe directory-fd removal is unavailable on this platform")
        shutil.rmtree(path.name, dir_fd=parent_fd)
    else:
        raise ValueError(f"refusing to recursively remove a non-directory: {path}")
    _assert_parent_anchor(output, parent_fd)


def _normalize_output_path(out_dir: str | os.PathLike[str]) -> Path:
    """Resolve parent aliases without following the final output component."""
    lexical = Path(os.path.abspath(os.fspath(out_dir)))
    if lexical.is_symlink():
        raise ValueError(f"refusing to replace a symlinked output path: {lexical}")
    return lexical.parent.resolve() / lexical.name


def _reject_protected_output(output: Path) -> None:
    protected_locations = (REPO.resolve(), Path.home().resolve(), Path.cwd().resolve())
    if any(output == location or output in location.parents for location in protected_locations):
        raise ValueError(f"refusing to materialize over a protected broad path: {output}")


def _validate_output_target(output: Path) -> None:
    if output == output.parent:
        raise ValueError("refusing to materialize the collection at a filesystem root")
    if output.is_symlink():
        raise ValueError(f"refusing to replace a symlinked output path: {output}")
    if output.exists() and not output.is_dir():
        raise ValueError(f"output path exists and is not a directory: {output}")


def _verify_emitter_owned_tree(output: Path) -> None:
    """Recognize a prior emitter tree while allowing retired prefab PNGs."""
    collection_path = output / "PropCollection.json"
    if collection_path.is_symlink() or not collection_path.is_file():
        raise ValueError(f"existing nonempty output is not emitter-owned: {output}")
    try:
        document = _record(
            json.loads(collection_path.read_text(encoding="utf-8")),
            "existing PropCollection.json",
        )
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as error:
        raise ValueError(f"existing nonempty output is not emitter-owned: {output}") from error

    if set(document) != {"collectionName", "tags", "version", "collection"}:
        raise ValueError(f"existing nonempty output is not emitter-owned: {output}")
    if (
        document["collectionName"] != COLLECTION_NAME
        or document["tags"] != []
        or document["version"] != "1"
        or not isinstance(document["collection"], list)
        or not document["collection"]
    ):
        raise ValueError(f"existing nonempty output is not emitter-owned: {output}")

    referenced_images: set[str] = set()
    ids: set[str] = set()
    required_entry_keys = {"id", "name", "tags", "imagePath", "direction", "color"}
    allowed_entry_keys = required_entry_keys | {"collisionGrid"}
    for index, value in enumerate(document["collection"]):
        entry = _record(value, f"existing collection[{index}]")
        if not required_entry_keys.issubset(entry) or not set(entry).issubset(allowed_entry_keys):
            raise ValueError(f"existing nonempty output is not emitter-owned: {output}")
        manifest_id = entry["id"]
        if not isinstance(manifest_id, str):
            raise ValueError(f"existing nonempty output is not emitter-owned: {output}")
        parts = manifest_id.split(":")
        if (
            len(parts) != 3
            or parts[0] != "mt"
            or not NAMESPACE.fullmatch(parts[1])
            or not PREFAB_NAME.fullmatch(parts[2])
        ):
            raise ValueError(f"existing nonempty output is not emitter-owned: {output}")
        expected_image = f"props/{parts[1]}/{parts[2]}.png"
        if entry["imagePath"] != expected_image:
            raise ValueError(f"existing nonempty output is not emitter-owned: {output}")
        if (
            not isinstance(entry["name"], str)
            or not entry["name"].strip()
            or not isinstance(entry["tags"], list)
            or len(entry["tags"]) != 1
            or not isinstance(entry["tags"][0], str)
            or not PRESENTATION_CATEGORY.fullmatch(entry["tags"][0])
            or entry["direction"] != "Down"
            or entry["color"] != "default"
        ):
            raise ValueError(f"existing nonempty output is not emitter-owned: {output}")
        if manifest_id in ids or expected_image in referenced_images:
            raise ValueError(f"existing nonempty output is not emitter-owned: {output}")
        ids.add(manifest_id)
        referenced_images.add(expected_image)

    actual_images: set[str] = set()
    for path in output.rglob("*"):
        relative = path.relative_to(output)
        relative_text = relative.as_posix()
        if path.is_symlink():
            raise ValueError(f"existing emitter output contains a symlink: {relative_text}")
        if path.is_dir():
            parts = relative.parts
            if not (
                parts == ("props",)
                or (len(parts) == 2 and parts[0] == "props" and NAMESPACE.fullmatch(parts[1]))
            ):
                raise ValueError(f"existing emitter output has an unexpected path: {relative_text}")
            continue
        if not path.is_file():
            raise ValueError(f"existing emitter output has a special file: {relative_text}")
        if relative_text == "PropCollection.json":
            continue
        parts = relative.parts
        if (
            len(parts) != 3
            or parts[0] != "props"
            or not NAMESPACE.fullmatch(parts[1])
            or Path(parts[2]).suffix != ".png"
            or not PREFAB_NAME.fullmatch(Path(parts[2]).stem)
        ):
            raise ValueError(f"existing emitter output has an unexpected file: {relative_text}")
        actual_images.add(relative_text)

    missing = sorted(referenced_images - actual_images)
    if missing:
        raise ValueError(f"existing emitter output is missing collection images: {missing}")


def _verify_emitter_owned_or_empty(output: Path) -> None:
    if next(output.iterdir(), None) is not None:
        _verify_emitter_owned_tree(output)


def _directory_identity(path: Path) -> tuple[int, int, int, int, int]:
    metadata = path.stat(follow_symlinks=False)
    return (
        metadata.st_dev,
        metadata.st_ino,
        stat.S_IMODE(metadata.st_mode),
        metadata.st_mtime_ns,
        metadata.st_ctime_ns,
    )


def _same_tree_after_rename(
    before: tuple[int, int, int, int, int],
    after: tuple[int, int, int, int, int],
) -> bool:
    # A directory rename changes ctime, but not its inode, mode, or contents
    # (whose directory-entry changes are represented by mtime).
    return before[:4] == after[:4]


def _replacement_target_identity(
    output: Path,
    parent_fd: int,
) -> tuple[int, int, int, int, int] | None:
    _assert_parent_anchor(output, parent_fd)
    _validate_output_target(output)
    if not output.exists():
        return None
    before = _directory_identity(output)
    if next(output.iterdir(), None) is not None:
        _verify_emitter_owned_tree(output)
    after = _directory_identity(output)
    if before[:2] != after[:2]:
        raise RuntimeError(f"output changed while its ownership was being verified: {output}")
    _assert_parent_anchor(output, parent_fd)
    return after


@contextmanager
def _output_lock(output: Path) -> Iterator[int]:
    """Serialize recovery and replacement; flock is released after a crash."""
    flags = os.O_RDONLY
    if hasattr(os, "O_DIRECTORY"):
        flags |= os.O_DIRECTORY
    descriptor = os.open(output.parent, flags)
    try:
        lock_stat = os.fstat(descriptor)
        if not stat.S_ISDIR(lock_stat.st_mode):
            raise ValueError(f"materialization parent is not a directory: {output.parent}")
        fcntl.flock(descriptor, fcntl.LOCK_EX)
        yield descriptor
    finally:
        os.close(descriptor)


def _replace_in_parent(source: Path, destination: Path, output: Path, parent_fd: int) -> None:
    if source.parent != output.parent or destination.parent != output.parent:
        raise RuntimeError("refusing a materialization rename outside the output parent")
    _assert_parent_anchor(output, parent_fd)
    os.replace(
        source.name,
        destination.name,
        src_dir_fd=parent_fd,
        dst_dir_fd=parent_fd,
    )


def _recover_interrupted_swap(
    manifest: dict[str, Any],
    document: dict[str, Any],
    output: Path,
    staging: Path,
    backup: Path,
    parent_fd: int,
) -> None:
    """Resolve the two process-interruption states between sibling renames."""
    _assert_parent_anchor(output, parent_fd)
    if backup.is_symlink() or (backup.exists() and not backup.is_dir()):
        raise ValueError(f"invalid interrupted-swap backup: {backup}")
    if staging.is_symlink() or (staging.exists() and not staging.is_dir()):
        raise ValueError(f"invalid interrupted-swap staging tree: {staging}")

    if backup.exists():
        if output.exists():
            try:
                verify_materialized_collection(manifest, document, output)
            except (OSError, ValueError) as error:
                raise ValueError(
                    "ambiguous interrupted swap output is not the current verified "
                    "manifest projection; preserving output and backup"
                ) from error
            if staging.exists():
                raise ValueError(
                    "ambiguous interrupted swap has output, backup, and staging; "
                    "preserving all recovery trees"
                )
            _verify_emitter_owned_or_empty(backup)
            # The current verified stage reached the target; only old-tree
            # retirement was interrupted.
            _remove_sibling_tree(backup, output, "previous", parent_fd)
        else:
            # The old tree moved aside, but the verified stage did not install.
            _verify_emitter_owned_or_empty(backup)
            _replace_in_parent(backup, output, output, parent_fd)
    if staging.exists():
        if output.exists() and next(output.iterdir(), None) is not None:
            _verify_emitter_owned_tree(output)
        # Either the transaction never started or the restored old tree won.
        _remove_sibling_tree(staging, output, "staging", parent_fd)
    _assert_parent_anchor(output, parent_fd)


def materialize_entity_collection(
    manifest: dict[str, Any],
    document: dict[str, Any],
    out_dir: str | os.PathLike[str],
    source_root: str | os.PathLike[str] = REPO,
) -> None:
    """Build, verify, and recoverably replace one exact output tree."""
    output = _normalize_output_path(out_dir)
    parent = output.parent
    _reject_protected_output(output)
    _validate_output_target(output)
    parent.mkdir(parents=True, exist_ok=True)
    staging = _materialization_sibling(output, "staging")
    backup = _materialization_sibling(output, "previous")

    with _output_lock(output) as parent_fd:
        _assert_parent_anchor(output, parent_fd)
        _validate_output_target(output)
        _recover_interrupted_swap(
            manifest,
            document,
            output,
            staging,
            backup,
            parent_fd,
        )
        initial_target = _replacement_target_identity(output, parent_fd)
        target_mode = initial_target[2] if initial_target is not None else 0o755
        staging.mkdir(mode=0o700)
        cleanup_staging = True
        preserve_backup = False

        try:
            emit_prop_images(manifest, staging, source_root=source_root)
            (staging / "PropCollection.json").write_bytes(_collection_bytes(document))
            _assert_parent_anchor(output, parent_fd)
            verify_materialized_collection(manifest, document, staging)
            _assert_parent_anchor(output, parent_fd)
            staging.chmod(target_mode)

            current_target = _replacement_target_identity(output, parent_fd)
            if current_target != initial_target:
                raise RuntimeError(f"output changed while the replacement was staged: {output}")
            if backup.exists() or backup.is_symlink():
                raise RuntimeError(f"backup appeared before replacement: {backup}")

            if initial_target is None:
                _replace_in_parent(staging, output, output, parent_fd)
                cleanup_staging = False
                return

            _replace_in_parent(output, backup, output, parent_fd)
            preserve_backup = True
            if not _same_tree_after_rename(
                initial_target,
                _directory_identity(backup),
            ):
                _replace_in_parent(backup, output, output, parent_fd)
                preserve_backup = False
                raise RuntimeError(f"output changed immediately before replacement: {output}")
            try:
                _replace_in_parent(staging, output, output, parent_fd)
                cleanup_staging = False
            except BaseException:
                try:
                    if not _same_tree_after_rename(
                        initial_target,
                        _directory_identity(backup),
                    ):
                        cleanup_staging = False
                        raise RuntimeError(f"backup changed before rollback: {backup}")
                    _replace_in_parent(backup, output, output, parent_fd)
                    preserve_backup = False
                except BaseException as rollback_error:
                    cleanup_staging = False
                    raise RuntimeError(
                        "failed to install the verified collection and failed to restore "
                        f"the previous tree; recovery trees remain at {backup} and {staging}"
                    ) from rollback_error
                raise

            if not _same_tree_after_rename(
                initial_target,
                _directory_identity(backup),
            ):
                raise RuntimeError(f"backup changed before retirement; preserving it at {backup}")
            _verify_emitter_owned_or_empty(backup)
            _remove_sibling_tree(backup, output, "previous", parent_fd)
            preserve_backup = False
        finally:
            if cleanup_staging:
                _remove_sibling_tree(staging, output, "staging", parent_fd)
            # A backup is retained only when rollback itself failed. It is the
            # previous canonical tree and must never be discarded as cleanup.
            if preserve_backup:
                _confined_sibling(backup, output, "previous")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out_dir", nargs="?", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--game", help="also the props of games/GAME")
    parser.add_argument("--setting", help="also the props of the game's setting, in games/SETTING")
    parser.add_argument("--themes", default="", help="also the props of these packs, with commas")
    args = parser.parse_args(sys.argv[1:])
    if args.setting and not args.game:
        parser.error("--setting needs --game")
    out_dir = args.out_dir
    manifest = load_manifest()
    for theme in sorted(set(filter(None, args.themes.split(",")))):
        manifest = with_game(manifest, theme, "themes")
    for folder in filter(None, (args.setting, args.game)):
        props = REPO / "games" / folder / "props"
        # One that brings only ground has no list of props, and a game with a setting may bring none.
        has_ground_only = (props / "grounds.json").is_file()
        leans_on_setting = args.setting and folder == args.game and props.parent.is_dir()
        if (has_ground_only or leans_on_setting) and not (props / "sheets.json").is_file():
            continue
        manifest = with_game(manifest, folder)
    for folder in filter(None, (args.setting, args.game)):
        manifest = with_finished(manifest, REPO / "games" / folder / "props")
    document = build_collection(manifest)
    materialize_entity_collection(manifest, document, out_dir)

    domains = sorted({entry["tags"][0] for entry in document["collection"]})
    atlases = {item["sourceAtlas"]["packName"] for item in manifest["items"]}
    print(
        f"prop collection: {len(document['collection'])} props across "
        f"{len(atlases)} packs -> {out_dir}"
    )
    print(f"  domains ({len(domains)}): {', '.join(domains)}")


if __name__ == "__main__":
    main()
