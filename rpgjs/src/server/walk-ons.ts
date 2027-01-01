/**
 * Somebody our own server sends into a room for a short scene, such as a neighbor who knocks. The
 * server says what they do, one thing after another; the walking is ours. Townsfolk with a life of
 * their own come through npc-line.ts.
 */
import type { Express } from "express";
import express from "express";
import type { Point } from "../world/room";
import type { Facing } from "./cast";
import type { Part, Stage } from "./npc-line";
import { followRoute } from "./figure-route.ts";
import type { Settings } from "./settings";
import { isSame } from "./staff-line.ts";

const STEP_MS = 200;
/** Without a word from our server for this long, they go. */
const FORGOTTEN_MS = 4 * 60_000;
const LONGEST_WAIT_MS = 30_000;
const MOST_STEPS = 30;

export type Step =
  | { go: Point }
  | { say: string }
  | { tell: { name: string; data: unknown } }
  | { wait: number }
  | { leave: true };

export interface Orders {
  /** The room's address, as its visitors have it. */
  room: string;
  who: { uuid: string; name: string; picture: string; at: Point };
  /** Added to what they still have to do. */
  steps: Step[];
}

const isPoint = (at: any): at is Point => Number.isFinite(at?.x) && Number.isFinite(at?.y);
const isStep = (step: any): step is Step =>
  isPoint(step?.go) ||
  typeof step?.say === "string" ||
  typeof step?.tell?.name === "string" ||
  Number.isFinite(step?.wait) ||
  step?.leave === true;

export function readOrders(body: any): Orders | null {
  const { room, who, steps } = body ?? {};
  const isWhole =
    [room, who?.uuid, who?.name, who?.picture].every((one) => typeof one === "string") &&
    isPoint(who.at) &&
    Array.isArray(steps) &&
    steps.length <= MOST_STEPS &&
    steps.every(isStep);
  return isWhole ? { room, who, steps } : null;
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function walkOns(open: (address: string) => Promise<Stage>) {
  interface One {
    steps: Step[];
    isGone: boolean;
    heardAt: number;
  }
  const inside = new Map<string, One>();

  async function play(one: One, { room, who }: Orders): Promise<void> {
    const stage = await open(room);
    const npc = { ...who, tags: [], facing: "UP" as const };
    const part = await stage.enter(npc, () => (one.isGone = true));
    let { at } = who;
    try {
      while (!one.isGone && Date.now() - one.heardAt < FORGOTTEN_MS) {
        const step = one.steps.shift();
        if (!step) await pause(STEP_MS);
        else if ("go" in step) {
          const why = await followRoute(
            stage,
            part,
            at,
            step.go,
            () => !one.isGone,
            (there) => {
              at = there;
            },
          );
          if (why) part.tell("manytowns-figure-stopped", { id: who.uuid, why });
        } else if ("say" in step) part.say(step.say);
        else if ("tell" in step) part.tell(step.tell.name, step.tell.data);
        else if ("wait" in step) await pause(Math.min(step.wait, LONGEST_WAIT_MS));
        else break;
      }
    } finally {
      part.leave();
    }
  }

  return {
    order(orders: Orders): void {
      const key = `${orders.room} ${orders.who.uuid}`;
      const now = inside.get(key);
      if (now) {
        now.steps.push(...orders.steps);
        now.heardAt = Date.now();
        return;
      }
      const one: One = { steps: [...orders.steps], isGone: false, heardAt: Date.now() };
      inside.set(key, one);
      play(one, orders)
        .catch((error) => console.error("Somebody could not walk on", error))
        .finally(() => inside.delete(key));
    },
    addTo(app: Express, { apiToken }: Pick<Settings, "apiToken">): void {
      app.post("/walk-ons", express.json({ limit: "10kb" }), (request, reply) => {
        if (!isSame(request.headers.authorization ?? "", apiToken)) return reply.sendStatus(401);
        const orders = readOrders(request.body);
        if (!orders) return reply.sendStatus(400);
        this.order(orders);
        reply.status(202).json({ id: orders.who.uuid });
      });
    },
  };
}
