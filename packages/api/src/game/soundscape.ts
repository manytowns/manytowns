import type { Session } from "./game.ts";
import type { Soundscape } from "../../../../rpgjs/src/shared/soundscape.ts";

export type {
  Soundscape,
  SoundscapeLoop,
  SoundscapeCue,
  SoundscapeEvent,
} from "../../../../rpgjs/src/shared/soundscape.ts";

export interface SoundscapeRules {
  soundscape?: {
    /** Read-only room audio for this session. Missing/null keeps the existing room sounds. */
    forRoom(session: Session): Promise<Soundscape | null>;
  };
}
