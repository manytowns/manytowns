import { eq, schema, type Db } from "@manytowns/db";

export interface PlatformPermissionOptions {
  platformAdminEmails?: readonly string[];
}

export function parseEmailList(value: string | undefined): string[] {
  return [
    ...new Set(
      (value ?? "")
        .split(/[\s,]+/)
        .map(normalizeEmail)
        .filter(Boolean),
    ),
  ];
}

export function isPlatformAdminEmail(
  email: string | null | undefined,
  options: PlatformPermissionOptions,
): boolean {
  const normalized = normalizeEmail(email);
  return Boolean(normalized && options.platformAdminEmails?.includes(normalized));
}

export function platformAdminFlagsForEmail(
  email: string | null | undefined,
  options: PlatformPermissionOptions,
): { isStaff: true; isGm: true } | Record<string, never> {
  return isPlatformAdminEmail(email, options) ? { isStaff: true, isGm: true } : {};
}

export async function applyPlatformAdminFlags<T extends typeof schema.players.$inferSelect>(
  db: Db,
  player: T,
  email: string | null | undefined,
  options: PlatformPermissionOptions,
): Promise<T> {
  if (!isPlatformAdminEmail(email || player.email, options) || (player.isStaff && player.isGm)) {
    return player;
  }

  const [updated] = await db
    .update(schema.players)
    .set({ isStaff: true, isGm: true, updatedAt: new Date() })
    .where(eq(schema.players.id, player.id))
    .returning();
  return updated as T;
}

function normalizeEmail(email: string | null | undefined): string {
  return email?.trim().toLowerCase() ?? "";
}
