"""The spots to look at in each room: the engine's rooms and every game's."""

import json
from pathlib import Path

PKG = Path(__file__).resolve().parents[1]
GAMES = PKG.parents[1] / "games"


def review_pois() -> dict[str, list[dict[str, object]]]:
    lists = [PKG / "tools/review-pois.json", *sorted(GAMES.glob("*/maps/tools/review-pois.json"))]
    return {room: spots for path in lists for room, spots in json.loads(path.read_text()).items()}
