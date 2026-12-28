#!/usr/bin/env python3
"""Compatibility entrypoint for the avatar-media-owned LPC compositor."""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import runpy
import sys


TARGET = Path(__file__).resolve().parents[2] / "avatar-media" / "tools" / "lpc2woka.py"

if __name__ == "__main__":
    runpy.run_path(str(TARGET), run_name="__main__")
else:
    spec = spec_from_file_location(__name__, TARGET)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load avatar-media compositor from {TARGET}")
    module = module_from_spec(spec)
    sys.modules[__name__] = module
    spec.loader.exec_module(module)
    globals().update(module.__dict__)
