#!/usr/bin/env python3
"""Compatibility entrypoint for the avatar-media-owned catalog generator."""

from pathlib import Path
import runpy


TARGET = Path(__file__).resolve().parents[2] / "avatar-media" / "tools" / "build-catalog.py"

if __name__ == "__main__":
    runpy.run_path(str(TARGET), run_name="__main__")
