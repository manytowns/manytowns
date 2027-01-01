import type { Session } from "./game.ts";
import type { Soundscape } from "../../../../rpgjs/src/shared/soundscape.ts";
import type {
  PlanSound,
  SoundBinding,
  SoundRecording,
} from "@manytowns/wa-maps/src/plan/sounds.ts";

export type {
  PlanSound,
  SoundBinding,
  SoundMode,
  SoundRecording,
} from "@manytowns/wa-maps/src/plan/sounds.ts";

export type {
  Soundscape,
  SoundscapeLoop,
  SoundscapeCue,
  SoundscapeEvent,
} from "../../../../rpgjs/src/shared/soundscape.ts";

export interface SoundscapeRules {
  soundscape?: {
    /** Reviewed public recordings offered to staff. Maps keep their stable IDs, never URLs. */
    recordings?: readonly SoundRecording[];
    /** Read-only event answers. Do not renew the saved occurrence's remaining window.
     * Native forRoom events take priority when both supply fresh occurrences. */
    bindings?: readonly (SoundBinding & {
      forRoom(session: Session): Promise<{ key: string; remainingMs: number } | null>;
    })[];
    /** Read-only room audio for this session. Missing/null keeps the existing room sounds. */
    forRoom?(session: Session): Promise<Soundscape | null>;
    /** Filter or revise a published source for authoritative audience, weather and story rules.
     * A null answer keeps it silent. This must only read state, never advance the game. */
    sourceForSession?(session: Session, source: PlanSound): Promise<PlanSound | null>;
  };
}
