/** One map choice at a time, belonging to the frame that asked for it. */
import type { Point } from "../world/room.ts";

export type ChoiceScope = "reach" | "room";

export function spotChoices<Owner>(picker: {
  choose(look: string, within: ChoiceScope): Promise<Point | null>;
  cancel(): void;
}) {
  interface Choice {
    owner: Owner;
    handle: unknown;
    resolve(at: Point | null): void;
    reject(error: unknown): void;
  }
  let active: Choice | undefined;

  function finish(one: Choice, at: Point | null): void {
    if (active !== one) return;
    active = undefined;
    one.resolve(at);
  }

  function clear(): void {
    const one = active;
    if (!one) return;
    active = undefined;
    picker.cancel();
    one.resolve(null);
  }

  return {
    choose(
      owner: Owner,
      handle: unknown,
      look: string,
      within: ChoiceScope,
    ): Promise<Point | null> {
      clear();
      const { promise, resolve, reject } = Promise.withResolvers<Point | null>();
      const one: Choice = { owner, handle, resolve, reject };
      active = one;
      try {
        picker.choose(look, within).then(
          (at) => finish(one, at),
          (error) => {
            if (active !== one) return;
            active = undefined;
            one.reject(error);
          },
        );
      } catch (error) {
        active = undefined;
        one.reject(error);
      }
      return promise;
    },
    /** A late cancellation cannot touch a newer request, even from the same frame. */
    cancel(owner: Owner, handle: unknown): boolean {
      if (active?.owner !== owner || active.handle !== handle) return false;
      clear();
      return true;
    },
    drop(owner: Owner): void {
      if (active?.owner === owner) clear();
    },
    clear,
  };
}
