/**
 * When did the NPC supervisor last read the roster?
 *
 * In-process by design: one api container serves both the supervisor's
 * 5-second roster poll and the staff readiness page, so the process that
 * answers "is the supervisor alive?" is the same one the supervisor proves
 * itself to. Surviving a restart would claim knowledge the process does not
 * have — a fresh api that has never seen a poll reports exactly that, and
 * after the grace window that absence IS the outage signal, not a gap in it.
 */
export interface NpcSupervisorLivenessStatus {
  lastRosterPollAt: Date | null;
  /** When observation began: the api process start, absent an earlier poll. */
  sinceAt: Date;
}

export interface NpcSupervisorLiveness {
  recordRosterPoll(at?: Date): void;
  status(): NpcSupervisorLivenessStatus;
}

export function createNpcSupervisorLiveness(sinceAt = new Date()): NpcSupervisorLiveness {
  let lastRosterPollAt: Date | null = null;
  return {
    recordRosterPoll(at = new Date()) {
      lastRosterPollAt = at;
    },
    status() {
      return { lastRosterPollAt, sinceAt };
    },
  };
}

/** The one shared instance both route modules see. */
export const npcSupervisorLiveness = createNpcSupervisorLiveness();
