/**
 * Crown and anchor: put chips on six symbols, and three dice with those symbols are thrown.
 * Each die that shows a symbol pays what lies on it, and what lies on the others is lost.
 * The rounds, the bank and the bets are in bank-game.ts.
 */
import { randomInt } from "node:crypto";
import {
  anchorRisk,
  DICE,
  SYMBOLS,
  symbolName,
  type AnchorView,
} from "../chat/rp-crown-and-anchor.ts";
import { bankGame, type BankState } from "./bank-game.ts";

export const MOST_BET = 10;
export type AnchorState = BankState;

export const crownAndAnchor = bankGame<AnchorView>(
  {
    id: "crown-and-anchor",
    title: "Crown and anchor",
    spots: SYMBOLS.length,
    mostBet: MOST_BET,
    leastRisk: DICE,
    on: (spot) => `on the ${symbolName(spot)}`,
    fall: () => Array.from({ length: DICE }, () => randomInt(SYMBOLS.length)),
    said: (dice) => `The dice show ${dice.map(symbolName).join(", ")}.`,
    settle: (bets, dice) =>
      bets.reduce((sum, chips, spot) => {
        const hits = dice.filter((die) => die === spot).length;
        return sum + (hits > 0 ? chips * hits : -chips);
      }, 0),
    risk: anchorRisk,
    die: { sides: SYMBOLS.length, name: symbolName },
  },
  "crown-and-anchor",
);
