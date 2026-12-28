/** Walking, as the game's scripts count it: 180 pixels a second in the live game. */
export const SCRIPT_WALK = 9;
/** The same 180 pixels a second for RPG-JS, which moves people 40 times this far. */
export const WALK = 4.5;
/** Running, in times as fast as walking. Nobody is faster, whatever their browser says. */
export const RUN = 2.5;
const SLOWEST = 0.1;
/** RPG-JS lets nobody go faster than their body may, and that is set for walking. */
export const quicken = (body?: { maxLinearVelocity: number }) => {
  if (body) body.maxLinearVelocity = WALK * RUN * 50;
};

export const paceOf = (asked: unknown): number =>
  typeof asked === "number" && asked > 0 ? Math.min(Math.max(asked, SLOWEST), RUN) : 1;
