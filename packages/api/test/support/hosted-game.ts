import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { schema } from "@manytowns/db";

const MINUTE = 60_000;

export type ModuleSeed = Omit<Partial<typeof schema.modules.$inferInsert>, "name"> & {
  name: string;
  /** Minutes from now that it starts; it lasts two hours. */
  startsIn?: number;
};

/** A game that is on now, with modules placed around the current moment. */
export async function seedHostedGame(
  db: NodePgDatabase<typeof schema>,
  modules: ModuleSeed[],
  over: Partial<typeof schema.events.$inferInsert> = {},
) {
  const at = (minutes: number) => new Date(Date.now() + minutes * MINUTE);
  const [game] = await db
    .insert(schema.events)
    .values({
      name: "Hosted Game",
      startsOn: "2026-10-01",
      endsOn: "2026-10-03",
      startsAt: at(-240),
      endsAt: at(24 * 60),
      ...over,
    })
    .returning();
  const rows =
    modules.length > 0
      ? await db
          .insert(schema.modules)
          .values(
            modules.map(({ startsIn, ...module }) => ({
              eventId: game!.id,
              ...(startsIn === undefined
                ? {}
                : { startsAt: at(startsIn), endsAt: at(startsIn + 120) }),
              ...module,
            })),
          )
          .returning()
      : [];
  return {
    game: game!,
    moduleId: (name: string) => rows.find((row) => row.name === name)!.id,
  };
}
