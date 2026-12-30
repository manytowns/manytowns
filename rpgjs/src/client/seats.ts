/** Sitting on what stands about: the prompt at a chair, a tap on one, and who sits where. */
import { movesOf } from "../../../packages/api/src/chat/rp-moves.ts";
import type { Facing } from "../world/facing";
import { heightOf } from "../world/roofs.ts";
import { type Point, TILE } from "../world/room.ts";
import { isNear, isSameSeat, type Seat, seatAhead, type Seated } from "../world/seats.ts";
import type { gameScreen } from "./ui";

const LOOK_MS = 100;
const PROMPT = "seat";
/** They may glide on a little after they asked. Further than this and they walked. */
const STIRS_PX = 6;
const RESTS_MS = 60;
/** Whoever is still walking after this long doesn't mean to sit. */
const SETTLES_MS = 700;

export function seatsHere(game: {
  me(): string;
  /** Where their feet are, as RPG-JS counts it; none between two rooms. */
  feet(): Point | undefined;
  looks(): Facing;
  picture(): string;
  /** Lying, dragged or held by a scene, nobody sits down. */
  isHeld(): boolean;
  send(seat: { column: number; row: number } | null): void;
  /** Walks there, and says whether they made it. */
  walk(to: Seat): Promise<unknown>;
  screen: Pick<ReturnType<typeof gameScreen>, "offer" | "withdraw">;
  /** They got onto a seat, or off it. */
  changed(isSitting: boolean): void;
}) {
  let seats: Seat[] = [];
  const sitters = new Map<string, Seated>();
  /** Where they stood when they sat down. */
  let from: Point | undefined;
  /** How far they were put right in all. That is no step of theirs. */
  let putRight: Point = { x: 0, y: 0 };
  let offered: Seat | undefined;

  const isFree = (seat: Seat) => ![...sitters.values()].some((one) => isSameSeat(one, seat));
  /** Creatures and other figures drawn whole can't: there is no picture of it. */
  const canSit = () => !game.isHeld() && !!movesOf(game.picture());

  /** People glide on a little when they stop, and a step would stand them up again. */
  async function rest(): Promise<Point | undefined> {
    const own = (at = game.feet()) => at && { x: at.x - putRight.x, y: at.y - putRight.y };
    let before = own();
    for (let waited = 0; before && waited < SETTLES_MS; waited += RESTS_MS) {
      await new Promise((done) => setTimeout(done, RESTS_MS));
      const now = own();
      if (now && Math.hypot(now.x - before.x, now.y - before.y) < 0.5) return game.feet();
      before = now;
    }
    return undefined;
  }
  async function sit(seat: Seat): Promise<void> {
    const at = await rest();
    if (!at || !isNear(at, seat) || !isFree(seat) || !canSit()) return;
    from = at;
    game.send({ column: seat.column, row: seat.row });
  }
  function getUp(): void {
    if (!sitters.delete(game.me())) return;
    game.send(null);
    game.changed(false);
  }

  function ahead(): Seat | undefined {
    const at = game.feet();
    return at && !sitters.has(game.me()) && canSit()
      ? seatAhead(at, game.looks(), seats.filter(isFree))
      : undefined;
  }
  function look(): void {
    const at = game.feet();
    if (at && from && Math.hypot(at.x - from.x, at.y - from.y) > STIRS_PX) getUp();
    const now = ahead();
    if (now === offered) return;
    offered = now;
    if (now) {
      const message = "Press SPACE or touch here to sit down";
      game.screen.offer(PROMPT, message, () => void sit(now), "last");
    } else game.screen.withdraw(PROMPT);
  }
  setInterval(look, LOOK_MS);

  return {
    enter(all: Seat[], people: { id: string; state: Record<string, unknown> }[]): void {
      seats = all;
      sitters.clear();
      for (const { id, state } of people) if (state.seated) sitters.set(id, state.seated as Seated);
    },
    /** Chairs were put down, moved or taken away. */
    changed(all: Seat[]): void {
      seats = all;
    },
    leave(): void {
      seats = [];
      sitters.clear();
      from = undefined;
      look();
      game.changed(false);
    },
    /** They were put right by this much where they stand (settle.ts). */
    shifted({ x, y }: Point): void {
      putRight = { x: putRight.x + x, y: putRight.y + y };
      if (from) from = { x: from.x + x, y: from.y + y };
    },
    left: (id: string): void => void sitters.delete(id),
    /** The server says who has a seat. */
    told(id: string, seated: Seated | null): void {
      const isMe = id === game.me();
      if (!seated) sitters.delete(id);
      else sitters.set(id, seated);
      if (!isMe) return;
      // The game may have sat them down, not they themselves.
      from = seated ? (from ?? game.feet()) : undefined;
      game.changed(!!seated);
    },
    seatOf: (id: string): Seated | undefined => sitters.get(id),
    /** The seat they stand at. */
    ahead,
    sit,
    getUp,
    /** They pressed this spot of the map. True when there is a free seat, and they go and sit. */
    press({ x, y }: Point): boolean {
      const [column, row] = [Math.floor(x / TILE), Math.floor(y / TILE)];
      const seat = seats.find((one) => one.column === column && one.row === row);
      const me = game.feet();
      const isUpThere = me && heightOf(me) === (seat?.level ?? 0);
      if (!seat || !isUpThere || !isFree(seat) || !canSit()) return false;
      void (async () => {
        const at = game.feet();
        if (at && !isNear(at, seat)) await game.walk(seat);
        await sit(seat);
      })();
      return true;
    },
  };
}
