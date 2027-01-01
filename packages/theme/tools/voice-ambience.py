#!/usr/bin/env python3
"""Prepare the voice scene's ambience from the original recordings.

    python3 packages/theme/tools/voice-ambience.py --wind /path/to/wind-original.wav

Needs FFmpeg and the installed workspace formatter. The original wind recording
is kept separately; the fire source is the engine's existing CC0 recording.
"""
from __future__ import annotations

import argparse
from array import array
import json
from math import cos, log10, pi, sin, sqrt
from pathlib import Path
import subprocess
import tempfile
import wave

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "packages/theme/manytowns/voice-demo"
RATE = 48000


def read_audio(path: Path, channels: int) -> array:
    result = subprocess.run([
        "ffmpeg", "-v", "error", "-i", str(path), "-ac", str(channels),
        "-ar", str(RATE), "-f", "f32le", "-",
    ], capture_output=True, check=True)
    data = array("f")
    data.frombytes(result.stdout)
    return data


def loop_audio(data: array, channels: int, start: float, end: float, overlap: float) -> array:
    clip = data[round(start * RATE) * channels:round(end * RATE) * channels]
    frames = len(clip) // channels
    cross = round(overlap * RATE)
    if frames <= cross * 2:
        raise ValueError("Recording is too short for its loop bounds")
    # Tail-to-head crossfade: the loop seam itself remains adjacent source samples.
    joined = array("f")
    for frame in range(cross):
        phase = frame / (cross - 1) * pi / 2
        tail, head = cos(phase), sin(phase)
        for channel in range(channels):
            joined.append(clip[(frames - cross + frame) * channels + channel] * tail
                          + clip[frame * channels + channel] * head)
    joined.extend(clip[cross * channels:(frames - cross) * channels])
    return joined


def export(data: array, channels: int, name: str, peak_db: float, scratch: Path) -> dict:
    peak = max(abs(value) for value in data)
    if peak == 0:
        raise ValueError("Ambience is silent")
    scale = 10 ** (peak_db / 20) / peak
    pcm = array("h", (round(max(-1, min(1, value * scale)) * 32767) for value in data))
    wav = scratch / f"{name}.wav"
    with wave.open(str(wav), "wb") as stream:
        stream.setnchannels(channels)
        stream.setsampwidth(2)
        stream.setframerate(RATE)
        stream.writeframes(pcm.tobytes())
    subprocess.run([
        "ffmpeg", "-v", "error", "-y", "-i", str(wav), "-codec:a", "libmp3lame",
        "-q:a", "2", "-map_metadata", "-1", str(OUT / f"{name}.mp3"),
    ], check=True)
    rms = sqrt(sum((sample / 32768) ** 2 for sample in pcm) / len(pcm))
    return {"duration": len(data) / channels / RATE, "channels": channels,
            "peakDbfs": peak_db, "rmsDbfs": round(20 * log10(rms), 2),
            "gainAppliedDb": round(20 * log10(scale), 2)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wind", type=Path, required=True)
    parser.add_argument("--review-wavs", type=Path)
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="voice-ambience-") as temporary:
        scratch = args.review_wavs or Path(temporary)
        scratch.mkdir(parents=True, exist_ok=True)
        fire = loop_audio(read_audio(ROOT / "rpgjs/assets/sounds/fire.mp3", 1), 1, .3, 20.3, .5)
        wind = loop_audio(read_audio(args.wind, 2), 2, 1, 25, 1)
        fire_info = export(fire, 1, "fire-v1", -1, scratch)
        wind_info = export(wind, 2, "wind-v1", -6, scratch)
    metadata = {
        "version": 1,
        "clips": [
            {"id": "fire", "file": "fire-v1.mp3", "volume": .08,
             "loopStart": 0, "loopEnd": fire_info["duration"], **fire_info,
             "source": "rpgjs/assets/sounds/fire.mp3",
             "url": "https://freesound.org/s/263864/", "artist": "ceich93",
             "license": "CC0-1.0",
             "changes": "Trimmed to a steady section, joined with a half-second circular crossfade, and reduced to -1 dBFS peak."},
            {"id": "wind", "file": "wind-v1.mp3", "volume": .08,
             "loopStart": 0, "loopEnd": wind_info["duration"], **wind_info,
             "source": "Original ambience generated for Manytowns with OpenAI Sound",
             "license": "CC0-1.0",
             "rights": "Dedicated to CC0 as far as rights in this original generated recording are held.",
             "changes": "Trimmed to a steady section, joined with a one-second circular crossfade, and levelled to -6 dBFS peak."},
        ],
    }
    (OUT / "ambience.json").write_text(json.dumps(metadata, indent=2) + "\n")
    subprocess.run([str(ROOT / "node_modules/.bin/prettier"), "--write",
                    str(OUT / "ambience.json")], check=True)
    print("Exported fire-v1.mp3 and wind-v1.mp3 with matching loop metadata.")


if __name__ == "__main__":
    main()
