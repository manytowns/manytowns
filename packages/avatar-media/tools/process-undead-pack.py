#!/usr/bin/env python3
"""Crop the licensed undead composites and emit an exact preprocessing manifest.

The manifest is the commit marker for the derived marker-body directory. Each
entry binds the raw file bytes, crop rectangle, processor bytes/version, output
bytes, slug/raw identity, and the exact notice files retained with ULPC. The
manifest is replaced atomically only after every required output succeeds.
"""

import hashlib
import io
import json
import os
import tempfile
from pathlib import Path

from PIL import Image


REPO = Path(__file__).resolve().parents[3]
SRC = REPO / "assets" / "undead lpc pack"
ULPC_ROOT = REPO / "assets" / "universal-lpc-generator"
DST = ULPC_ROOT / "undead"
MANIFEST_NAME = "manifest.json"
TOOL_VERSION = 1
ORIGIN_URL = "https://sorthen.itch.io/undead-lpc-pack"

# Raw filename -> marker-body slug (referenced by strain_appearance.markerBody).
MAP = {
    "zombie.png": "undead",
    "zombie ribs.png": "undead_ribs",
    "zombie Brain.png": "undead_brain",
    "zombie mouth.png": "undead_mouth",
    "zombie arm and eye.png": "undead_arm_eye",
    "zombie all.png": "undead_all",
    "undead.png": "skeleton",
    "Knight undead.png": "skeleton_knight",
    "popstar undead.png": "undead_popstar",
    "viking undead.png": "undead_viking",
}

# Universal ULPC row layout: walk animation is rows 8-11, 9 frames, 64px.
WALK = (0, 512, 576, 768)
NOTICE_PATHS = ("CREDITS.csv", "LICENSE")


def _digest(content: bytes) -> dict:
    return {"sha256": hashlib.sha256(content).hexdigest(), "byteLength": len(content)}


def _atomic_write(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as handle:
            temporary = handle.name
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        temporary = None
    finally:
        if temporary is not None:
            Path(temporary).unlink(missing_ok=True)


def build_manifest() -> dict:
    if not SRC.is_dir():
        raise FileNotFoundError(f"missing undead pack: {SRC}")
    tool_bytes = Path(__file__).resolve().read_bytes()
    notices = []
    for relative in NOTICE_PATHS:
        content = (ULPC_ROOT / relative).read_bytes()
        notices.append({"path": relative, **_digest(content)})

    entries = []
    outputs: list[tuple[Path, bytes]] = []
    for raw_name, slug in MAP.items():
        raw_path = SRC / raw_name
        raw_bytes = raw_path.read_bytes()
        with Image.open(io.BytesIO(raw_bytes)) as raw_image:
            converted = raw_image.convert("RGBA")
            if converted.width < WALK[2] or converted.height < WALK[3]:
                raise ValueError(f"raw marker sheet is too small for {raw_name}: {converted.size}")
            cropped = converted.crop(WALK)
        buffer = io.BytesIO()
        cropped.save(buffer, format="PNG")
        output_bytes = buffer.getvalue()
        output_name = f"{slug}.png"
        outputs.append((DST / output_name, output_bytes))
        entries.append(
            {
                "slug": slug,
                "raw": {"file": raw_name, **_digest(raw_bytes)},
                "crop": list(WALK),
                "output": {"file": output_name, **_digest(output_bytes)},
            }
        )

    manifest = {
        "schemaVersion": 1,
        "originUrl": ORIGIN_URL,
        "tool": {
            "file": Path(__file__).name,
            "version": TOOL_VERSION,
            **_digest(tool_bytes),
        },
        "noticeClosure": notices,
        "entries": entries,
    }
    DST.mkdir(parents=True, exist_ok=True)
    for path, content in outputs:
        _atomic_write(path, content)
    manifest_bytes = (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode()
    _atomic_write(DST / MANIFEST_NAME, manifest_bytes)
    return manifest


def main() -> None:
    manifest = build_manifest()
    print(f"wrote {len(manifest['entries'])} marker-body sheets + exact manifest -> {DST}")


if __name__ == "__main__":
    main()
