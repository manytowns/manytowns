/** The voice of whoever stands on a stage, for the crowd around it, as the live game does it. */
import {
  distanceToCrowd,
  isSpeaking,
  STAGE_CROWD_AREA,
  STAGE_LIVE_VARIABLE,
  STAGE_RULES_VARIABLE,
} from "../shared/stage.ts";
import {
  CLEAR_CUTOFF_HZ,
  computeFalloff,
  computePan,
  type MuffledMix,
  muffle,
} from "../shared/spatial-audio.ts";
import type { Box, Point } from "../world/room.ts";
import type { Hearing } from "./hearing.ts";

interface Room {
  areaCalled(name: string): Box | undefined;
  /** What the room remembers under this name. */
  remembered(name: string): unknown;
  hearing: Hearing;
}

export const stageVoice =
  (room: Room, { nearRadius, farRadius }: { nearRadius: number; farRadius: number }) =>
  (listener: Point, speaker: Point & { uuid: string }): MuffledMix | undefined => {
    const crowd = room.areaCalled(STAGE_CROWD_AREA);
    const [live, rules] = [STAGE_LIVE_VARIABLE, STAGE_RULES_VARIABLE].map(room.remembered);
    if (!crowd || !isSpeaking(live, rules, speaker.uuid, Date.now())) return undefined;
    const distance = distanceToCrowd(listener, crowd);
    const gain = computeFalloff(distance, nearRadius, farRadius);
    if (!gain) return undefined;
    const mix = { gain, pan: computePan(listener, speaker), cutoff: CLEAR_CUTOFF_HZ };
    // Past the edge of the crowd a shut door still counts.
    const middle = { x: crowd.x + crowd.width / 2, y: crowd.y + crowd.height / 2 };
    return distance ? muffle(mix, room.hearing.wayFrom(listener, middle)?.doors ?? []) : mix;
  };
