#!/usr/bin/env python3
"""Prepare the recorded voice example and retain rejected source takes for review.

    python3 packages/theme/tools/voice-dialogue.py
    python3 packages/theme/tools/voice-dialogue.py --source-dir /path/to/original-wavs
    python3 packages/theme/tools/voice-dialogue.py --speaker volunteer-right

Needs FFmpeg. The bundled original MP3s are the fallback sources. Original final
WAVs named hall-final.wav, reader-final.wav and friend-final.wav avoid another
lossy decode when available. volunteer-right-v2-source.mp3 is a trimmed, levelled
copy of an original Sound recording. Only quiet spans in the existing lines are removed.
The volunteer clip remains disabled in the demo, including after a selected export.
"""
from __future__ import annotations

import argparse
from array import array
import json
from pathlib import Path
import subprocess
import tempfile
import wave

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "packages/theme/manytowns/voice-demo"
RATE = 48000
DURATION = 13.0
CLIPS = [
    {"id": "hall", "file": "hall-v3.mp3"},
    {"id": "reader", "file": "reader-v3.mp3"},
    {"id": "friend", "file": "friend-v3.mp3"},
    {"id": "volunteer-right", "file": "volunteer-right-v2.mp3", "enabled": False},
]

# Each turn has one or more source ranges, joined only in measured quiet gaps.
# The two conversations keep independent turns on one common loop clock.
TURNS = [
    {"speaker": "hall", "who": "In the hall", "at": 0.25,
     "parts": [[1.08, 3.25]],
     "text": "The bridge needs repairs before the next market."},
    {"speaker": "reader", "who": "Reader", "at": 0.25,
     "parts": [[1.20, 4.20]], "text": "Look at the seal on this letter."},
    {"speaker": "hall", "who": "In the hall", "at": 2.77,
     "parts": [[7.00, 8.40], [8.82, 9.74], [10.10, 10.52], [10.86, 12.18]],
     "text": "We have the timber. What we need are a few willing hands."},
    {"speaker": "friend", "who": "Friend", "at": 3.45,
     "parts": [[5.00, 6.72]], "text": "That's the mill's mark."},
    {"speaker": "reader", "who": "Reader", "at": 5.22,
     "parts": [[9.40, 12.64]], "text": "I found it under the flour sacks."},
    {"speaker": "hall", "who": "In the hall", "at": 7.21,
     "parts": [[14.00, 15.84], [16.21, 17.42]],
     "text": "All right, one at a time. Who can help tomorrow?"},
    {"speaker": "friend", "who": "Friend", "at": 8.54,
     "parts": [[13.30, 15.84]],
     "text": "Then somebody has been back since we left."},
    {"speaker": "volunteer-right", "who": "Right volunteer", "at": 10.30,
     "parts": [[0, 2.65]], "text": "I'll bring my tools."},
]


def read_pcm(path: Path) -> array:
    raw = subprocess.run([
        "ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(RATE),
        "-f", "s16le", "-",
    ], capture_output=True, check=True).stdout
    samples = array("h")
    samples.frombytes(raw)
    return samples


def extract(samples: array, start: float, end: float) -> array:
    part = samples[round(start * RATE):round(end * RATE)]
    # Five milliseconds at each cut keeps the quiet edits free of hard edges.
    fade = min(round(.005 * RATE), len(part) // 2)
    for i in range(fade):
        gain = i / fade
        part[i] = round(part[i] * gain)
        part[-1 - i] = round(part[-1 - i] * gain)
    return part


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--source-dir", type=Path, default=OUT)
parser.add_argument("--wav-dir", type=Path, help="Keep edited WAVs for local review")
parser.add_argument("--speaker", action="append", choices=["hall", "reader", "friend", "volunteer-right"],
                    help="Export only this speaker; repeat to choose several. Timing metadata is always updated.")
args = parser.parse_args()
OUT.mkdir(parents=True, exist_ok=True)
if args.wav_dir:
    args.wav_dir.mkdir(parents=True, exist_ok=True)

with tempfile.TemporaryDirectory(prefix="voice-dialogue-") as temporary:
    for speaker in args.speaker or [clip["id"] for clip in CLIPS if clip.get("enabled", True)]:
        stem = "volunteer-right-v2-source" if speaker == "volunteer-right" else speaker
        candidates = [args.source_dir / f"{stem}-final.wav",
                      args.source_dir / f"{stem}.wav",
                      args.source_dir / f"{stem}.mp3",
                      OUT / f"{stem}.mp3"]
        source = next((path for path in candidates if path.is_file()), None)
        if source is None:
            raise FileNotFoundError(f"No original recording for {speaker} in {args.source_dir}")
        original = read_pcm(source)
        output = array("h", [0]) * round(DURATION * RATE)
        for turn in [turn for turn in TURNS if turn["speaker"] == speaker]:
            phrase = array("h")
            for start, end in turn["parts"]:
                phrase.extend(extract(original, start, end))
            offset = round(turn["at"] * RATE)
            if offset + len(phrase) > len(output):
                raise ValueError("A turn extends beyond the shared loop")
            output[offset:offset + len(phrase)] = phrase
        wav = (args.wav_dir or Path(temporary)) / f"{speaker}-{'v2' if speaker == 'volunteer-right' else 'v3'}.wav"
        with wave.open(str(wav), "wb") as stream:
            stream.setnchannels(1)
            stream.setsampwidth(2)
            stream.setframerate(RATE)
            stream.writeframes(output.tobytes())
        subprocess.run([
            "ffmpeg", "-v", "error", "-y", "-i", str(wav), "-codec:a", "libmp3lame",
            "-q:a", "2", "-map_metadata", "-1", str(OUT / f"{speaker}-{'v2' if speaker == 'volunteer-right' else 'v3'}.mp3"),
        ], check=True)

metadata = {
    "version": 5,
    "duration": DURATION,
    "sampleRate": RATE,
    "clips": CLIPS,
    "lines": [{"speaker": turn["speaker"], "who": turn["who"], "start": turn["at"],
               "end": round(turn["at"] + sum(end - start for start, end in turn["parts"]), 2),
               "text": turn["text"]} for turn in TURNS],
    "edits": {
        "summary": "Tightened the quiet spans between need, are and a in the original hall voice. Volunteer recordings are disabled after listening review found that their delivery did not match the requested voice; the original dialogue words and voices are unchanged.",
        "originalLoopDuration": 18.4,
        "sourceTurns": [{"speaker": turn["speaker"], "at": turn["at"], "parts": turn["parts"]} for turn in TURNS],
        "reviewedInternalCuts": [
            {"speaker": "hall", "from": 8.40, "to": 8.82},
            {"speaker": "hall", "from": 9.74, "to": 10.10},
            {"speaker": "hall", "from": 10.52, "to": 10.86},
            {"speaker": "hall", "from": 15.84, "to": 16.21},
        ],
        "fadeMilliseconds": 5,
    },
    "newRecordings": [{
        "speaker": "volunteer-right", "file": "volunteer-right.mp3",
        "source": "Original speech generated for Manytowns with OpenAI Sound",
        "script": "I'll bring my tools.", "sourceRange": [0.2, 2.08],
        "license": "CC0-1.0",
        "rights": "Dedicated to CC0 as far as rights in this original generated recording are held.",
        "changes": "First short reading trimmed with its breath and tail, faded at the edges and levelled to -6 dBFS peak before the loop export.",
        "review": {
            "status": "rejected",
            "reason": "Listener reported a harsh, robotic delivery that did not match the requested character voice.",
        },
    }, {
        "speaker": "volunteer-right", "file": "volunteer-right-v2-source.mp3",
        "source": "Original speech generated for Manytowns with OpenAI Sound",
        "script": "I'll bring my tools.", "sourceRange": [0.25, 2.90],
        "replaces": "volunteer-right.mp3",
        "direction": "A relaxed, friendly female reply with connected conversational phrasing.",
        "license": "CC0-1.0",
        "rights": "Dedicated to CC0 as far as rights in this original generated recording are held.",
        "changes": "First complete reading trimmed with its breath and tail, faded for five milliseconds at the quiet edges and levelled to -6 dBFS peak. No pitch or speed processing.",
        "review": {
            "status": "rejected",
            "reason": "Listener reported a masculine, sung delivery rather than the requested female spoken reply.",
        },
    }],
}
(OUT / "speech-timing.json").write_text(json.dumps(metadata, indent=2) + "\n")
subprocess.run([str(ROOT / "node_modules/.bin/prettier"), "--write",
                str(OUT / "speech-timing.json")], check=True)
print(f"Exported selected {DURATION:.1f}-second voice clips and matching caption timings.")
