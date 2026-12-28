/** Join part 1. People who try the game without an account. */
import type { DeletionTx } from "./people.ts";

export interface VisitorRules {
  /**
   * Anybody can come in for a while without an account: they get a character of their own, and it is
   * deleted a day after they were last here. Beside the sign-in, or in place of it. The page they start
   * from is /try, and `try.css` in the game's look styles it. See "A site anybody can try" in docs/a-game.md. Default: people sign in.
   */
  visitors?: {
    /** A line or two on the page they start from. Default: only that no account is needed. */
    welcome?: string;
    /** What they pick before they come in, such as a people or a trade. Default: nothing. */
    pick?: {
      /** Such as "Who are you?" */
      question: string;
      /** The first is picked for them until they pick another. */
      choices: readonly VisitorChoice[];
    };
    /** Names to start with. They can type another. Default: "Visitor" with a number. */
    names?: readonly string[];
    /** How many new ones may come in. Whoever is here already always gets back in. */
    limits?: {
      /** In one hour, all together. Default: 100. */
      anHour?: number;
      /** In one hour from one internet address, which a household or a school shares. Default: 10. */
      anHourFromOneAddress?: number;
    };
    /** What the page says when one of these is reached. Default: to come back in an hour. */
    whenFull?: string;
    /**
     * Each of them has the town and the rooms behind its doors to themselves: copies of the same maps,
     * where nobody else can come. Default: they share the town with everybody.
     */
    haveTownAlone?: boolean;
    /**
     * A visitor was made, with a character but no look yet. Keep what they picked and give them what
     * they start with, in `tx`. Their look is made after it, to fit `characters.lookGuide`. A throw
     * keeps nothing of them, and they are asked to try again. When they are deleted,
     * `accountDeleted` is called.
     */
    made?(tx: DeletionTx, visitor: NewVisitor): Promise<void>;
  };
}

export interface VisitorChoice {
  id: string;
  name: string;
  /** A few words under the name. */
  about?: string;
  /**
   * A small picture beside it, by its name in the game's look, such as "try/millers.png". It is shown at
   * its own size, 64 pixels at most.
   */
  picture?: string;
}

export interface NewVisitor {
  playerId: string;
  characterId: string;
  /** The id of what they picked; null when there is nothing to pick. */
  choice: string | null;
  /** Where this room is for them: their own copy of it, when they have the town alone. */
  roomOf(roomPath: string): string;
}
