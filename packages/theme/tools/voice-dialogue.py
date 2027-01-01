#!/usr/bin/env python3
"""Prepare the recorded voice example with the selected volunteer voices.

    python3 packages/theme/tools/voice-dialogue.py
    python3 packages/theme/tools/voice-dialogue.py --source-dir /path/to/original-wavs
    python3 packages/theme/tools/voice-dialogue.py --speaker volunteer-left --speaker volunteer-right

Needs FFmpeg. The bundled original MP3s are the fallback sources. Original final
WAVs named hall-final.wav, reader-final.wav and friend-final.wav avoid another
lossy decode when available. The volunteer source MP3s retain the selected takes,
trimmed and levelled without pitch or speed processing. Earlier rejected takes
remain in the source history. Only quiet spans in the existing lines are removed.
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
DURATION = 14.8
CLIPS = [
    {"id": "hall", "file": "hall-v4.mp3"},
    {"id": "reader", "file": "reader-v4.mp3"},
    {"id": "friend", "file": "friend-v4.mp3"},
    {"id": "volunteer-left", "file": "volunteer-left-v1.mp3", "enabled": True},
    {"id": "volunteer-right", "file": "volunteer-right-v3.mp3", "enabled": True},
]
SOURCES = {"hall": "hall", "reader": "reader", "friend": "friend",
           "volunteer-left": "volunteer-left-v1-source",
           "volunteer-right": "volunteer-right-v3-source"}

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
    {"speaker": "friend", "who": "Friend", "at": 4.33,
     "parts": [[5.00, 6.72]], "text": "That's the mill's mark."},
    {"speaker": "reader", "who": "Reader", "at": 7.12,
     "parts": [[9.40, 12.64]], "text": "I found it under the flour sacks."},
    {"speaker": "hall", "who": "In the hall", "at": 7.21,
     "parts": [[14.00, 15.84], [16.21, 17.42]],
     "text": "All right, one at a time. Who can help tomorrow?"},
    {"speaker": "volunteer-left", "who": "Left volunteer", "at": 10.55,
     "parts": [[0, 1.50]], "text": "I can help tomorrow."},
    {"speaker": "friend", "who": "Friend", "at": 11.44,
     "parts": [[13.30, 15.84]],
     "text": "Then somebody has been back since we left."},
    {"speaker": "volunteer-right", "who": "Right volunteer", "at": 12.30,
     "parts": [[0, 2.10]], "text": "I'll bring my tools."},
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
parser.add_argument("--speaker", action="append", choices=list(SOURCES),
                    help="Export only this speaker; repeat to choose several. Timing metadata is always updated.")
args = parser.parse_args()
OUT.mkdir(parents=True, exist_ok=True)
if args.wav_dir:
    args.wav_dir.mkdir(parents=True, exist_ok=True)

with tempfile.TemporaryDirectory(prefix="voice-dialogue-") as temporary:
    for speaker in args.speaker or [clip["id"] for clip in CLIPS if clip.get("enabled", True)]:
        stem = SOURCES[speaker]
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
        filename = next(clip["file"] for clip in CLIPS if clip["id"] == speaker)
        wav = (args.wav_dir or Path(temporary)) / Path(filename).with_suffix(".wav")
        with wave.open(str(wav), "wb") as stream:
            stream.setnchannels(1)
            stream.setsampwidth(2)
            stream.setframerate(RATE)
            stream.writeframes(output.tobytes())
        subprocess.run([
            "ffmpeg", "-v", "error", "-y", "-i", str(wav), "-codec:a", "libmp3lame",
            "-q:a", "2", "-map_metadata", "-1", str(OUT / filename),
        ], check=True)

metadata = {
    "version": 6,
    "duration": DURATION,
    "sampleRate": RATE,
    "clips": CLIPS,
    "lines": [{"speaker": turn["speaker"], "who": turn["who"], "start": turn["at"],
               "end": round(turn["at"] + sum(end - start for start, end in turn["parts"]), 2),
               "text": turn["text"]} for turn in TURNS],
    "edits": {
        "summary": "The selected volunteer voices reply in turn after the hall question. The right reply uses the user-selected audition 04; the left reply continues the user-selected audition 01 voice. Courtyard pauses are spread across the longer loop; existing dialogue words and voices are unchanged.",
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
    }, {
        "speaker": "volunteer-right", "file": "volunteer-right-v3-source.mp3",
        "source": "Original speech generated for Manytowns with OpenAI Sound; user-selected audition 04",
        "script": "I'll bring my tools.", "sourceRange": [1.90, 4.0],
        "selectedAudition": 4, "replaces": "volunteer-right-v2-source.mp3",
        "gainAppliedDb": 5.611,
        "license": "CC0-1.0",
        "rights": "Dedicated to CC0 as far as rights in this original generated recording are held.",
        "changes": "Removed 1.9 seconds of leading padding from the selected four-second audition. Kept the complete remaining recording, downmixed to mono and levelled to -6 dBFS peak with linear gain only. No pitch or speed processing.",
        "review": {
            "status": "selected-by-user",
            "reason": "User selected audition 04 for the right speaker and this line.",
            "automatedWordCheck": {"models": ["Whisper base", "Whisper tiny"],
                "recognized": "I'll bring my shoes.", "matchesRequested": False,
                "note": "Retained the exact user-selected recording despite automatic transcription disagreement."},
        },
    }, {
        "speaker": "volunteer-left", "file": "volunteer-left-v1-source.mp3",
        "source": "Original speech generated for Manytowns with OpenAI Sound by continuing user-selected audition 01",
        "script": "I can help tomorrow.", "sourceRange": [2.20, 3.70],
        "referenceAudition": 1, "gainAppliedDb": 4.647,
        "license": "CC0-1.0",
        "rights": "Dedicated to CC0 as far as rights in this original generated recording are held.",
        "changes": "Trimmed quiet leading and trailing padding, downmixed to mono, faded for five milliseconds at the quiet edges and levelled to -6 dBFS peak with linear gain. No pitch or speed processing.",
        "review": {
            "status": "pending-listening-review", "voice": "selected-by-user",
            "automatedWordCheck": {"model": "Whisper base", "recognized": "I can help tomorrow.",
                "matchesRequested": True, "input": "trimmed source", "prompt": None},
        },
    }],
}
(OUT / "speech-timing.json").write_text(json.dumps(metadata, indent=2) + "\n")
subprocess.run([str(ROOT / "node_modules/.bin/prettier"), "--write",
                str(OUT / "speech-timing.json")], check=True)
print(f"Exported selected {DURATION:.1f}-second voice clips and matching caption timings.")
