/** Keep a townsfolk connection harmless while staff use its placed body. */
import type { Part } from "./npc-line.ts";

export function quietSource(part: Part, isReserved: () => boolean): Part {
  return {
    // Its position stays current, so it can resume where it stands without reconnecting.
    move: (at, facing) => part.move(at, facing),
    say: (text) => {
      if (!isReserved()) part.say(text);
    },
    tell: (name, data) => {
      if (!isReserved()) part.tell(name, data);
    },
    remember: (name, value) => {
      if (!isReserved()) part.remember(name, value);
    },
    leave: () => part.leave(),
  };
}
