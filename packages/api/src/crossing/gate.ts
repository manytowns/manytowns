/** Who may come in here from other worlds: whose players, and with what besides a pass. */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { eq, schema, type Db } from "@manytowns/db";

export type Gate = typeof schema.worldGate.$inferSelect;
export type Lock = Gate["lock"];
export const LOCKS = ["open", "password", "invited"] as const satisfies readonly Lock[];

const { worldGate, worldGuests } = schema;
const hash = promisify<string, string, number, Buffer>(scrypt);
const KEY_BYTES = 32;
const UNTOUCHED: Gate = {
  ...{ isOnly: true, welcomesOfficial: false, lock: "open", passwordHash: null },
  ...{ inviteCode: null, showsOthers: true, isListed: false, updatedAt: new Date(0) },
};

export const readGate = async (db: Db): Promise<Gate> =>
  (await db.query.worldGate.findFirst()) ?? UNTOUCHED;

export async function changeGate(
  db: Db,
  change: Partial<Omit<Gate, "isOnly" | "passwordHash" | "updatedAt">> & { password?: string },
): Promise<void> {
  const { password, ...rest } = change;
  const set = {
    ...{ ...rest, updatedAt: new Date() },
    ...(password !== undefined && { passwordHash: await hashPassword(password) }),
  };
  await db.transaction(async (tx) => {
    await tx.insert(worldGate).values({}).onConflictDoNothing();
    await tx.update(worldGate).set(set);
    if (password !== undefined) {
      await tx.delete(worldGuests).where(eq(worldGuests.admittedBy, "password"));
    }
  });
}

export const newInviteCode = (): string => randomBytes(18).toString("base64url");

const plain = (password: string) => password.normalize("NFKC").trim();
async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("base64url");
  return `${salt}:${(await hash(plain(password), salt, KEY_BYTES)).toString("base64url")}`;
}
async function isPassword(password: string, hashed: string): Promise<boolean> {
  const [salt, key] = hashed.split(":");
  return timingSafeEqual(
    await hash(plain(password), salt!, KEY_BYTES),
    Buffer.from(key!, "base64url"),
  );
}

export function isInvite({ inviteCode }: Gate, code: string | undefined): boolean {
  if (!inviteCode || !code) return false;
  const [given, right] = [Buffer.from(code), Buffer.from(inviteCode)];
  return given.length === right.length && timingSafeEqual(given, right);
}

/** Whether a guest who was here before may walk in as things are now. */
export async function isAdmitted(db: Db, gate: Gate, playerId: string): Promise<boolean> {
  if (gate.lock === "open") return true;
  const guest = await db.query.worldGuests.findFirst({ where: eq(worldGuests.playerId, playerId) });
  return guest?.admittedBy === "invite" || (gate.lock === "password" && guest !== undefined);
}

export async function admit(
  db: Db,
  playerId: string,
  admittedBy: "password" | "invite",
): Promise<void> {
  const set = { admittedBy, admittedAt: new Date() };
  await db
    .insert(worldGuests)
    .values({ playerId, ...set })
    .onConflictDoUpdate({ target: worldGuests.playerId, set });
}

const TRIES = 10;
const TRIES_LAST_MS = 60 * 60_000;

/** Tries the password, and stops anybody who guesses. Kept in memory: a restart is rare enough. */
export function createPasswordCheck(now: () => number = Date.now) {
  const wrong = new Map<string, { count: number; since: number }>();
  return async (gate: Gate, who: string, password: string): Promise<"right" | "wrong" | "wait"> => {
    const at = now();
    for (const [id, { since }] of wrong) if (at - since > TRIES_LAST_MS) wrong.delete(id);
    const tried = wrong.get(who) ?? { count: 0, since: at };
    if (tried.count >= TRIES) return "wait";
    // Counted before it is checked, so that many at once don't all pass.
    wrong.set(who, { ...tried, count: tried.count + 1 });
    if (!gate.passwordHash || !(await isPassword(password.slice(0, 200), gate.passwordHash))) {
      return "wrong";
    }
    wrong.delete(who);
    return "right";
  };
}
