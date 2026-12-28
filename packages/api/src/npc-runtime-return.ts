import { eq, schema, type Db } from "@manytowns/db";

/**
 * Where staff should land after editing a cast member's appearance.
 *
 * A GM dressing an NPC is never its owner, so the creator's staff-edit path
 * sent them to that account's Player management page — a page about an account
 * nobody administers, two navigations away from the character they were
 * working on. When the character belongs to a cast member, its own page is the
 * honest destination.
 *
 * A leaf module on purpose: `routes/viewer/` imports nothing from
 * `routes/manager/`, and the manager's own path helper sits behind a
 * db-coupled closure. `characterId` carries no unique constraint on
 * `npc_runtimes`, so this is a findFirst with a fallback rather than a lookup
 * that assumes at most one row.
 */
export async function npcRuntimeAppearanceReturnHref(
  db: Db,
  characterId: string,
): Promise<string | null> {
  const [runtime] = await db
    .select({ key: schema.npcRuntimes.key })
    .from(schema.npcRuntimes)
    .where(eq(schema.npcRuntimes.characterId, characterId))
    .limit(1);
  return runtime ? `/manager/npc-runtimes/${encodeURIComponent(runtime.key)}` : null;
}
