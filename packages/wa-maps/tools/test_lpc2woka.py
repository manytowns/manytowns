#!/usr/bin/env python3
"""Compatibility test entrypoint for the avatar-media-owned compositor suite."""

from pathlib import Path
import runpy


TARGET = Path(__file__).resolve().parents[2] / "avatar-media" / "tools" / "test_lpc2woka.py"

if __name__ == "__main__":
    runpy.run_path(str(TARGET), run_name="__main__")
