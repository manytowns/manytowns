/** What the out-of-character half of the chat panel is sent. */

export interface OocLine {
  id: number;
  name: string;
  body: string;
  at: string;
  isMine?: true;
  /** Write to, mute or report them by this. Absent on the reader's own lines. */
  to?: string;
  /** Taken down by staff. Only its writer and staff are sent it. */
  isRemoved?: true;
  /** For staff: whoever wrote it can't write now. */
  isSilenced?: true;
}

export interface OocThread {
  to: string;
  name: string;
  /** What the reader is called in it, when that isn't their name now. */
  as?: string;
  lines: { id: string; isMine: boolean; body: string; at: string }[];
}

/** Who a line is for: whoever is in this room, in this town, or anywhere. */
export type OocReach = "room" | "town" | "all";

export interface OocNow {
  /** Send it back to hear only about changes. */
  rev: string;
  /** Which town and room this is the talk of. */
  town: string;
  room: string;
  name: string;
  isStaff: boolean;
  /** Without an account: they go a day after they were last here, and what they wrote goes with them. */
  isVisitor: boolean;
  /** What was written in this town. */
  lines: OocLine[];
  /** What was written in this room only. */
  inRoom: OocLine[];
  /** The chat across all towns. Null when staff turned it off; staff themselves still see that. */
  allTowns: { isOpen: boolean; lines: OocLine[] } | null;
  threads: OocThread[];
  announcement: { id: number; body: string; at: string } | null;
  /** Names they muted. */
  muted: string[];
  silence: { until: string | null; reason: string } | null;
}

export interface OocPerson {
  to: string;
  name: string;
}

export const SILENCE_FOR = [
  ["hour", "1 hour"],
  ["day", "1 day"],
  ["week", "7 days"],
  ["lifted", "Until staff lift it"],
] as const;
export type SilenceFor = (typeof SILENCE_FOR)[number][0];

export const silenceFor = (value: unknown): SilenceFor | null =>
  SILENCE_FOR.find(([key]) => key === value)?.[0] ?? null;
