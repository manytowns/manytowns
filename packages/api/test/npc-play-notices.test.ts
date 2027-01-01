import { expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import { endPlays, observePlays, playTransaction } from "../src/npc-plays.ts";

function database() {
  const chain: any = {
    set: () => chain,
    where: () => chain,
    returning: async () => [{ playerId: "staff", id: "npc", name: "Cook" }],
    then: (done: (answer: unknown) => void) => done(undefined),
  };
  return {
    transaction: async (work: (value: unknown) => Promise<unknown>) =>
      work({ update: () => chain }),
  } as unknown as Db;
}

it("does not tell the game about a step out when the next play is refused", async () => {
  const db = database();
  const tell = vi.fn();
  observePlays(db, tell);
  await expect(
    playTransaction(db, async (tx) => {
      await endPlays(tx, ["staff"], "player", tell);
      throw new Error("The next NPC is already played");
    }),
  ).rejects.toThrow("already played");
  expect(tell).not.toHaveBeenCalled();
});
it("tells the game only after a successful transaction", async () => {
  const db = database();
  const tell = vi.fn();
  observePlays(db, tell);
  await playTransaction(db, async (tx) => {
    await endPlays(tx, ["staff"], "staff", tell);
    expect(tell).not.toHaveBeenCalled();
  });
  expect(tell).toHaveBeenCalledExactlyOnceWith({
    playerId: "staff",
    npc: { id: "npc", name: "Cook" },
    action: "out",
    why: "staff",
  });
});
it("keeps a committed change when the game's notice fails", async () => {
  const db = database();
  observePlays(db, async () => {
    throw new Error("Notice failed");
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(
      playTransaction(db, async (tx) => {
        await endPlays(tx, ["staff"], "gone");
        return "done";
      }),
    ).resolves.toBe("done");
    expect(log).toHaveBeenCalledOnce();
  } finally {
    log.mockRestore();
  }
});
