/**
 * Roulette: chips on numbers or groups of them, and a ball that lands on one number.
 * The rounds, the bank and the bets are in bank-game.ts, what each bet pays in rp-roulette.ts.
 */
import { randomInt } from "node:crypto";
import {
  colorOf,
  isOff,
  pocketName,
  rouletteRisk,
  settle,
  spotName,
  SPOTS,
  wheelOf,
  zerosOf,
  type RouletteView,
} from "../chat/rp-roulette.ts";
import { bankGame } from "./bank-game.ts";

export const roulette = bankGame<RouletteView>(
  {
    id: "roulette",
    title: "Roulette",
    spots: SPOTS,
    mostBet: 10,
    leastRisk: 1,
    isOff: ({ rules }, spot) => isOff(rules, spot),
    on: (spot) => `on ${spotName(spot)}`,
    fall: ({ rules }) => {
      const wheel = wheelOf(zerosOf(rules));
      return [wheel[randomInt(wheel.length)]!];
    },
    said: ([pocket]) => `The ball lands on ${pocketName(pocket!)}, ${colorOf(pocket!)}.`,
    settle: (bets, [pocket]) => settle(bets, pocket!),
    risk: rouletteRisk,
  },
  "roulette",
);
