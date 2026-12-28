/**
 * How many visitors may be made. Counted in memory: internet addresses are written down nowhere, and a
 * restart is rare enough.
 */
const HOUR_MS = 60 * 60_000;
/** Somebody banned as a visitor doesn't come back as a new one meanwhile. */
const REMEMBERED_MS = 24 * HOUR_MS;

interface Made {
  at: number;
  address: string | null;
  playerId?: string;
}

export function createVisitorLimits(
  { anHour = 100, anHourFromOneAddress = 10 }: { anHour?: number; anHourFromOneAddress?: number },
  now: () => number = Date.now,
) {
  let made: Made[] = [];

  function lately(address?: string): number {
    made = made.filter(({ at }) => now() - at < REMEMBERED_MS);
    return made.filter(
      (one) => now() - one.at < HOUR_MS && (address === undefined || one.address === address),
    ).length;
  }
  const isFull = (address: string | null): boolean =>
    lately() >= anHour || (address !== null && lately(address) >= anHourFromOneAddress);

  return {
    isFull,
    /** Counted before they are made, so that many at once don't all pass. Null when it is full. */
    take(address: string | null): { is(playerId: string): void; giveBack(): void } | null {
      if (isFull(address)) return null;
      const one: Made = { at: now(), address };
      made.push(one);
      return {
        is: (playerId) => void (one.playerId = playerId),
        giveBack: () => void (made = made.filter((other) => other !== one)),
      };
    },
    /** The visitors this address had in the last day. */
    from: (address: string | null): string[] =>
      address === null
        ? []
        : made.flatMap((one) => (one.address === address && one.playerId ? [one.playerId] : [])),
  };
}
