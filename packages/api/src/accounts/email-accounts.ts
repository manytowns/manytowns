import { sql, type Db } from "@manytowns/db";

/**
 * Accounts with an email address and a password, made at the site's own sign-up
 * (infra/authentik/email-accounts). Off unless EMAIL_ACCOUNTS is "true".
 *
 * Never on where a game signs people in itself: players are matched by email, so whoever signed
 * up with somebody's address would get that person's characters. Discord and Google are safe
 * beside it, because the sign-in server refuses an address that already has an account.
 */
export interface EmailAccounts {
  /** What the site says it keeps about people, as Markdown (privacy-notice.ts). */
  privacyNoticeFile: string;
  /** What people can sign in with instead (SIGN_IN_WITH). Their keys are only the sign-in server's. */
  services: Service[];
}

/** By the name each has on the sign-in server, which is also its address there. */
export const SERVICES = { discord: "Discord", google: "Google" } as const;
export type Service = keyof typeof SERVICES;
export const isService = (name: unknown): name is Service =>
  typeof name === "string" && Object.hasOwn(SERVICES, name);

export function loadEmailAccounts(env: NodeJS.ProcessEnv): EmailAccounts | undefined {
  const asked = env.EMAIL_ACCOUNTS?.trim() ?? "";
  if (asked === "" || asked === "false") return undefined;
  if (asked !== "true") throw new Error('EMAIL_ACCOUNTS must be "true" or "false"');

  if (env.DEMO_SITE?.trim() === "true") {
    throw new Error("EMAIL_ACCOUNTS can't be on with DEMO_SITE");
  }

  const privacyNoticeFile = env.PRIVACY_NOTICE_FILE?.trim();
  if (!privacyNoticeFile) throw new Error("EMAIL_ACCOUNTS needs PRIVACY_NOTICE_FILE");
  const services = (env.SIGN_IN_WITH ?? "").split(/\s+/u).filter(Boolean);
  const unknown = services.find((name) => !isService(name));
  if (unknown) throw new Error(`SIGN_IN_WITH can't be "${unknown}"`);
  return { privacyNoticeFile, services: services.filter(isService) };
}

/** What a game says about signing in (PeopleRules). Named here, as config.ts reads this file. */
interface SignInRules {
  hasOwnSignIn?: unknown;
  outsideIdentity?: unknown;
  outsideAccount?: unknown;
}

/** As the game opens, before it answers anything: one sign-in for each game, its own or this one. */
export function assertOnlySignIn(game: SignInRules, setting = "EMAIL_ACCOUNTS"): void {
  if (game.hasOwnSignIn || game.outsideIdentity || game.outsideAccount) {
    throw new Error(`${setting} can't be on: this game signs people in itself`);
  }
}

/**
 * Before anybody is let in: only a database made from the engine's own tables will do
 * (packages/db/migrations/engine). Any other one can hold people from another sign-in.
 */
export async function assertEngineDatabase(db: Db): Promise<void> {
  const { rows } = await db.execute<{ made: boolean }>(
    // Asked of the catalog: the API's own login may not look inside the drizzle schema.
    sql`select exists (select from pg_catalog.pg_tables where schemaname = 'drizzle'
      and tablename = '__engine_migrations') as made`,
  );
  if (rows[0]?.made !== true) {
    throw new Error(
      "EMAIL_ACCOUNTS can't be on: this database belongs to a game with its own sign-in",
    );
  }
}
