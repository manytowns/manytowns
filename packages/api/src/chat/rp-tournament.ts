/** In-game table browser module: the tournaments at the tables, for players and for staff. */
export interface TournamentMatchView {
  id: string;
  /** `has`: chips or games won at the table it is played at; null before that. */
  people: Array<{ id: string; name: string; has: number | null }>;
  winner: string | null;
  isOn: boolean;
  /** The room it is played in now. */
  where: string | null;
}

export interface TournamentView {
  id: string;
  name: string;
  game: string;
  title: string;
  /** The house rules in one line. */
  rules: string;
  prize: string | null;
  state: "open" | "running" | "over" | "stopped";
  seats: number;
  wins: number;
  hasChips: boolean;
  people: Array<{ id: string; name: string }>;
  /** Who of them the reader is. */
  me: string | null;
  rounds: TournamentMatchView[][];
  winner: string | null;
  /** When it ended, or else when staff set it up. */
  at: string;
}

export interface TournamentMine {
  id: string;
  tournament: string;
  game: string;
  others: string;
  isOn: boolean;
}
