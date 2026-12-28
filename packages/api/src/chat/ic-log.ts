/**
 * What was said and yelled in each room, so somebody walking in can read back
 * what was said within earshot of where they stand.
 */
import { and, desc, eq, schema, type Db } from "@manytowns/db";
import type { RpPersona } from "./rp-events.ts";

const { chatMessages } = schema;

export interface IcLine {
  persona: RpPersona;
  verb: "say" | "yell";
  body: string;
  x: number;
  y: number;
  /** The signed line's proof id, which a panel that already has the line knows it by. */
  txn: string;
}

export type IcLog = ReturnType<typeof createIcLog>;

export function createIcLog(db: Db) {
  return {
    async keep(playerId: string, roomId: string, line: IcLine): Promise<void> {
      const { persona, ...said } = line;
      await db
        .insert(chatMessages)
        .values({
          ...said,
          lane: "ic",
          playerId,
          roomId,
          name: persona.name,
        })
        .onConflictDoNothing();
    },

    /** The newest lines of a room, oldest first. */
    async read(roomId: string, limit: number): Promise<IcLine[]> {
      const rows = await db
        .select()
        .from(chatMessages)
        .where(and(eq(chatMessages.lane, "ic"), eq(chatMessages.roomId, roomId)))
        .orderBy(desc(chatMessages.id))
        .limit(limit);
      return rows.reverse().map((row) => ({
        persona: { name: row.name },
        verb: row.verb!,
        body: row.body,
        x: row.x!,
        y: row.y!,
        txn: row.txn,
      }));
    },
  };
}
